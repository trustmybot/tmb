import { readFileSync } from "node:fs";
import path from "node:path";
import { type CatalogModel, type ModelCatalog, type ModelSource } from "../../engine/index.ts";
import { isObject } from "../common/index.ts";
import { CODEX_MODELS } from "./host.ts";
import { CodexConfigFile } from "./config-toml.ts";
import { foldersRead, projectRootOverride } from "./project-hooks.ts";
import { UserWideWiring } from "./user-wide.ts";

/** An entry of Codex's catalog; one it hides, or the API does not serve to a start the API bills, is not offered. */
function modelEntry(value: unknown, billing: ModelSource["billing"]): CatalogModel | undefined {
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
    ...((value.visibility !== undefined && value.visibility !== "list") || (billing === "api" && value.supported_in_api === false) ? { notOffered: true as const } : {}),
  };
}

function readCatalog(file: string, billing: ModelSource["billing"]): readonly CatalogModel[] | undefined {
  try {
    const data: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(data)) return undefined;
    const models = data.models ?? data.data;
    if (!Array.isArray(models)) return undefined;
    return models.flatMap((entry) => modelEntry(entry, billing) ?? []);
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

/** The provider a start uses: the one the user's settings name, else OpenAI, as for each start the API bills. */
export const codexModelProvider = (source: ModelSource): string => catalogSource(source).provider;

/** The models of the provider a start uses: the catalog the user configured, else OpenAI's as Codex cached it, else, for OpenAI with no usable cache, the ones tmb recommends. */
export function codexModelCatalog(source: ModelSource): ModelCatalog | undefined {
  const { provider, catalogFile, usesDefaultCatalog } = catalogSource(source);
  const models = catalogFile === undefined ? undefined : readCatalog(catalogFile, source.billing);
  if (!usesDefaultCatalog) return models === undefined ? undefined : { provider, models, origin: "configured" };
  return models === undefined || models.length === 0 ? { provider, models: CODEX_MODELS.map((id) => ({ id })), origin: "shipped" } : { provider, models };
}
