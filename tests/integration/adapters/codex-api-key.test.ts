// `tmb role start` on Codex paid by the user's OpenAI API key, with the real command, hooks and tool server and a stand-in for
// `codex` that keeps a session file as Codex does: who has the key, who paid, what the limit counts and what ends the run.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { RoleStarter } from "../../../src/cli/commands/role-start.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { OPERATIONS, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { allDone } from "../../lib/checklist.ts";
import { CLI_ENTRY, REPO_ROOT } from "../../lib/paths.ts";
import { price, priceFetch } from "../../lib/prices.ts";
import { executableIn } from "../../lib/stand-in-process.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { commitWork, context, FEATURE, HUMAN, PLANNER, project, spec, store, useTaskProject } from "../../unit/engine/tools/handlers/tasks-fixtures.ts";

setDefaultTimeout(30_000);
useTaskProject();
isolateCodexHome();

const VARIABLE = "TMB_OPENAI_API_KEY";
/** Made up, in the form of an OpenAI key. */
const MADE_UP = `sk-proj-${"MadeUp0nly4Tests".repeat(4)}WxYz`;
/** The key as OpenAI's refusal quotes it. */
const MASKED = `${MADE_UP.slice(0, 11)}${"*".repeat(50)}${MADE_UP.slice(-4)}`;
const MODEL = "gpt-6-luna";
const OTHER_MODEL = "gpt-6.2-sol";
/** At these prices 100,000 input tokens cost $0.10. */
const SINCE = "2020-01-01T00:00:00.000Z";
const published = (model: string) => [
  price({ vendor: "openai", model, kind: "input", amount: 1, valid_from: SINCE }),
  price({ vendor: "openai", model, kind: "output", amount: 10, valid_from: SINCE }),
];
const PRICES = published(MODEL);

/** The thread of the last start that opened one; each has its own. */
let thread: string;
let threads = 0;
const newThread = () => (thread = `0198c0de-0000-7000-8000-${String((threads += 1)).padStart(12, "0")}`);

type Response = { input: number; model?: string; waitMs?: number };
/** What the stand-in does: the responses it uses tokens for, one after another, then its last events and its end. */
type Behaviour = { responses?: Response[]; provider?: string; keepsNoFile?: true; losesFile?: true; hangs?: true; say?: object[]; stderr?: string; exitCode?: number; calls?: { name: string; args: Record<string, unknown> }[] };
type Seen = { args: string[]; env: Record<string, string> };

const seenFile = () => path.join(project, "seen.json");
const seen = () => JSON.parse(readFileSync(seenFile(), "utf8")) as Seen;
const overrides = () => seen().args.flatMap((arg, at, args) => (args[at - 1] === "-c" ? [arg] : []));

function standIn(behaviour: Behaviour): string {
  const bin = path.join(project, "bin");
  const tmb = executableIn(bin, "tmb-from-source", `#!/bin/sh\nexec '${process.execPath}' '${CLI_ENTRY}' "$@"\n`);
  const file = executableIn(
    bin,
    "codex.ts",
    `import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askToolServer } from ${JSON.stringify(path.join(REPO_ROOT, "tests/lib/tool-server.ts"))};
const { responses = [], provider, keepsNoFile, losesFile, hangs, say = [], stderr = "", exitCode = 0, calls = [] } = ${JSON.stringify(behaviour)};
process.on("SIGTERM", () => process.exit(1));
const args = process.argv.slice(2);
const cwd = process.cwd();
const prompt = readFileSync(0, "utf8");
writeFileSync(${JSON.stringify(seenFile())}, JSON.stringify({ args, env: process.env }));
const file = path.join(process.env.CODEX_HOME, "sessions", "2026", "12", "26", "rollout-2026-12-26T10-00-00-${thread}.jsonl");
const resumed = args.includes("resume");
const named = args.find((arg) => arg.startsWith("model_provider="))?.split('"')[1] ?? "openai";
const asked = args[args.indexOf("-m") + 1];
const write = (type, payload) => {
  if (keepsNoFile) return;
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + "\\n");
};
const out = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const hook = (name, event, more = {}) => spawnSync(process.execPath, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "codex"], { cwd, encoding: "utf8", input: JSON.stringify({ session_id: "${thread}", cwd, hook_event_name: event, transcript_path: file, ...more }) });
let input = resumed ? JSON.parse(readFileSync(file, "utf8").trim().split("\\n").findLast((line) => line.includes("token_count"))).payload.info.total_token_usage.input_tokens : 0;
if (!resumed) write("session_meta", { id: "${thread}", model_provider: provider ?? named });
out({ type: "thread.started", thread_id: "${thread}" });
hook("session-start", "SessionStart", { source: resumed ? "resume" : "startup", model: asked });
hook("user-prompt-submit", "UserPromptSubmit", { prompt, model: asked });
out({ type: "turn.started" });
process.stderr.write(stderr);
if (calls.length > 0) await askToolServer(${JSON.stringify(tmb)}, cwd, process.env, calls, { host: "codex", meta: { sessionId: "${thread}" } });
for (const { input: more, model = asked, waitMs = 0 } of responses) {
  write("turn_context", { model, effort: "low" });
  input += more;
  write("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0 }, last_token_usage: { input_tokens: more } } });
  await Bun.sleep(waitMs);
}
if (losesFile) rmSync(file);
if (hangs) await Bun.sleep(50_000);
for (const line of say) out(line);
if (exitCode === 0) {
  hook("stop", "Stop");
  out({ type: "item.completed", item: { id: "last", type: "agent_message", text: "last words" } });
  out({ type: "turn.completed", usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0 } });
}
process.exit(exitCode);
`,
  );
  executableIn(bin, "codex", `#!/bin/sh\nexec '${process.execPath}' '${file}' "$@"\n`);
  return bin;
}

const envOf = (behaviour: Behaviour, over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv =>
  withParentClimb({ ...process.env, HOME: project, PATH: `${standIn(behaviour)}${path.delimiter}${process.env.PATH ?? ""}`, [VARIABLE]: MADE_UP, ...over }) as NodeJS.ProcessEnv;

async function start(args: string[], behaviour: Behaviour, over: Record<string, string | undefined> = {}) {
  if (!args.includes("--resume")) newThread();
  rmSync(seenFile(), { force: true });
  const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", ...args], { cwd: project, env: envOf(behaviour, over) as Record<string, string>, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { status, stdout, stderr };
}

const holdPrices = (...models: string[]) =>
  store.prices.addPrices(
    {
      prices: models.flatMap(published).map(({ cache_ttl, prompt_over, prompt_up_to, valid_from, valid_from_basis, fetched_at, ...row }) => ({ ...row, kind: row.kind as "input", cacheTtl: cache_ttl, promptOver: prompt_over, promptUpTo: prompt_up_to, validFrom: valid_from, validFromBasis: valid_from_basis, fetchedAt: fetched_at })),
      days: [],
    },
    [{ provider: "openai", models }],
  );

let task: string;
let worktree: string;
beforeEach(() => {
  writeSetting(store, HUMAN, "host_roles", { codex: "planner" });
  writeSetting(store, HUMAN, "host_billing", { codex: "subscription" });
  ({ id: task, worktree } = taskStart(store, PLANNER, spec(), context()));
  holdPrices(MODEL);
});

const PAID = ["--host", "codex", "--billing", "api", "--model", MODEL];
const worker = (...more: string[]) => ["worker", `task_id=${task}`, ...PAID, ...more];
const lastRun = () => store.listTaskRuns(task).at(-1)!;
const session = (id = thread) => store.sessionOf("codex", id)!;
const amount = (usd: number) => ({ lines: [{ model: MODEL, currency: "USD", low: usd, high: usd }], missing: [] });
const events = () => store["log"].db.query("SELECT count(*) AS n FROM events").get();
const only = (stderr: string) => {
  expect(stderr.trim().split("\n")).toHaveLength(1);
  return stderr;
};
const ownFiles = () =>
  readdirSync(path.join(project, ".tmb"), { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(path.join(project, ".tmb", entry.name), "latin1"))
    .join("\n");

describe.skipIf(process.platform === "win32")("a role on Codex on the user's own OpenAI key", () => {
  test("whose pair says so has the key in one variable alone, everything off that its limit could not count, and is recorded as api at OpenAI while the planner's session keeps its own", async () => {
    store.openSession({ host: "codex", hostSessionId: "planner", role: "planner", billing: "subscription" });
    writeSetting(store, HUMAN, "role_models", { codex: { worker: { model: MODEL, effort: "low", billing: "api", max_usd: 2.5 } } });
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), 'service_tier = "fast"\n[shell_environment_policy]\nexclude = ["MY_SECRET"]\n');
    const ended = await start(["worker", `task_id=${task}`, "--host", "codex"], { responses: [{ input: 100_000 }] });
    expect(ended).toEqual({ status: 0, stdout: "last words\n", stderr: "" });

    const { args, env } = seen();
    expect(Object.entries(env).filter(([, value]) => value.includes(MADE_UP))).toEqual([[VARIABLE, MADE_UP]]);
    expect(JSON.stringify(args)).not.toContain(MADE_UP);
    expect(args).toContain("--no-subagents");
    expect(args).not.toContain("agents.enabled=false");
    const provider = /^model_provider="(tmb_openai_[0-9a-f]{16})"$/u.exec(overrides().find((each) => each.startsWith("model_provider="))!)![1];
    expect(overrides()).toEqual(
      expect.arrayContaining([
        `model_providers.${provider}={name="tmb openai",base_url="https://api.openai.com/v1",wire_api="responses",env_key="${VARIABLE}"}`,
        `shell_environment_policy.exclude=["MY_SECRET","${VARIABLE}"]`,
        'service_tier="default"',
        'web_search="disabled"',
        "features.multi_agent_v2=false",
      ]),
    );
    expect(overrides().some((each) => each.startsWith("mcp_servers"))).toBe(false);

    expect(lastRun()).toMatchObject({ role: "worker", billing: "api", provider: "openai", model: MODEL, cost: [{ model: MODEL, inputTokens: 100_000 }], amount: amount(0.1) });
    expect(session()).toMatchObject({ billing: "api", provider: "openai" });
    expect(session("planner")).toMatchObject({ billing: "subscription", provider: null });
  });

  test("runs a reviewer and a created role so too, for one start and up to $5", async () => {
    commitWork(worktree);
    await OPERATIONS.task_close.run(store, PLANNER, { ...allDone(store, task), reason: "The worker's work is done." }, context());
    await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE, review: "standard" }, context());
    expect(await start(["reviewer", `feature=${FEATURE}`, ...PAID], { responses: [{ input: 100_000 }] })).toMatchObject({ status: 0, stderr: "" });
    expect(store.claimedRun(session().id)).toMatchObject({ role: "reviewer", billing: "api", provider: "openai", amount: amount(0.1) });

    store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    expect(await start(["designer", "agent=designer", ...PAID], { responses: [{ input: 4_900_000 }] })).toMatchObject({ status: 0, stderr: "" });
    expect(store.claimedRun(session().id)).toMatchObject({ role: "designer", billing: "api", provider: "openai", amount: amount(4.9) });
  });

  test("with the key missing or blank is refused in one line, before Codex starts and anything is recorded", async () => {
    const before = events();
    for (const value of [undefined, " "]) {
      const ended = await start(worker(), {}, { [VARIABLE]: value, OPENAI_API_KEY: "the-users-other-value" });
      expect(ended).toMatchObject({ status: 1, stdout: "" });
      expect(only(ended.stderr)).toContain(`${VARIABLE} holds no API key, so Codex was not started`);
      expect(ended.stderr).toContain("An OPENAI_API_KEY in the environment is not used by itself");
    }
    expect(existsSync(seenFile())).toBe(false);
    expect(events()).toEqual(before);
  });

  test("whose key OpenAI refuses ends as failed in one clear line, with no piece of the key anywhere, whatever Codex writes", async () => {
    const refusal = `unexpected status 401 Unauthorized: Incorrect API key provided: ${MASKED}. You can find your API key at https://platform.openai.com/account/api-keys.`;
    const retries = [1, 2, 3, 4, 5].map((each) => ({ type: "error", message: `Reconnecting... ${each}/5 (${refusal})` }));
    const ended = await start(worker(), { say: [...retries, { type: "turn.failed", error: { message: refusal } }], exitCode: 1 });
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(only(ended.stderr)).toContain(`OpenAI refused the key in ${VARIABLE}, so the run ended, and no other sign-in paid for it`);
    expect(lastRun()).toMatchObject({ outcome: "stopped", stopCause: "failed", stopDetail: expect.stringContaining("OpenAI refused the key"), billing: "api", provider: "openai" });

    const loud = await start(worker(), { stderr: `whole ${MADE_UP}, masked ${MASKED}, part ${MADE_UP.slice(20, 40)}\n`, say: [{ type: "note", text: MADE_UP }, { type: "turn.failed", error: { message: `no quota for ${MASKED}` } }], exitCode: 1 });
    expect(loud.stderr).toContain("whole <API key>, masked <API key>, part <API key>");
    expect(lastRun().stopDetail).toBe("no quota for <API key>");
    for (const text of [ended.stdout, ended.stderr, loud.stdout, loud.stderr, JSON.stringify(seen().args), ownFiles()]) {
      for (const piece of [MADE_UP.slice(0, 11), MADE_UP.slice(20, 30), MADE_UP.slice(-4)]) expect(text).not.toContain(piece);
    }
  });

  test("whose session names another provider is ended at once as failed, and so is one that ends well with no session file", async () => {
    const began = Date.now();
    const other = await start(worker(), { provider: "openai", responses: [{ input: 1 }], hangs: true });
    expect(Date.now() - began).toBeLessThan(40_000);
    expect(other).toMatchObject({ status: 1, stdout: "" });
    expect(only(other.stderr)).toContain(`Codex ran on the provider "openai" and not on the one that takes the key in ${VARIABLE}`);
    expect(lastRun()).toMatchObject({ outcome: "stopped", stopCause: "failed", stopDetail: expect.stringContaining('the provider "openai"'), endedAt: expect.any(String) });

    const unseen = await start(worker(), { keepsNoFile: true });
    expect(unseen).toMatchObject({ status: 1, stdout: "" });
    expect(only(unseen.stderr)).toContain("Codex left no session file that names who served the run");
  });

  test("whose session file is gone at its end is recorded as failed at any exit code, with what Codex reported", async () => {
    const why = "the session file Codex kept of the run is gone or cannot be read, so tmb could not see what it used";
    const well = await start(worker(), { responses: [{ input: 10, waitMs: 1_500 }], losesFile: true });
    expect(well).toEqual({ status: 1, stdout: "", stderr: `tmb role start: ${why}\n` });
    expect(lastRun()).toMatchObject({ outcome: "stopped", stopCause: "failed", stopDetail: why });

    const badly = await start(worker(), { responses: [{ input: 10, waitMs: 1_500 }], losesFile: true, say: [{ type: "turn.failed", error: { message: "stream disconnected" } }], exitCode: 1 });
    expect(badly).toEqual({ status: 1, stdout: "", stderr: `tmb role start: ${why}; Codex reported: stream disconnected\n` });
    expect(lastRun()).toMatchObject({ stopCause: "failed", stopDetail: `${why}; Codex reported: stream disconnected` });
  });

  test("that reaches its limit is ended and recorded as max_budget with the amount it reached", async () => {
    const ended = await start(worker("--max-usd", "0.25"), { responses: [{ input: 200_000, waitMs: 2_500 }, { input: 100_000 }], hangs: true });
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    const why = "the run reached its limit of $0.25: it had used $0.3 at list prices when tmb ended it";
    expect(ended.stderr).toBe(`tmb role start: ${why}\n`);
    expect(lastRun()).toMatchObject({ outcome: "stopped", stopCause: "max_budget", stopDetail: why, cost: [{ inputTokens: 300_000 }], amount: amount(0.3), endedAt: expect.any(String) });
  });

  test("that goes on with an answer keeps its billing and provider, and counts its own use alone against the new limit", async () => {
    const question = { role: "worker", question: "Which format?", options: ["CSV", "JSON"], recommended: "JSON" };
    expect(await start(worker("--max-usd", "1"), { calls: [{ name: "question_ask", args: question }], responses: [{ input: 900_000 }] })).toMatchObject({ status: 0, stderr: "" });
    const provider = overrides().find((each) => each.startsWith("model_provider="));
    const { id } = store.questions.ofRun(lastRun().id)!;
    await OPERATIONS.question_answer.run(store, PLANNER, { id, answer: "JSON", answered_by: "user" }, context());

    const next = await start(["worker", "--resume", id, "--max-usd", "0.25"], { responses: [{ input: 200_000, waitMs: 2_500 }, { input: 100_000 }], hangs: true });
    expect(next.stderr).toBe("tmb role start: the run reached its limit of $0.25: it had used $0.3 at list prices when tmb ended it\n");
    expect(overrides()).toContain(provider!);
    expect(overrides()).toContain("features.multi_agent_v2=false");
    expect(seen().args).not.toContain("--no-subagents");
    expect(lastRun()).toMatchObject({ billing: "api", provider: "openai", stopCause: "max_budget", cost: [{ inputTokens: 300_000 }] });
  });

  test("that begins to use a model with no price is ended as failed with that reason", async () => {
    const ended = await start(worker(), { responses: [{ input: 10, waitMs: 1_500 }, { input: 10, model: OTHER_MODEL }], hangs: true });
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(only(ended.stderr)).toContain(`the run used the model ${OTHER_MODEL}, whose use the OpenAI prices this project holds do not cover`);
    expect(lastRun()).toMatchObject({ stopCause: "failed", stopDetail: expect.stringContaining(OTHER_MODEL) });
  });

  test("on a model with no price is refused by a build that copies none, naming the model and the command that then looks for its prices", async () => {
    const before = events();
    const ended = await start(["worker", `task_id=${task}`, "--host", "codex", "--billing", "api", "--model", OTHER_MODEL], {});
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(only(ended.stderr)).toMatch(new RegExp(`no OpenAI price for ${OTHER_MODEL}.* sync prices`, "u"));
    expect(existsSync(seenFile())).toBe(false);
    expect(events()).toEqual(before);
    expect(store.prices.copyState().wanted).toEqual([{ provider: "openai", models: [OTHER_MODEL] }]);
  });

  describe("on a model with no price, in a build that copies prices", () => {
    /** Starts a worker in this process, whose price file is asked for from `answers`, one after another. */
    async function startCopying(answers: (Parameters<typeof priceFetch>[0])[]) {
      const err: string[] = [];
      let asked = 0;
      const waits: number[] = [];
      newThread();
      const fetch = ((...args: Parameters<typeof globalThis.fetch>) => priceFetch(answers[asked++]!)(...args)) as typeof globalThis.fetch;
      const env = envOf({ responses: [{ input: 10 }] }, { [VARIABLE]: undefined });
      const starter = new RoleStarter(
        { out: () => {}, err: (line) => err.push(line) },
        HOST_ADAPTERS,
        { env, apiKeys: new Map([["codex", MADE_UP]]), stdin: {}, readStdin: async () => "", once: () => {} },
        { copiesPrices: true, ownCommand: () => ["tmb"], spawn: () => 7, copy: { fetch, wait: async (ms) => void waits.push(ms) } },
      );
      const status = await starter.start(project, { role: "worker", prompt: `task_id=${task}`, host: "codex", billing: "api", model: OTHER_MODEL });
      return { status, err, asked, waits };
    }

    test("runs one copy before Codex starts, whose reader asks again after a server error", async () => {
      expect(await startCopying([null, null, { prices: published(OTHER_MODEL) }])).toEqual({ status: 0, err: [], asked: 3, waits: [2_000, 4_000] });
      expect(lastRun()).toMatchObject({ billing: "api", model: OTHER_MODEL });
      expect(store.prices.copyState().wanted).toBeUndefined();
    });

    test("is refused with the reason of the one copy that failed, and at once when the file holds none for it", async () => {
      const down = await startCopying([null, null, null, null]);
      expect(down).toMatchObject({ status: 1, asked: 4, waits: [2_000, 4_000, 8_000] });
      expect(down.err).toEqual([expect.stringMatching(new RegExp(`no OpenAI price for ${OTHER_MODEL}.*the answer was 503.*sync prices`, "u"))]);
      expect(await startCopying([{ prices: PRICES }])).toMatchObject({ status: 1, asked: 1, waits: [], err: [expect.stringContaining(OTHER_MODEL)] });
      expect(existsSync(seenFile())).toBe(false);
    });
  });
});
