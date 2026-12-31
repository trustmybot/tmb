// The models the runs, the sessions and their requests name, and the exact builds of the local ones. Both are reference rows outside the
// events, so a rebuild keeps them; upgrade-models.ts says why.
import type { Database } from "bun:sqlite";
import { newId } from "../platform/index.ts";
import type { EventLog } from "./event-log.ts";
import { type ModelParts, modelPartsOf } from "./model-names.ts";
import type { StoredEvent } from "./projections.ts";
import { SYNTHETIC_MODEL, UNKNOWN_MODEL } from "./usage.ts";
import { ValueError } from "./values.ts";

/** One model ID, spelled as runs and sessions name it; a part tmb could not tell is null. */
export type Model = { id: string } & ModelParts;

/** What a local server says of the file it runs a model from; null is unknown. */
export type ModelBuildDetails = {
  digest: string | null;
  quantization: string | null;
  format: string | null;
  sizeBytes: number | null;
  /** As the server writes it, such as `20.9B`. */
  parameterSize: string | null;
  architecture: string | null;
  /** The longest context the build supports, in tokens. */
  maxContext: number | null;
};
export type ModelBuild = { id: string; modelId: string } & ModelBuildDetails;
export type NewModelBuild = { modelId: string } & Partial<ModelBuildDetails>;

const isModelId = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value !== SYNTHETIC_MODEL && value !== UNKNOWN_MODEL;

/** The model IDs an event's data names: its model, and each entry of its cost, a list or the one flat object of the plugin migration. */
function modelIdsIn({ model, cost }: Record<string, unknown>): string[] {
  const usages = (Array.isArray(cost) ? cost : [cost]) as ({ model?: unknown } | null | undefined)[];
  return [...new Set([model, ...usages.map((usage) => usage?.model)].filter(isModelId))];
}

/** Adds a row for each of `ids` that is a model ID and has none. */
export function addModels(db: Database, ids: readonly string[]): void {
  const add = db.query("INSERT INTO models (id, family, model, version) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING");
  for (const id of ids.filter(isModelId)) {
    const { family, model, version } = modelPartsOf(id);
    add.run(id, family, model, version);
  }
}

/** Adds a row for each model ID a run's or a session's event names first, in the event's own transaction. */
export function addModelsNamedBy(db: Database, event: StoredEvent): void {
  if (event.recordKind === "run" || event.recordKind === "session") addModels(db, modelIdsIn(event.data));
}

const BUILD_COLUMNS: Record<string, keyof ModelBuildDetails> = {
  digest: "digest",
  quantization: "quantization",
  format: "format",
  size_bytes: "sizeBytes",
  parameter_size: "parameterSize",
  architecture: "architecture",
  max_context: "maxContext",
};
const BUILD_COLUMN_NAMES = ["model_id", ...Object.keys(BUILD_COLUMNS)];
const BUILD_SQL = `SELECT id, model_id AS modelId, ${Object.entries(BUILD_COLUMNS).map(([column, field]) => `${column} AS ${field}`).join(", ")} FROM model_builds`;
/** IS holds for two NULLs, where = does not. */
const SAME_BUILD_SQL = `SELECT id FROM model_builds WHERE ${BUILD_COLUMN_NAMES.map((column) => `${column} IS ?`).join(" AND ")}`;
const SAME_DIGEST_SQL = "SELECT id FROM model_builds WHERE model_id = ? AND digest = ? ORDER BY id LIMIT 1";
const FILL_BUILD_SQL = `UPDATE model_builds SET ${Object.keys(BUILD_COLUMNS).map((column) => `${column} = coalesce(${column}, ?)`).join(", ")} WHERE id = ?`;

export class ModelRepository {
  constructor(private readonly log: EventLog) {}

  get(id: string): Model | null {
    return this.log.db.query("SELECT id, family, model, version FROM models WHERE id = ?").get(id) as Model | null;
  }

  list(): Model[] {
    return this.log.db.query("SELECT id, family, model, version FROM models ORDER BY id").all() as Model[];
  }

  /** Fills each part a row lacks that this build of tmb can tell, and changes none that is set; writes nothing when it can tell no more. */
  fillUnknownParts(): void {
    const partly = this.log.db.query("SELECT id, family, model, version FROM models WHERE family IS NULL OR model IS NULL OR version IS NULL").all() as Model[];
    const told = partly.flatMap((held) => {
      const parts = modelPartsOf(held.id);
      const tellsMore = (Object.keys(parts) as (keyof ModelParts)[]).some((part) => held[part] === null && parts[part] !== null);
      return tellsMore ? [{ id: held.id, ...parts }] : [];
    });
    if (told.length === 0) return;
    this.log.write(() => {
      const fill = this.log.db.query("UPDATE models SET family = coalesce(family, ?), model = coalesce(model, ?), version = coalesce(version, ?) WHERE id = ?");
      for (const { id, family, model, version } of told) fill.run(family, model, version, id);
    });
  }

  /** Adds the rows the held requests need: a rebuild, which writes no request, finds the models again by it. */
  addModelsOfRequests(): void {
    this.log.write(() => addModels(this.log.db, (this.log.db.query("SELECT DISTINCT model FROM usage_groups ORDER BY model").all() as { model: string }[]).map(({ model }) => model)));
  }

  /**
   * The id of the build that is `build`, added when none is. With a digest, that is the one of the same model and digest,
   * whose unknown values take those of `build`; without one, the one equal in every value, a missing one equal to a missing one.
   */
  findOrAddBuild(build: NewModelBuild): string {
    if (!isModelId(build.modelId)) throw new ValueError(`a build's model must be a model ID, got ${JSON.stringify(build.modelId)}`);
    const values = [build.modelId, ...Object.values(BUILD_COLUMNS).map((field) => build[field] ?? null)];
    return this.log.write(() => {
      const known = (build.digest ?? null) === null ? null : (this.log.db.query(SAME_DIGEST_SQL).get(build.modelId, build.digest!) as { id: string } | null);
      if (known !== null) {
        this.log.db.query(FILL_BUILD_SQL).run(...values.slice(1), known.id);
        return known.id;
      }
      const held = this.log.db.query(SAME_BUILD_SQL).get(...values) as { id: string } | null;
      if (held !== null) return held.id;
      addModels(this.log.db, [build.modelId]);
      const id = newId();
      this.log.db.query(`INSERT INTO model_builds (id, ${BUILD_COLUMN_NAMES.join(", ")}) VALUES (?, ${BUILD_COLUMN_NAMES.map(() => "?").join(", ")})`).run(id, ...values);
      return id;
    });
  }

  getBuild(id: string): ModelBuild | null {
    return this.log.db.query(`${BUILD_SQL} WHERE id = ?`).get(id) as ModelBuild | null;
  }

  /** Every build of one model ID, in the order they were first seen. */
  buildsOf(modelId: string): ModelBuild[] {
    return this.log.db.query(`${BUILD_SQL} WHERE model_id = ? ORDER BY id`).all(modelId) as ModelBuild[];
  }
}
