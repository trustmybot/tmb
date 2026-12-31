import { Database } from "bun:sqlite";
import path from "node:path";
import { transcriptOf } from "../src/adapters/claude-code/activity.ts";
import { HOST_ID } from "../src/adapters/claude-code/host.ts";
import { usageOfTranscriptFile } from "../src/adapters/claude-code/usage.ts";
import { hasTokens, type ModelUsage, projectDbPath, SCHEMA_VERSION, Store } from "../src/engine/index.ts";
import { EventLog } from "../src/engine/record/event-log.ts";
import { BUSY_TIMEOUT_MS } from "../src/engine/record/open.ts";

type Tokens = Pick<ModelUsage, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens">;
type Correction = { id: string; hostSessionId: string; before: Tokens; after: Tokens; usage: ModelUsage[]; recorded: string };
type Left = { id: string; hostSessionId: string; reason: string };
export type Reconciliation = { corrections: Correction[]; left: Left[]; alreadyCorrect: number };

const CORRECTOR = { kind: "tmb", source: "lifecycle" } as const;

function tokensOf(usage: readonly ModelUsage[]): Tokens {
  const sum = (key: keyof Tokens) => usage.reduce((total, each) => total + each[key], 0);
  return { inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"), cacheReadTokens: sum("cacheReadTokens"), cacheWriteTokens: sum("cacheWriteTokens") };
}

const totalsKey = (usage: readonly ModelUsage[]): string =>
  JSON.stringify(usage.filter(hasTokens).map((each) => [each.model, each.inputTokens, each.outputTokens, each.cacheReadTokens, each.cacheWriteTokens]).sort());

/** Reads the transcripts before any write, as a long read under the write lock would make the hooks of open sessions fail. */
function plan(db: Database, env: NodeJS.ProcessEnv): Reconciliation {
  const store = new Store(db);
  const result: Reconciliation = { corrections: [], left: [], alreadyCorrect: 0 };
  for (const { id } of db.query("SELECT id FROM sessions WHERE host = ? ORDER BY id").all(HOST_ID) as { id: string }[]) {
    const { hostSessionId, cost } = store.getSession(id)!;
    const leave = (reason: string) => result.left.push({ id, hostSessionId, reason });
    const transcript = transcriptOf(hostSessionId, env);
    if (transcript === undefined) {
      leave("no transcript");
      continue;
    }
    if (cost === null) {
      leave("no recorded totals");
      continue;
    }
    const recorded = totalsKey(cost);
    const usage = (usageOfTranscriptFile(transcript, hostSessionId) ?? []).filter(hasTokens);
    if (recorded === totalsKey(usage)) result.alreadyCorrect += 1;
    else if (recorded === totalsKey(usageOfTranscriptFile(transcript) ?? [])) result.corrections.push({ id, hostSessionId, before: tokensOf(cost), after: tokensOf(usage), usage, recorded });
    else leave("recorded totals do not match the transcript");
  }
  return result;
}

export function reconcile(db: Database, apply: boolean, env: NodeJS.ProcessEnv = process.env): Reconciliation {
  const planned = plan(db, env);
  if (!apply) return planned;
  const store = new Store(db);
  const log = new EventLog(db);
  return log.transaction(() => {
    const corrections = planned.corrections.filter(({ id, recorded }) => totalsKey(store.getSession(id)?.cost ?? []) === recorded);
    // A session's own recording only ever raises its totals, so the correction is written as an event of its own.
    for (const { id, usage } of corrections) log.update(CORRECTOR, "session", id, { cost: usage, amount: store.prices.amountFor(usage, store.getSession(id)!.provider) });
    const changed = planned.corrections.filter((correction) => !corrections.includes(correction)).map(({ id, hostSessionId }) => ({ id, hostSessionId, reason: "recorded totals changed during the run" }));
    return { ...planned, corrections, left: [...planned.left, ...changed] };
  });
}

function main(args: string[]): void {
  const [flag, project, option, ...rest] = args;
  if (flag !== "--project" || !project || project.startsWith("--") || (option !== undefined && option !== "--apply") || rest.length > 0) throw new Error("usage: --project <workspace root> [--apply]");
  const apply = option === "--apply";
  const db = new Database(projectDbPath(path.resolve(project)), { ...(apply ? { readwrite: true } : { readonly: true }), strict: true });
  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const version = db.query("PRAGMA user_version").get() as { user_version: number };
    if (version.user_version !== SCHEMA_VERSION) throw new Error("record schema must match the current version");
    if (apply) db.run("PRAGMA foreign_keys = ON");
    print(reconcile(db, apply), apply);
  } finally {
    db.close();
  }
}

function print({ corrections, left, alreadyCorrect }: Reconciliation, apply: boolean): void {
  console.log(JSON.stringify({
    mode: apply ? "apply" : "preview",
    corrected: corrections.length,
    alreadyCorrect,
    left: left.length,
    corrections: corrections.map(({ id, hostSessionId, before, after }) => ({ id, hostSessionId, before, after })),
    leftSessions: left,
  }, null, 2));
}

if (import.meta.main) {
  try { main(process.argv.slice(2)); } catch (error) {
    console.error(error instanceof Error ? error.message : "reconciliation failed");
    process.exitCode = 1;
  }
}
