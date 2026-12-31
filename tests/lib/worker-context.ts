import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { ScopeResult, TaskBrief } from "../../src/engine/index.ts";
import type { TaskHistory } from "../../src/engine/tools/handlers/trail.ts";
import { refusingGh } from "./fake-gh.ts";
import { tmbProcesses } from "./tmb-processes.ts";

const FEATURE = "feat/free-shipping";
const CHECK = "bun test ./shipping.test.ts";
const EDIT_FILES = ["checkout.ts", "quote.ts", "shipping.ts"];
const INTENT = "Offer free shipping from €50.00 on checkout and quotes, including the legacy quote route.";
const CRITERIA = [
  "Checkout and both quote routes charge 500 cents below 5000 cents and zero from 5000 cents.",
  "Keep one shipping policy shared by checkout and quotes and pass shipping.test.ts.",
];
const LEGACY_ROUTE = "legacyQuote";
const ANCHORS = ["shippingFeeCents", LEGACY_ROUTE];
const LEGACY_HINT = "The legacyQuote route is assembled from legacy-quote.json.";
const FILES = {
  "shipping.ts": "export const shippingFeeCents = 500;\n",
  "checkout.ts": `import { shippingFeeCents } from "./shipping";
export function checkoutTotal(subtotal: number) {
  return subtotal + shippingFeeCents;
}
`,
  "quote.ts": `import { shippingFeeCents } from "./shipping";
export function quoteTotal(subtotal: number) {
  return subtotal + shippingFeeCents;
}
`,
  "legacy-quote.json": '{"prefix":"legacy","suffix":"Quote","exportName":"quoteTotal"}\n',
  "shipping.test.ts": `import { expect, test } from "bun:test";
import { checkoutTotal } from "./checkout";
import * as quotes from "./quote";
import route from "./legacy-quote.json";

const configuredQuote = quotes[route.exportName as keyof typeof quotes];
const totals = { checkoutTotal, quoteTotal: quotes.quoteTotal, [route.prefix + route.suffix]: configuredQuote };
for (const [name, total] of Object.entries(totals)) {
  test(name + " applies the €50.00 free-shipping cutoff", () => {
    expect(total(4999)).toBe(5499);
    expect(total(5000)).toBe(5000);
    expect(total(5001)).toBe(5001);
  });
}
`,
};

const MODES = ["baseline", "scoped", "compact"] as const;
export type WorkerContextMode = typeof MODES[number];
type Processes = ReturnType<typeof tmbProcesses>;
type Run = { mode: WorkerContextMode; id: string; project: string; worktree: string; base: string };
type Transfer = { kind: "brief" | "lookup" | "graph" | "source" | "tool" | "verify"; requestBytes: number; responseBytes: number };
type Scope = ScopeResult & { freshness: { commit: string } };

const bytes = (value: string) => Buffer.byteLength(value, "utf8");

export function workerContextProcesses(runFolder?: string): Processes {
  const processes = tmbProcesses("tmb-worker-context-");
  const folder = runFolder ?? processes.scratch;
  const state = path.join(folder, "state");
  if (runFolder === undefined) {
    mkdirSync(state);
    writeFileSync(path.join(state, "tools.json"), '{"install":false}\n');
  }
  Object.assign(processes.env, {
    TMB_STATE_DIR: state,
    CLAUDE_CONFIG_DIR: path.join(folder, "claude-config"),
    TMB_NO_UPDATE: "1",
    TMB_NO_FEEDBACK: "1",
    TMB_TEST: "1",
    PATH: `${refusingGh(processes.scratch).bin}${path.delimiter}${processes.env.PATH}`,
  });
  for (const name of ["CLAUDE_CODE_SESSION_ID", "TMB_START_ID", "TMB_START_LINE", "TMB_START_MODEL", "TMB_START_EFFORT", "TMB_START_LOCAL"]) {
    delete processes.env[name];
  }
  return processes;
}

export function startWorkerContext(processes: Processes, mode: WorkerContextMode) {
  const project = processes.setUpProject(CHECK, FILES);
  const { id: issueId } = processes.tool<{ id: string }>(project, "issue_create", { title: "Offer free shipping from €50.00" });
  const { baseCommit: base } = processes.tool<{ baseCommit: string }>(project, "feature_start", { name: FEATURE });
  const scope = processes.tool<Scope>(project, "code_graph_scope", { objective: INTENT, anchors: ANCHORS, feature: FEATURE });
  const scopeEvidence = mode === "baseline" ? undefined : {
    base: scope.freshness.commit,
    source: "code_graph_scope",
    anchors: ANCHORS.filter((anchor) => !scope.unresolvedAnchors.includes(anchor)),
    gaps: scope.unresolvedAnchors.map((anchor) => anchor === LEGACY_ROUTE ? LEGACY_HINT : anchor),
  };
  const { id, worktree } = processes.tool<{ id: string; worktree: string }>(project, "task_start", {
    issue_id: issueId,
    kind: "code",
    intent: mode === "baseline" ? `${INTENT} Update shippingFeeCents. ${LEGACY_HINT}` : INTENT,
    files: EDIT_FILES,
    criteria: CRITERIA,
    ...(scopeEvidence === undefined ? {} : { scope_evidence: scopeEvidence }),
  });
  const run: Run = { mode, id, project, worktree, base };
  const manifest = path.join(processes.scratch, "run.json");
  writeFileSync(manifest, JSON.stringify(run));
  return { manifest, run, scope, scopeEvidence };
}

export function workerContext(processes: Processes, run: Run) {
  const transcript = path.join(path.dirname(run.project), "transfer.jsonl");
  const replyOptions = run.mode === "compact" ? { compact: true } : {};

  function transfers(): Transfer[] {
    if (!existsSync(transcript)) return [];
    return readFileSync(transcript, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Transfer);
  }

  function measure(kind: Transfer["kind"], request: unknown, response: string): string {
    appendFileSync(transcript, JSON.stringify({ kind, requestBytes: bytes(JSON.stringify(request)), responseBytes: bytes(response) }) + "\n");
    return response;
  }

  function tool(kind: Transfer["kind"], name: string, input: Record<string, unknown> = {}): string {
    const args = { ...input, role: "worker" };
    const result = processes.call(run.project, name, args);
    measure(kind, { name, arguments: args }, result.text);
    if (result.isError) throw new Error(`${name} failed: ${result.text}`);
    return result.text;
  }

  return {
    brief() {
      return tool(transfers().some(({ kind }) => kind === "brief") ? "lookup" : "brief", "task_brief", { id: run.id, ...replyOptions });
    },
    read(file: string) {
      if (!Object.hasOwn(FILES, file)) throw new Error(`Unknown fixture file: ${file}`);
      return measure("source", { file }, readFileSync(path.join(run.worktree, file), "utf8"));
    },
    graph(name: string, input: Record<string, unknown>) {
      if (!["code_graph_find", "code_graph_symbol", "code_graph_impact", "code_graph_scope", "code_graph_diff"].includes(name)) {
        throw new Error(`Unknown graph lookup: ${name}`);
      }
      const response = tool("graph", name, { ...input, task_id: run.id });
      try {
        const answer = JSON.parse(response) as { freshness?: unknown; text?: string } | null;
        if (!answer?.freshness || answer.text !== undefined) throw new Error(answer?.text ?? "Missing graph freshness.");
      } catch (error) {
        throw new Error(`${name} returned an invalid graph response: ${String(error)}`);
      }
      return response;
    },
    verify() {
      const result = spawnSync(CHECK, { shell: true, cwd: run.worktree, env: processes.env, encoding: "utf8", timeout: 30_000 });
      const output = measure("verify", { command: CHECK }, result.stdout + result.stderr);
      if (result.status !== 0) throw new Error(output || String(result.error ?? result.signal));
      return output;
    },
    commit(message: string) {
      processes.git(run.worktree, "add", "--", ...EDIT_FILES);
      processes.git(run.worktree, "commit", "-q", "-m", message);
      return measure("tool", { message }, processes.git(run.worktree, "rev-parse", "HEAD"));
    },
    close(checklist: unknown) {
      return tool("tool", "task_close", { id: run.id, checklist, ...replyOptions });
    },
    report() {
      const entries = transfers();
      const volume = (kinds: Transfer["kind"][]) => entries.filter((entry) => kinds.includes(entry.kind)).reduce(
        (total, entry) => ({ calls: total.calls + 1, requestBytes: total.requestBytes + entry.requestBytes, responseBytes: total.responseBytes + entry.responseBytes }),
        { calls: 0, requestBytes: 0, responseBytes: 0 },
      );
      const history = processes.tool<TaskHistory>(run.project, "task_history", { id: run.id, role: "worker" });
      const brief = processes.tool<TaskBrief>(run.project, "task_brief", { id: run.id, role: "worker" });
      const recordedChecks = history.trail.filter((entry) => entry.what === "check_run");
      const changedFiles = processes.git(run.project, "diff", "--name-only", run.base, FEATURE).split("\n").filter(Boolean);
      const landed = brief.commitSha !== null && brief.commitSha === processes.git(run.project, "rev-parse", FEATURE);
      return {
        total: volume(["brief", "lookup", "graph", "source", "tool", "verify"]),
        handoff: volume(["brief"]),
        followupLookups: volume(["lookup", "graph"]),
        graphLookups: volume(["graph"]),
        source: volume(["source"]),
        tools: volume(["brief", "lookup", "graph", "tool", "verify"]),
        otherTools: volume(["tool", "verify"]),
        checkInvocations: {
          worker: volume(["verify"]).calls,
          close: recordedChecks.flatMap((entry) => entry.commands).filter((command) => command.durationMs !== null).length,
        },
        status: brief.state,
        landed,
        changedFiles,
        checklist: brief.spec.checklist,
        acceptancePassed: landed && recordedChecks.some((entry) => entry.commit === brief.commitSha && entry.result === "passed" &&
          entry.commands.some((command) => command.command === CHECK && command.status === "passed")) &&
          changedFiles.every((file) => EDIT_FILES.includes(file)),
      };
    },
  };
}

if (import.meta.main) {
  const [manifest, action, first, second] = process.argv.slice(2);
  const starting = manifest === "start";
  const mode = MODES.find((candidate) => action === candidate);
  const processes = workerContextProcesses(starting || !manifest ? undefined : path.dirname(path.resolve(manifest)));
  let keep = false;
  try {
    if (!manifest || (starting && mode === undefined)) {
      throw new Error("Usage: worker-context.ts start <baseline|scoped|compact> | <manifest> <brief|read|graph|verify|commit|close|report>");
    }
    if (starting && mode !== undefined) {
      const started = startWorkerContext(processes, mode);
      keep = true;
      console.log(started.manifest);
    } else {
      const worker = workerContext(processes, JSON.parse(readFileSync(manifest, "utf8")) as Run);
      switch (action) {
        case "brief": process.stdout.write(worker.brief()); break;
        case "read": process.stdout.write(worker.read(first!)); break;
        case "graph": process.stdout.write(worker.graph(first!, JSON.parse(second ?? "{}"))); break;
        case "verify": process.stdout.write(worker.verify()); break;
        case "commit": process.stdout.write(worker.commit(first!)); break;
        case "close": process.stdout.write(worker.close(JSON.parse(first!))); break;
        case "report": console.log(JSON.stringify(worker.report(), null, 2)); break;
        default: throw new Error(`Unknown fixture action: ${action}`);
      }
    }
  } catch (error) {
    process.stderr.write(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    if (!keep) processes.cleanup();
  }
}
