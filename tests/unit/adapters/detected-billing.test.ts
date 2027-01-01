// How a run and a session were billed as each host's own session file says (trustmybot/tmb#1274): which words count,
// what wins over them, and that nothing else of the account is kept. Every line here is made up.
import { workIn } from "../../lib/model-requests.ts";
import { beforeEach, describe, expect, mock, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter as antigravity } from "../../../src/adapters/antigravity/index.ts";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { routeOfTranscriptFile } from "../../../src/adapters/claude-code/usage.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { readRollout } from "../../../src/adapters/codex/rollout.ts";
import type { HostAdapter, HookRun } from "../../../src/adapters/index.ts";
import type { Billing, PublishedPrice, Run, Session, Store } from "../../../src/engine/record/index.ts";
import { hostRunLines } from "../../lib/host-runs/index.ts";
import { recordHostRun, withRecordAt } from "../../lib/record.ts";
import { useParentClimb } from "../../lib/test-flag.ts";
import { ATTENDED, createRecord, project, useTempProject } from "./claude-code/hook-fixture.ts";
import { appendOpenTask, codexWorkerName, codexWorkerRollout } from "../../lib/task-fixtures.ts";

setDefaultTimeout(30_000);

useTempProject();
useParentClimb();
beforeEach(createRecord);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const SESSION = "session-1";
const LOCAL = { server: "http://127.0.0.1:9", model: "made-up-local" };

const withStore = <T>(use: (store: Store) => T): T => withRecordAt(project, use);
/** Gives the session of `host` a billing known before its file is read. */
const startAs = (host: HostAdapter, billing: Billing) =>
  withStore((store) => {
    store.openSession({ host: host.id, hostSessionId: SESSION, role: "planner", billing });
    store.setSessionBilling(host.id, SESSION, billing);
  });
const raise = (host: HostAdapter, name: string, fields: Record<string, unknown> = {}, run: HookRun = ATTENDED) => host.answerHook(name, JSON.stringify({ session_id: SESSION, cwd: project, ...fields }), run);
const sessionOf = (host: HostAdapter): Session => withStore((store) => store.sessionOf(host.id, SESSION)!);
const runOf = (task: string): Run => withStore((store) => store.listTaskRuns(task).at(-1)!);
const openTask = () => withStore((store) => appendOpenTask(store, project, PLANNER));
const worktree = () => path.join(project, ".tmb", "worktrees", "a");
const eventsOf = (id: string) => withStore((store) => store.history(id).filter(({ data }) => "billing" in data).length);

let files = 0;
function sessionFile(...lines: unknown[]): string {
  const file = path.join(project, `session-${files++}.jsonl`);
  writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"));
  return file;
}

const route = (credential: unknown, fields: Record<string, unknown> = {}) => ({ type: "api-request-route", provider: "anthropic", credential, sessionId: SESSION, ...fields });
const reply = { type: "assistant", timestamp: "2026-12-21T10:00:00Z", message: { id: "m1", model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 5 } } };

const PRICE: PublishedPrice = {
  vendor: "anthropic", model: "claude-opus-5-5", kind: "input", cacheTtl: null, tier: "standard", promptOver: null, promptUpTo: null, region: null, amount: 3, currency: "USD",
  validFrom: "2026-12-01T00:00:00Z", validFromBasis: "published", fetchedAt: "2026-12-21T10:00:00.000Z", source: "https://example.test/prices",
};

const meta = (model_provider: string, fields: Record<string, unknown> = {}) => ({ type: "session_meta", payload: { id: SESSION, model_provider, ...fields } });
const turn = { type: "turn_context", payload: { model: "gpt-6-luna", effort: "high" } };
const TOTAL = { total_token_usage: { input_tokens: 9, cached_input_tokens: 0, output_tokens: 5 } };
const tokens = (rate_limits: unknown, info: unknown = TOTAL) => ({ type: "event_msg", payload: { type: "token_count", info, rate_limits } });
const PLAN = { plan_type: "made-up-plan" };
const NO_PLAN = { plan_type: null };

function startWorker(host: HostAdapter, task: string, agentId = `agent-${agents + 1}`): void {
  if (host === codex) {
    const taskName = withStore((store) => codexWorkerName(store, task));
    raise(host, "pre-tool-use", { hook_event_name: "PreToolUse", tool_name: "collaborationspawn_agent", tool_input: { agent_type: "worker", task_name: taskName, message: "" } });
    raise(host, "subagent-start", { hook_event_name: "SubagentStart", agent_type: "worker", agent_id: agentId, transcript_path: codexWorkerRollout(project, taskName, agentId, SESSION) });
  }
  else raise(host, "pre-tool-use", { hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: { subagent_type: "worker", prompt: `task_id=${task}` } });
}
let agents = 0;
const stopWorker = (host: HostAdapter, own: string, main?: string, agent = `agent-${++agents}`) => raise(host, "subagent-stop", { agent_id: agent, agent_type: "worker", agent_transcript_path: own, transcript_path: main });

/** The billing a session holds after its next prompt, and a subagent's run after its stop, with `lines` in the file that names it. */
function billingsAfter(host: HostAdapter, ...lines: unknown[]): (Billing | null)[] {
  const task = openTask();
  const file = sessionFile(...lines);
  raise(host, "session-start");
  raise(host, "user-prompt-submit", { prompt: "go on", transcript_path: file });
  startWorker(host, task);
  stopWorker(host, host === codex ? file : sessionFile(reply), file);
  return [sessionOf(host).billing, runOf(task).billing];
}

describe("on Claude Code", () => {
  test.each([["login", "subscription"], ["key", "api"]] as const)("the credential %p is %p, on the session and on a subagent's run in it", (credential, billing) => {
    expect(billingsAfter(claudeCode, route(credential), reply)).toEqual([billing, billing]);
  });

  test.each(["token", "cloud", "gateway", "unrecorded", "Login", "constructor", "", 7, null, undefined])("the credential %p says nothing: unknown stays unknown, and a known start stays", (credential) => {
    expect(billingsAfter(claudeCode, route(credential))).toEqual([null, null]);
    startAs(claudeCode, "api");
    const task = openTask();
    startWorker(claudeCode, task);
    stopWorker(claudeCode, sessionFile(reply), sessionFile(route(credential)));
    expect(runOf(task).billing).toBe("api");
  });

  test("the last line that names a provider gives both facts, and a line that names none or text that quotes one gives neither", () => {
    const quoted = { type: "user", message: { role: "user", content: JSON.stringify(route("login")) }, credential: "login" };
    const after = [route("login", { provider: "unrecorded" }), quoted];
    expect(routeOfTranscriptFile(sessionFile(route("login"), route("key", { provider: "made-up" }), ...after))).toEqual({ provider: "made-up", billing: "api" });
    expect(routeOfTranscriptFile(sessionFile(route("login"), route("gateway", { provider: "made-up" }), ...after))).toEqual({ provider: "made-up", billing: null });
    expect(routeOfTranscriptFile(sessionFile(...after))).toEqual({ provider: null, billing: null });
  });

  test("the reader stops at a line whose credential is token, and reads nothing further back", () => {
    const filler = { type: "user", message: { role: "user", content: "x".repeat(1_500_000) } };
    const file = sessionFile(route("login"), filler, filler, route("token"));
    const realFs = { ...fs };
    const readSync = mock(realFs.readSync);
    mock.module("node:fs", () => ({ ...realFs, readSync }));
    try {
      expect(routeOfTranscriptFile(file)).toEqual({ provider: "anthropic", billing: null });
      expect(readSync).toHaveBeenCalledTimes(1);
    } finally {
      mock.module("node:fs", () => realFs);
    }
  });

  test("both facts are found past the first read from the end", () => {
    const filler = { type: "user", message: { role: "user", content: "x".repeat(1_500_000) } };
    expect(routeOfTranscriptFile(sessionFile(route("key"), route("login", { provider: "bedrock" }), filler))).toEqual({ provider: "bedrock", billing: "subscription" });
  });
});

describe("on Codex", () => {
  test("a named plan is a subscription, on any token line and any provider", () => {
    expect(billingsAfter(codex, meta("openai"), turn, tokens(PLAN, null), tokens(NO_PLAN))).toEqual(["subscription", "subscription"]);
    expect(billingsAfter(codex, meta("My-Gateway"), turn, tokens(PLAN))).toEqual(["subscription", "subscription"]);
  });

  test.each(["self_serve_business_usage_based", "enterprise_cbp_usage_based", "hc_consumption", "unknown"])("the plan %p, no proof of a subscription, says nothing, and a known start stays", (plan_type) => {
    expect(billingsAfter(codex, meta("openai"), turn, tokens({ plan_type }), tokens(NO_PLAN))).toEqual([null, null]);
    expect(readRollout(sessionFile(meta("openai"), turn, tokens(PLAN), tokens({ plan_type }))).billing).toBeNull();
    startAs(codex, "api");
    const task = openTask();
    startWorker(codex, task);
    stopWorker(codex, sessionFile(meta("openai"), turn, tokens({ plan_type })));
    expect(runOf(task).billing).toBe("api");
  });

  test.each(["plus", "business", "enterprise", "usage_based"])("the plan %p is a subscription", (plan_type) => {
    expect(billingsAfter(codex, meta("openai"), turn, tokens({ plan_type }))).toEqual(["subscription", "subscription"]);
  });

  test("tokens on openai with rate limits that name no plan are the API", () => {
    expect(billingsAfter(codex, meta("openai"), turn, tokens(NO_PLAN))).toEqual(["api", "api"]);
  });

  test.each([
    ["another provider", [meta("My-Gateway"), turn, tokens(NO_PLAN)]],
    ["a provider that only looks like openai", [meta("OpenAI"), turn, tokens(NO_PLAN)]],
    ["no rate limits", [meta("openai"), turn, tokens(null)]],
    ["no tokens used", [meta("openai"), turn, tokens(NO_PLAN, null)]],
    ["no token line", [meta("openai"), turn]],
  ])("%s with no plan says nothing", (_case, lines) => {
    expect(billingsAfter(codex, ...lines)).toEqual([null, null]);
  });

  test("a forked subagent's own lines count, not the copy of its parent's", () => {
    const fork = [meta("openai", { id: "fork", forked_from_id: SESSION }), meta("openai"), turn, tokens(PLAN)];
    const stopped = (...own: unknown[]) => {
      const task = openTask();
      startWorker(codex, task);
      stopWorker(codex, sessionFile(...fork, ...own));
      return runOf(task).billing;
    };
    expect(stopped({ type: "event_msg", payload: { type: "task_started", thread_id: "fork" } }, turn, tokens(NO_PLAN))).toBe("api");
    expect(stopped()).toBeNull();
  });
});

describe("a detected value", () => {
  test("replaces the start once, and a later reading that says nothing keeps it", () => {
    startAs(claudeCode, "api");
    raise(claudeCode, "session-start");
    expect(sessionOf(claudeCode).billing).toBe("api");
    const signedIn = sessionFile(route("login"), reply);
    for (const file of [signedIn, signedIn, sessionFile(route("gateway"))]) raise(claudeCode, "user-prompt-submit", { prompt: "go on", transcript_path: file });
    raise(claudeCode, "session-end", { transcript_path: "/none/session.jsonl" });
    expect(sessionOf(claudeCode).billing).toBe("subscription");
    expect(eventsOf(sessionOf(claudeCode).id)).toBe(2);
  });

  test("is stored at a session's end, and the source of its amount follows", () => {
    raise(claudeCode, "session-start");
    withStore((store) => workIn(store, claudeCode.id, sessionOf(claudeCode).hostSessionId));
    raise(claudeCode, "session-end", { transcript_path: sessionFile(route("key"), reply) });
    expect(sessionOf(claudeCode).billing).toBe("api");
    const task = openTask();
    startWorker(claudeCode, task);
    stopWorker(claudeCode, sessionFile({ ...reply, message: { ...reply.message, id: "m2" } }), sessionFile(route("login")), "one-agent");
    withStore((store) => store.prices.addPrices({ prices: [PRICE, { ...PRICE, kind: "output" }], days: [] }, store.modelRequests.modelsByProvider()));
    expect([runOf(task).amount?.missing, runOf(task).amountSource, sessionOf(claudeCode).amountSource]).toEqual([[], "estimate", "computed"]);
    stopWorker(claudeCode, sessionFile(reply), sessionFile(route("key")), "one-agent");
    expect(runOf(task).amountSource).toBe("computed");
  });

  test.each([[claudeCode.name, claudeCode, () => sessionFile(route("key"), reply)], [codex.name, codex, () => sessionFile(meta("openai"), turn, tokens(NO_PLAN))]] as const)("on %s goes onto the run and the session of a main session that claimed a run", (_name, host, file) => {
    const task = openTask();
    raise(host, "session-start", { cwd: worktree() });
    raise(host, "user-prompt-submit", { cwd: worktree(), prompt: `task_id=${task}` });
    raise(host, "stop", { cwd: worktree(), transcript_path: file() });
    expect([runOf(task).billing, sessionOf(host).billing]).toEqual(["api", "api"]);
  });

  test("is stored with the report of a host tmb started that raised no end", () => {
    const task = openTask();
    const start = { line: `task_id=${task}`, id: "start-1", options: {} };
    raise(codex, "session-start", { cwd: worktree() }, { ...ATTENDED, start });
    raise(codex, "user-prompt-submit", { cwd: worktree(), prompt: "go" }, { ...ATTENDED, start });
    const reader = codex.runReader();
    for (const line of hostRunLines("codex")) reader.read(line);
    const reading = reader.end();
    recordHostRun(
      { projectDir: project, host: "codex", startId: start.id, readSession: () => ({ cost: null, billing: "subscription" }) },
      { ...reading, report: { ...reading.report, hostSessionId: SESSION } },
      { exitCode: 0, signal: null },
    );
    expect([runOf(task).billing, sessionOf(codex).billing]).toEqual(["subscription", "subscription"]);
  });

  test("never comes from Antigravity, whose rows keep the start's value", () => {
    const task = openTask();
    const fields = { conversationId: SESSION, rootConversationId: SESSION, workspacePaths: [worktree()], cwd: worktree() };
    raise(antigravity, "session-start", { ...fields, lastUserInput: `task_id=${task}` });
    raise(antigravity, "stop", { ...fields, transcriptPath: sessionFile(route("key"), meta("openai"), turn, tokens(NO_PLAN)) });
    expect([runOf(task).billing, sessionOf(antigravity).billing]).toEqual(["subscription", "subscription"]);
  });
});

describe("a billing or a model of tmb's own start wins", () => {
  const contradicting = (host: HostAdapter) => (host === codex ? sessionFile(meta("openai"), turn, tokens(PLAN)) : sessionFile(route("login"), reply));

  for (const host of [claudeCode, codex]) {
    test.each([
      ["paid by the API key", { billing: "api", options: { billing: "api" } }, "api"],
      ["on a local server", { local: true, options: LOCAL }, null],
    ] as const)(`on ${host.name}, a run %s, its session and the subagents in it keep theirs`, (_case, how, billing) => {
      const [task, inner] = [openTask(), openTask()];
      const run = { ...ATTENDED, start: { line: `task_id=${task}`, id: "start-1", ...how } };
      const fields = { cwd: worktree(), transcript_path: contradicting(host) };
      raise(host, "session-start", fields, run);
      raise(host, "user-prompt-submit", { ...fields, prompt: "go" }, run);
      startWorker(host, inner);
      stopWorker(host, contradicting(host), fields.transcript_path);
      raise(host, "stop", fields, run);
      raise(host, "session-end", fields, run);
      expect([runOf(task).billing, sessionOf(host).billing, runOf(inner).billing]).toEqual([billing, billing, billing]);
    });

    test(`on ${host.name}, a session tmb started on the API that claimed no run keeps it to its end`, () => {
      const run = { ...ATTENDED, start: { line: `task_id=${openTask()}`, id: "start-1", billing: "api", options: { billing: "api" } } as const };
      const fields = { transcript_path: contradicting(host) };
      raise(host, "session-start", fields, run);
      raise(host, "session-end", fields, run);
      expect(sessionOf(host).billing).toBe("api");
    });

    test(`on ${host.name}, a local planner's session and its subagents keep theirs`, () => {
      const run = { ...ATTENDED, localSession: LOCAL };
      const task = openTask();
      const fields = { transcript_path: contradicting(host) };
      raise(host, "session-start", fields, run);
      raise(host, "user-prompt-submit", { ...fields, prompt: "go" }, run);
      startWorker(host, task, "agent-1");
      raise(host, "subagent-stop", { agent_id: "agent-1", agent_type: "worker", agent_transcript_path: contradicting(host), ...fields }, run);
      raise(host, "session-end", fields, run);
      expect([sessionOf(host), runOf(task)]).toMatchObject([{ provider: "local", billing: null }, { provider: "local", billing: null }]);
    });
  }
});

test("nothing else of the account reaches the record, a log or an answer", () => {
  const SECRET = "made-up-account-text";
  const secrets = { account: SECRET, email: SECRET, api_key: SECRET };
  const said = [
    raise(claudeCode, "session-start"),
    ...[route("login", secrets), route(SECRET, secrets)].map((line) => raise(claudeCode, "user-prompt-submit", { prompt: "go on", transcript_path: sessionFile(line, reply) })),
    raise(codex, "session-start"),
    raise(codex, "user-prompt-submit", { prompt: "go on", transcript_path: sessionFile(meta("openai"), turn, tokens({ plan_type: SECRET, ...secrets })) }),
  ];
  const task = openTask();
  startWorker(claudeCode, task);
  stopWorker(claudeCode, sessionFile(reply), sessionFile(route("key", secrets)));
  expect([sessionOf(claudeCode).billing, sessionOf(codex).billing, runOf(task).billing]).toEqual(["subscription", "subscription", "api"]);
  expect(JSON.stringify(said)).not.toContain(SECRET);
  const kept = readdirSync(path.join(project, ".tmb"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  // The provider is found the same way, so the search does see what the record holds.
  expect(kept.filter((file) => readFileSync(file).includes("anthropic"))).not.toEqual([]);
  expect(kept.filter((file) => readFileSync(file).includes(SECRET))).toEqual([]);
});
