import { readFileSync } from "node:fs";
import path from "node:path";
import { type CatalogModel, type ModelCatalog, type ModelSource } from "../../engine/index.ts";
import { isObject } from "../common/index.ts";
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

export function codexModelCatalog({ projectDir, folder = projectDir, billing }: ModelSource): ModelCatalog | undefined {
  const wiring = new UserWideWiring();
  const folders = foldersRead(folder).reverse();
  if (projectRootOverride(folder, projectDir) !== null && !folders.includes(projectDir)) folders.unshift(projectDir);
  const file = new CodexConfigFile();
  const sources = [{ dir: wiring.folder(), data: wiring.config.settings() }, ...folders.map((dir) => ({ dir: path.dirname(file.path(dir)), data: file.settings(dir) }))];
  const providerSetting = sources.findLast(({ data }) => typeof data.model_provider === "string")?.data.model_provider;
  const provider = billing === "api" ? "openai" : typeof providerSetting === "string" ? providerSetting : "openai";
  const configured = sources.findLast(({ data }) => typeof data.model_catalog_json === "string");
  if (billing === "api" && typeof providerSetting === "string" && providerSetting !== "openai") return undefined;
  const catalogFile = configured === undefined
    ? provider === "openai" ? path.join(wiring.folder(), "models_cache.json") : undefined
    : path.resolve(configured.dir, configured.data.model_catalog_json as string);
  const models = catalogFile === undefined ? undefined : readCatalog(catalogFile);
  return models === undefined ? undefined : { provider, models };
}
