// What a provider itself reports of each request it served, one row per report beside the `model_requests` row read from the host's
// transcript. Like those, they are not folded from events: writing one makes no event and a rebuild leaves them alone.
import { isObject } from "../platform/index.ts";
import type { EventLog } from "./event-log.ts";
import type { HeldRequest, ModelRequestRepository, UsageOwner } from "./model-requests.ts";
import { addModels } from "./models.ts";
import { packedRequestId, requestIdOf } from "./request-ids.ts";
import { ValueError } from "./values.ts";

/** What a provider says of one request; null is not said. */
export type RequestReportFields = {
  /** The company that served it, as the provider names it. */
  servedBy: string | null;
  /** The exact model that answered, with its date. */
  model: string | null;
  /** The serving company's own id of it. */
  upstreamId: string | null;
  tier: string | null;
  region: string | null;
  /** What it really cost: all that was charged for it, by the provider and by the serving company. */
  costUsd: number | null;
  /** The four counts are the provider's, each as it defines it; `ModelRequest` may split the same tokens in another way. */
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  firstTokenMs: number | null;
  generationMs: number | null;
  finishReason: string | null;
  nativeFinishReason: string | null;
  /** `unknown` when it was looked up and could not be told; null when it was never looked up. */
  quantization: string | null;
  attempts: number | null;
  madeAt: string | null;
  /** What else was reported, under the provider's own names. */
  details: Record<string, unknown> | null;
};
/** `provider` is who reported, `requestId` the id `model_requests` holds the request by, and `providerRequestId` the one the provider reports it by. */
export type RequestReport = { runId: string; provider: string; requestId: string; providerRequestId: string } & RequestReportFields;
export type NewRequestReport = Pick<RequestReport, "runId" | "provider" | "requestId" | "providerRequestId"> & Partial<RequestReportFields>;
/** A report with the request the host's transcript gave under the same id and who made it, null when none is held. */
export type JoinedReport = { report: RequestReport; held: { owner: UsageOwner; request: HeldRequest } | null };

const COLUMNS: Record<keyof RequestReportFields, string> = {
  servedBy: "served_by",
  model: "model",
  upstreamId: "upstream_id",
  tier: "tier",
  region: "region",
  costUsd: "cost_usd",
  inputTokens: "input_tokens",
  outputTokens: "output_tokens",
  reasoningTokens: "reasoning_tokens",
  cacheReadTokens: "cache_read_tokens",
  firstTokenMs: "first_token_ms",
  generationMs: "generation_ms",
  finishReason: "finish_reason",
  nativeFinishReason: "native_finish_reason",
  quantization: "quantization",
  attempts: "attempts",
  madeAt: "made_at",
  details: "details",
};
const COLUMN_NAMES = Object.values(COLUMNS);
const RECORD_SQL = `INSERT INTO request_reports (provider, request_id, provider_request_id, run_id, ${COLUMN_NAMES.join(", ")}) VALUES (?, ?, ?, ?, ${COLUMN_NAMES.map(() => "?").join(", ")})
  ON CONFLICT (provider, request_id) DO UPDATE SET provider_request_id = excluded.provider_request_id, run_id = excluded.run_id, ${COLUMN_NAMES.map((column) => `${column} = coalesce(excluded.${column}, ${column})`).join(", ")}`;
const OF_RUN_SQL = `SELECT provider, request_id AS requestId, provider_request_id AS providerRequestId, run_id AS runId, ${Object.entries(COLUMNS).map(([field, column]) => `${column} AS ${field}`).join(", ")}
  FROM request_reports WHERE run_id = ? ORDER BY made_at, provider, request_id`;
const DETAILS_SQL = "SELECT details FROM request_reports WHERE provider = ? AND request_id = ?";
const COST_SQL = "SELECT sum(cost_usd) AS costUsd, count(cost_usd) AS requests FROM request_reports WHERE run_id = ?";

/** The words of a member's name that say it names an account, an app, a workspace or a user. */
const IDENTITY_WORDS: ReadonlySet<string> = new Set([
  "account", "app", "application", "creator", "customer", "email", "key", "login", "member", "org", "organization", "origin", "owner", "referer", "referrer", "team", "tenant", "user", "username", "workspace",
]);
const wordsOf = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/);
const isIdentity = (name: string): boolean => wordsOf(name).some((word) => IDENTITY_WORDS.has(word));

/** `value` without the members, at any depth, that name an account, an app, a workspace or a user, and without those that say nothing. */
function withoutIdentities(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutIdentities);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([name, member]) => (member === null || member === undefined || isIdentity(name) ? [] : [[name, withoutIdentities(member)]])));
}

function msOf(madeAt: string | null | undefined): number | null {
  if (madeAt === null || madeAt === undefined) return null;
  const ms = Date.parse(madeAt);
  if (Number.isNaN(ms)) throw new ValueError(`a report's time must be a time, got ${JSON.stringify(madeAt)}`);
  return ms;
}

export class RequestReportRepository {
  constructor(
    private readonly log: EventLog,
    private readonly modelRequests: ModelRequestRepository,
  ) {}

  /** Records a report. One of the same request written before keeps each value this one does not say. Not an event. */
  record(report: NewRequestReport): void {
    const { runId, provider, requestId, providerRequestId } = report;
    for (const [what, value] of Object.entries({ provider, requestId, providerRequestId })) if (value.trim() === "") throw new ValueError(`a report's ${what} must not be blank`);
    const id = packedRequestId(requestId);
    const madeAt = msOf(report.madeAt);
    this.log.write(() => {
      if (this.log.db.query("SELECT 1 FROM runs WHERE id = ?").get(runId) === null) throw new ValueError(`no run ${runId}`);
      const values = { ...report, madeAt, details: this.detailsOf(provider, id, report.details ?? null) };
      this.log.db.query(RECORD_SQL).run(provider, id, providerRequestId, runId, ...(Object.keys(COLUMNS) as (keyof RequestReportFields)[]).map((field) => values[field] ?? null));
      if (report.model !== null && report.model !== undefined) addModels(this.log.db, [report.model]);
    });
  }

  /** The reports of a run's requests, by the time each was made. */
  reportsOf(runId: string): RequestReport[] {
    type Row = Omit<RequestReport, "requestId" | "madeAt" | "details"> & { requestId: string | Uint8Array; madeAt: number | null; details: string | null };
    return (this.log.db.query(OF_RUN_SQL).all(runId) as Row[]).map((row) => ({
      ...row,
      requestId: requestIdOf(row.requestId),
      madeAt: row.madeAt === null ? null : new Date(row.madeAt).toISOString(),
      details: row.details === null ? null : (JSON.parse(row.details) as Record<string, unknown>),
    }));
  }

  /** The reports of a run, each with the request held under its id, whoever holds it: an agent started inside the run may have made it. */
  joinedReportsOf(runId: string): JoinedReport[] {
    const reports = this.reportsOf(runId);
    const held = this.modelRequests.withIds(reports.map(({ requestId }) => requestId));
    return reports.map((report) => ({ report, held: held.get(report.requestId) ?? null }));
  }

  /** What a run was really charged, null when no report says, and how many of its requests that counts. */
  realCostOf(runId: string): { costUsd: number | null; requests: number } {
    return this.log.db.query(COST_SQL).get(runId) as { costUsd: number | null; requests: number };
  }

  /** Those of `requestIds`, each once, that `provider` has no report of yet. */
  withoutReport(provider: string, requestIds: readonly string[]): string[] {
    const held = this.log.db.query("SELECT 1 FROM request_reports WHERE provider = ? AND request_id = ?");
    return [...new Set(requestIds)].filter((id) => held.get(provider, packedRequestId(id)) === null);
  }

  /** The members of `details` over those held, as JSON. */
  private detailsOf(provider: string, id: string | Uint8Array, details: Record<string, unknown> | null): string | null {
    const said = withoutIdentities(details ?? {}) as Record<string, unknown>;
    if (Object.keys(said).length === 0) return null;
    const row = this.log.db.query(DETAILS_SQL).get(provider, id) as { details: string | null } | null;
    return JSON.stringify({ ...(row?.details ? (JSON.parse(row.details) as Record<string, unknown>) : {}), ...said });
  }
}
