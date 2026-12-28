// What is known of each run a local server served, one row beside its `runs` row.
import type { Actor } from "./actor.ts";
import type { EventLog } from "./event-log.ts";
import { ValueError } from "./values.ts";

/** The details of one run a local server served; null is unknown. */
export type LocalRunDetails = {
  /** The `model_builds` row of the build that ran. */
  buildId: string | null;
  /** The server's name: Ollama, vLLM, LM Studio or llama.cpp. */
  server: string | null;
  serverVersion: string | null;
  serverEngine: string | null;
  serverAddress: string | null;
  /** The context in force, in tokens. */
  contextWindow: number | null;
  /** The sampling settings in force. */
  sampling: Record<string, unknown> | null;
  /** The part of the model on the GPU, from 0 to 1. */
  gpuShare: number | null;
  chip: string | null;
  memoryBytes: number | null;
  os: string | null;
  readTokensPerSecond: number | null;
  writeTokensPerSecond: number | null;
  loadMs: number | null;
  /** The server's own answers, in full. */
  serverAnswer: unknown;
};
export type LocalRun = { runId: string } & LocalRunDetails;

const COLUMNS: Record<keyof LocalRunDetails, string> = {
  buildId: "build_id",
  server: "server",
  serverVersion: "server_version",
  serverEngine: "server_engine",
  serverAddress: "server_address",
  contextWindow: "context_window",
  sampling: "sampling",
  gpuShare: "gpu_share",
  chip: "chip",
  memoryBytes: "memory_bytes",
  os: "os",
  readTokensPerSecond: "read_tokens_per_second",
  writeTokensPerSecond: "write_tokens_per_second",
  loadMs: "load_ms",
  serverAnswer: "server_answer",
};
const LOCAL_RUN_SQL = `SELECT run_id AS runId, ${Object.entries(COLUMNS).map(([field, column]) => `${column} AS ${field}`).join(", ")} FROM local_runs`;

export class LocalRunRepository {
  constructor(private readonly log: EventLog) {}

  /** Writes what is known of a run; a later write replaces the values it knows and leaves those it does not. */
  record(actor: Actor, runId: string, details: Partial<LocalRunDetails>): void {
    const known = Object.entries(COLUMNS).flatMap(([field, column]) => {
      const value = details[field as keyof LocalRunDetails];
      return value === undefined || value === null ? [] : [[column, value]];
    });
    this.log.transaction(() => {
      if (this.log.db.query("SELECT 1 FROM runs WHERE id = ?").get(runId) === null) throw new ValueError(`no run ${runId}`);
      this.log.update(actor, "run", runId, { local_run: Object.fromEntries(known) });
    });
  }

  /** Null for a run no local server served, or whose details were never written. */
  get(runId: string): LocalRun | null {
    const row = this.log.db.query(`${LOCAL_RUN_SQL} WHERE run_id = ?`).get(runId) as (Omit<LocalRun, "sampling" | "serverAnswer"> & { sampling: string | null; serverAnswer: string | null }) | null;
    if (row === null) return null;
    return { ...row, sampling: row.sampling === null ? null : (JSON.parse(row.sampling) as Record<string, unknown>), serverAnswer: row.serverAnswer === null ? null : (JSON.parse(row.serverAnswer) as unknown) };
  }
}
