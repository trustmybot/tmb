import { readFileSync } from "node:fs";
import path from "node:path";
import { type CatalogModel, type ModelCatalog, type ModelSource } from "../../engine/index.ts";
import { isObject } from "../common/index.ts";
import { codexModelFamily, MODEL_OFFERS } from "./host.ts";
import { CodexConfigFile } from "./config-toml.ts";
import { foldersRead, projectRootOverride } from "./project-hooks.ts";
import { UserWideWiring } from "./user-wide.ts";

function modelEntry(value: unknown): CatalogModel | undefined {
  if (!isObject(value)) return undefined;
  const id = value.slug ?? value.id;
  if (typeof id !== "string" || id === "") return undefined;
  const efforts = Array.isArray(value.supported_reasoning_levels)
    ? value.supported_reasoning_levels.flatMap((level) => isObject(level) && typeof level.effort === "string" ? [level.effort] : [])
    : undefined;
  return {
    id,
    ...(efforts === undefined ? {} : { efforts }),
    ...(typeof value.created === "number" ? { releasedAt: value.created } : {}),
  };
}

function readCatalog(file: string): readonly CatalogModel[] | undefined {
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(data)) return undefined;
    const models = data.models ?? data.data;
    if (!Array.isArray(models)) return undefined;
    return models.flatMap((entry) => modelEntry(entry) ?? []);
  } catch {
    return undefined;
  }
}

function catalogSource({ projectDir, folder = projectDir, billing }: ModelSource): { provider: string; catalogFile?: string; usesDefaultCatalog: boolean } {
  const wiring = new UserWideWiring();
  const folders = foldersRead(folder).reverse();
  if (projectRootOverride(folder, projectDir) !== null && !folders.includes(projectDir)) folders.unshift(projectDir);
  const file = new CodexConfigFile();
  const sources = [{ dir: wiring.folder(), data: wiring.config.settings() }, ...folders.map((dir) => ({ dir: path.dirname(file.path(dir)), data: file.settings(dir) }))];
  const providerSetting = sources.findLast(({ data }) => typeof data.model_provider === "string")?.data.model_provider;
  const provider = billing === "api" ? "openai" : typeof providerSetting === "string" ? providerSetting : "openai";
  const configured = sources.findLast(({ data }) => typeof data.model_catalog_json === "string");
  const useConfigured = configured !== undefined && (billing !== "api" || providerSetting === undefined || providerSetting === "openai");
  const catalogFile = !useConfigured
    ? provider === "openai" ? path.join(wiring.folder(), "models_cache.json") : undefined
    : path.resolve(configured.dir, configured.data.model_catalog_json as string);
  return { provider, catalogFile, usesDefaultCatalog: provider === "openai" && !useConfigured };
}

export function codexModelCatalog(source: ModelSource): ModelCatalog | undefined {
  const { provider, catalogFile, usesDefaultCatalog } = catalogSource(source);
  const models = catalogFile === undefined ? undefined : readCatalog(catalogFile);
  return models === undefined || (usesDefaultCatalog && models.length === 0) ? undefined : { provider, models };
}

export function codexModelFallback(family: string, source: ModelSource, effort?: string): string | undefined {
  if (!catalogSource(source).usesDefaultCatalog) return undefined;
  return MODEL_OFFERS.find((offer) => codexModelFamily(offer.model) === family && (effort === undefined || offer.effort === effort))?.model;
}
