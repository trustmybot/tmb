// `tmb role start` on OpenRouter, with the real command, hooks and tool server and a stand-in for each host that keeps its
// session's file as the host does, and one for OpenRouter in place of the command's fetch: what the host is given, what the record
// holds, what ends the run and who sees the key.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HOST_ADAPTERS, type KeychainReader, type PaidUse } from "../../../src/adapters/index.ts";
import { RoleStarter, type RoleStartPorts } from "../../../src/cli/commands/role-start.ts";
import { type HostRoleModels, type RoleStartRequest, writeSetting } from "../../../src/engine/index.ts";
import { OPERATIONS, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { CLI_ENTRY, REPO_ROOT } from "../../lib/paths.ts";
import { filesHoldingText } from "../../lib/record-texts.ts";
import { executableIn } from "../../lib/stand-in-process.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { context, HUMAN, PLANNER, project, spec, store, useTaskProject } from "../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);
/** For a test that starts tmb, its hooks and its tool server several times over. */
const SEVERAL_STARTS_MS = 60_000;
useTaskProject();
isolateCodexHome();

const VARIABLE = "TMB_OPENROUTER_API_KEY";
/** Made up, in the form of an OpenRouter key. */
const MADE_UP = `sk-or-v1-${"0123456789abcdef".repeat(4)}`;
const MODEL = "z-ai/glm-5";
const SESSION = "0198c0de-0000-7000-8000-000000000001";
const QUESTION = { question: "Which format?", options: ["CSV", "JSON"], recommended: "JSON" };

type HostId = "claude-code" | "codex";
/** The part of its ids that is a request's own: OpenRouter's generation id ends in it, and so does the message id Claude Code keeps beside that one. */
const ANSWERS = { first: "cgr3W6mJOYe6zZ6Zaze0", resumed: "hV81mQz5TnR2yKd7Lw4P", subagent: "tB6sXj0Uf9Ge3NaH2MqC" };
type Answer = keyof typeof ANSWERS;
const generationId = (answer: Answer) => `gen-1798839638-${ANSWERS[answer]}`;
const heldId = (host: HostId, answer: Answer) => (host === "codex" ? generationId(answer) : `msg_${ANSWERS[answer]}`);
/** `waits`: the host goes on for longer than the test after its first answer. */
type Behaviour = { asks?: true; subagent?: true; waits?: true; says?: string; exitCode?: number };
/** What OpenRouter reports that each request cost, null when its report states none, `lost` having no report, or the status it answers a lookup with. */
type Lookup = { usd: number | null; lost?: Answer } | { status: number };
type Seen = { args: string[]; env: Record<string, string>; pid: number };

const seenFile = () => path.join(project, "seen.json");
const seen = () => JSON.parse(readFileSync(seenFile(), "utf8")) as Seen;
const askedFile = () => path.join(project, "asked.txt");
/** The ids the last start looked up at OpenRouter, each once. */
const asked = () => [...new Set(lookups())];
/** Every lookup of the last start so far, by its id. */
const lookups = () => (existsSync(askedFile()) ? readFileSync(askedFile(), "utf8").trim().split("\n") : []);
const DATED = `${MODEL}-20261201`;
const claudeHome = () => path.join(project, "claude-home");

/** Puts a stand-in for each host's program in a folder for PATH; each names the provider as its host does: Claude Code `customEndpoint`, Codex the one it was set to. */
function standIns({ asks, subagent, waits, says = "", exitCode = 0 }: Behaviour): string {
  const bin = path.join(project, "bin");
  const tmb = executableIn(bin, "tmb-from-source", `#!/bin/sh\nexec '${process.execPath}' '${CLI_ENTRY}' "$@"\n`);
  const file = executableIn(
    bin,
    "host.ts",
    `import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askToolServer } from ${JSON.stringify(path.join(REPO_ROOT, "tests/lib/tool-server.ts"))};
const [host, ...args] = process.argv.slice(2);
const cwd = process.cwd();
const isCodex = host === "codex";
const file = isCodex
  ? path.join(process.env.CODEX_HOME, "sessions", "2027", "01", "01", "rollout-2027-01-01T10-00-00-${SESSION}.jsonl")
  : path.join(process.env.CLAUDE_CONFIG_DIR, "projects", "one", "${SESSION}.jsonl");
const resumed = args.includes(isCodex ? "resume" : "--resume");
const model = args[args.indexOf(isCodex ? "-m" : "--model") + 1];
const generations = ${JSON.stringify({ first: generationId("first"), resumed: generationId("resumed"), subagent: generationId("subagent") })};
const messages = ${JSON.stringify({ first: heldId("claude-code", "first"), resumed: heldId("claude-code", "resumed"), subagent: heldId("claude-code", "subagent") })};
const answer = resumed ? "resumed" : "first";
/** An answer as Claude Code writes it: one line per part, each with both ids, the last with why it stopped. */
const answerLines = (name, usage) => [["thinking", null], ["text", "end_turn"]].map(([type, stop_reason]) => ({ type: "assistant", sessionId: "${SESSION}", requestId: generations[name], message: { id: messages[name], type: "message", role: "assistant", model, stop_reason, usage, content: [{ type, [type]: "part" }] } }));
const prompt = isCodex ? readFileSync(0, "utf8") : args[args.indexOf("-p") + 1];
writeFileSync(${JSON.stringify(seenFile())}, JSON.stringify({ args, env: process.env, pid: process.pid }));
mkdirSync(path.dirname(file), { recursive: true });
const keep = (line) => appendFileSync(file, JSON.stringify({ timestamp: new Date().toISOString(), ...line }) + "\\n");
const say = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
const hook = (name, event, more = {}) => spawnSync(process.execPath, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", host], { cwd, encoding: "utf8", input: JSON.stringify({ session_id: "${SESSION}", cwd, hook_event_name: event, transcript_path: file, model, ...more }) });
if (isCodex && !resumed) keep({ type: "session_meta", payload: { id: "${SESSION}", model_provider: args.find((arg) => arg.startsWith("model_provider=")).split('"')[1] } });
if (isCodex) say({ type: "thread.started", thread_id: "${SESSION}" });
hook("session-start", "SessionStart", { source: resumed ? "resume" : "startup" });
if (!isCodex) say({ type: "system", subtype: "init", session_id: "${SESSION}", model, apiKeySource: "none" });
hook("user-prompt-submit", "UserPromptSubmit", { prompt });
if (isCodex) {
  keep({ type: "turn_context", payload: { model, effort: "low" } });
  const used = { input_tokens: resumed ? 20 : 10, cached_input_tokens: 0, output_tokens: 0 };
  const last = { ...used, input_tokens: 10 };
  keep({ type: "token_usage_record", payload: { thread_id: "${SESSION}", response_id: generations[answer], usage: last } });
  keep({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: used, last_token_usage: last } } });
} else {
  keep({ type: "user", sessionId: "${SESSION}", message: { role: "user", content: prompt } });
  keep({ type: "api-request-route", sessionId: "${SESSION}", provider: "customEndpoint", credential: "token" });
  for (const line of answerLines(answer, { input_tokens: 10, output_tokens: 1 })) keep(line);
}
if (${subagent === true}) {
  hook("pre-tool-use", "PreToolUse", { tool_name: "Agent", tool_use_id: "t1", tool_input: { subagent_type: "designer", description: "Draw", prompt: "agent=designer\\nDraw it." } });
  const subagent = path.join(file.replace(/\\.jsonl$/, ""), "subagents", "agent-a1.jsonl");
  mkdirSync(path.dirname(subagent), { recursive: true });
  writeFileSync(subagent.replace(/\\.jsonl$/, ".meta.json"), JSON.stringify({ agentType: "designer", spawnDepth: 1 }));
  hook("subagent-start", "SubagentStart", { agent_id: "a1", agent_type: "designer" });
  appendFileSync(subagent, JSON.stringify({ type: "user", timestamp: new Date().toISOString(), sessionId: "${SESSION}", isSidechain: true, message: { role: "user", content: "agent=designer\\nDraw it." } }) + "\\n");
  for (const line of answerLines("subagent", { input_tokens: 5, output_tokens: 1 })) appendFileSync(subagent, JSON.stringify({ timestamp: new Date().toISOString(), isSidechain: true, ...line }) + "\\n");
  hook("subagent-stop", "SubagentStop", { agent_id: "a1", agent_type: "designer", agent_transcript_path: subagent });
}
if (${waits === true}) await new Promise((over) => setTimeout(over, 25_000));
if (${asks === true}) await askToolServer(${JSON.stringify(tmb)}, cwd, { ...process.env, CLAUDE_CODE_SESSION_ID: "${SESSION}", CLAUDE_PROJECT_DIR: ${JSON.stringify(project)} }, [{ name: "question_ask", args: ${JSON.stringify({ role: "worker", ...QUESTION })} }], { host, meta: { sessionId: "${SESSION}" } });
const says = ${JSON.stringify(says)};
process.stderr.write(says);
if (says !== "") process.stdout.write(says);
hook("stop", "Stop");
if (isCodex) {
  say({ type: "item.completed", item: { id: "last", type: "agent_message", text: "last words" } });
  say({ type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 0 } });
} else {
  say({ type: "result", subtype: "success", is_error: false, session_id: "${SESSION}", result: "last words", num_turns: 1, total_cost_usd: 90, usage: { input_tokens: 10, output_tokens: 1 } });
  hook("session-end", "SessionEnd");
}
process.exit(${exitCode});
`,
  );
  for (const [program, host] of [["claude", "claude-code"], ["codex", "codex"]] as const) executableIn(bin, program, `#!/bin/sh\nexec '${process.execPath}' '${file}' ${host} "$@"\n`);
  return bin;
}

/** What the user's own environment may hold that would sign the host in another way, or send the key elsewhere. */
const OTHERS = { ANTHROPIC_API_KEY: "the-users-other-value", ANTHROPIC_AUTH_TOKEN: "the-users-token", ANTHROPIC_BASE_URL: "http://127.0.0.1:9", OPENROUTER_API_KEY: "the-users-router-value" };

const envOf = (behaviour: Behaviour, over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv =>
  withParentClimb({
    ...process.env,
    HOME: project,
    CLAUDE_CONFIG_DIR: claudeHome(),
    TMB_STATE_DIR: path.join(project, "state"),
    ...OTHERS,
    PATH: `${standIns(behaviour)}${path.delimiter}${process.env.PATH ?? ""}`,
    ...over,
  }) as NodeJS.ProcessEnv;

/** A file that puts a stand-in for OpenRouter in place of the command's own fetch. It answers the lookups of the key's owner alone, by generation id, and nothing else. */
function openRouterStandIn(lookup: Lookup): string {
  const file = path.join(project, "openrouter.ts");
  const report = { model: DATED, provider_name: "Morph", ...("usd" in lookup ? { total_cost: lookup.usd } : {}) };
  writeFileSync(
    file,
    `import { appendFileSync } from "node:fs";
globalThis.fetch = (async (url, init) => {
  const { origin, pathname, searchParams } = new URL(String(url));
  if (origin !== "https://openrouter.ai") throw new Error("no network in this test");
  if (pathname === ${JSON.stringify(`/api/v1/models/${DATED}/endpoints`)}) return Response.json({ data: { endpoints: [{ provider_name: "Morph", tag: "morph/fp8", quantization: "fp8" }] } });
  if (pathname !== "/api/v1/generation" || init.headers.authorization !== ${JSON.stringify(`Bearer ${MADE_UP}`)}) return new Response(null, { status: 401 });
  appendFileSync(${JSON.stringify(askedFile())}, searchParams.get("id") + "\\n");
  if (!${JSON.stringify((Object.keys(ANSWERS) as Answer[]).filter((answer) => !("lost" in lookup && lookup.lost === answer)).map(generationId))}.includes(searchParams.get("id"))) return new Response(null, { status: 404 });
  return ${"status" in lookup ? `new Response(null, { status: ${lookup.status} })` : `Response.json({ data: ${JSON.stringify(report)} })`};
}) as typeof fetch;
`,
  );
  return file;
}

/** Runs the command itself. Its environment always holds the key, so it never asks the Keychain. */
async function start(args: string[], behaviour: Behaviour = {}, lookup: Lookup = { usd: 0.5 }) {
  return begin(args, behaviour, lookup).ended();
}

/** As `start`, for a test that acts while the command goes on. */
function begin(args: string[], behaviour: Behaviour, lookup: Lookup) {
  for (const file of [seenFile(), askedFile()]) rmSync(file, { force: true });
  const child = Bun.spawn([process.execPath, "--preload", openRouterStandIn(lookup), CLI_ENTRY, "role", "start", ...args], { cwd: project, env: envOf(behaviour, { [VARIABLE]: MADE_UP }), stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const ended = async () => {
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { status, stdout, stderr };
  };
  return { child, ended };
}

async function until(isSo: () => boolean): Promise<void> {
  while (!isSo()) await Bun.sleep(20);
}

function isGone(pid: number): boolean {
  try {
    return !process.kill(pid, 0);
  } catch {
    return true;
  }
}

/** Runs the start in this process, with no key in its environment and `readKeychain` in place of the Keychain. */
async function startKeyless(host: HostId, platform: NodeJS.Platform, readKeychain: KeychainReader, more: Partial<RoleStartRequest> = {}) {
  const [out, err]: [string[], string[]] = [[], []];
  const ports: RoleStartPorts = { env: envOf({}), platform, readKeychain, stdin: {}, readStdin: async () => "", once: () => {}, fetch: async () => Response.json({ data: { total_cost: 0.5 } }) };
  const starter = new RoleStarter({ out: (line) => out.push(line), err: (line) => err.push(line) }, HOST_ADAPTERS, ports);
  const status = await starter.start(project, { role: "worker", prompt: `task_id=${task}`, host, provider: "openrouter", model: MODEL, ...more });
  return { status, out, err };
}

let task: string;
beforeEach(() => {
  mkdirSync(claudeHome());
  writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", codex: "planner" });
  ({ id: task } = taskStart(store, PLANNER, spec(), context()));
});

const stored = (models: HostRoleModels) => writeSetting(store, HUMAN, "role_models", models);
const worker = (host: HostId, ...more: string[]) => ["worker", `task_id=${task}`, "--host", host, ...more];
const onOpenRouter = (host: HostId, ...more: string[]) => worker(host, "--provider", "openrouter", "--model", MODEL, ...more);
const lastRun = () => store.listTaskRuns(task).at(-1)!;
/** Each report of the run `id` that tmb stored, with the tokens the host's own file gives the request. */
const joined = (id: string) => store.requestReports.joinedReportsOf(id).map(({ report, held }) => ({ id: report.requestId, providerRequestId: report.providerRequestId, usd: report.costUsd, quantization: report.quantization, inputTokens: held?.request.request.inputTokens })).sort((a, b) => a.id.localeCompare(b.id));
const reportOf = (host: HostId, answer: Answer, inputTokens = 10, usd = 0.5) => ({ id: heldId(host, answer), providerRequestId: generationId(answer), usd, quantization: "fp8", inputTokens });
const session = (host: HostId) => store.sessionOf(host, SESSION)!;
const providerOverride = () => seen().args.find((arg) => arg.startsWith("model_provider="));
const RECORDED = { provider: "openrouter", billing: "api" };

function expectClaudeCode(body: string | undefined): void {
  const { args, env } = seen();
  const set = {
    ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
    ANTHROPIC_API_KEY: "",
    ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL,
    ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL,
    ANTHROPIC_DEFAULT_OPUS_MODEL: MODEL,
    ANTHROPIC_DEFAULT_FABLE_MODEL: MODEL,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: "1",
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
  };
  expect(env).toMatchObject({ ...set, ANTHROPIC_AUTH_TOKEN: MADE_UP });
  expect(env.CLAUDE_CODE_EXTRA_BODY).toBe(body!);
  expect(env).not.toHaveProperty(VARIABLE);
  expect(args[args.indexOf("--model") + 1]).toBe(MODEL);
  expect(args).not.toContain("--max-budget-usd");
  const inline = (JSON.parse(args[args.indexOf("--settings") + 1]!) as { env: Record<string, string> }).env;
  expect(inline).toMatchObject({ ...set, CLAUDE_CODE_EXTRA_BODY: body ?? "" });
  expect(inline).not.toHaveProperty("ANTHROPIC_AUTH_TOKEN");
}

function expectCodex(): void {
  const { args, env } = seen();
  expect(Object.entries(env).filter(([, value]) => value.includes(MADE_UP))).toEqual([[VARIABLE, MADE_UP]]);
  expect(args[args.indexOf("-m") + 1]).toBe(MODEL);
  const provider = /^model_provider="(tmb_openrouter_[0-9a-f]{16})"$/u.exec(providerOverride()!)![1];
  expect(args).toEqual(
    expect.arrayContaining([
      `model_providers.${provider}={name="tmb openrouter",base_url="https://openrouter.ai/api/v1",wire_api="responses",env_key="${VARIABLE}"}`,
      `shell_environment_policy.exclude=["${VARIABLE}"]`,
      "features.multi_agent_v2=false",
    ]),
  );
}

describe.skipIf(process.platform === "win32")("a role on OpenRouter", () => {
  test("on Claude Code, whose pair says so, has the address, the key and its one model everywhere, its pin in the body, and is recorded as OpenRouter's whatever the transcript names", async () => {
    stored({ "claude-code": { worker: { model: MODEL, effort: "low", provider: "openrouter", served_by: "coreweave", quantization: "fp8" } } });
    expect(await start(worker("claude-code"))).toEqual({ status: 0, stdout: "last words\n", stderr: "" });
    expectClaudeCode('{"provider":{"only":["coreweave"],"quantizations":["fp8"]}}');
    expect(lastRun()).toMatchObject({ ...RECORDED, requestedModel: MODEL, effort: "low", outcome: "stopped" });
    expect(session("claude-code")).toMatchObject(RECORDED);
  });

  test("on Codex, whose pair says so, has an inline provider of its own, the key in one variable, and is recorded so too, with no price of the model held", async () => {
    stored({ codex: { worker: { model: MODEL, provider: "openrouter", billing: "api", max_usd: 2 } } });
    expect(await start(worker("codex"))).toEqual({ status: 0, stdout: "last words\n", stderr: "" });
    expectCodex();
    expect(lastRun()).toMatchObject({ ...RECORDED, model: MODEL, cost: [{ model: MODEL, inputTokens: 10 }] });
    expect(session("codex")).toMatchObject(RECORDED);
  });

  test.each(["claude-code", "codex"] as const)("for one start on %s, goes on there after an answered question, on the same model and provider", async (host) => {
    const pin = host === "codex" ? [] : ["--served-by", "coreweave"];
    const check = () => (host === "codex" ? expectCodex() : expectClaudeCode('{"provider":{"only":["coreweave"]}}'));
    const ended = await start(onOpenRouter(host, ...pin), { asks: true });
    expect(ended).toMatchObject({ status: 0, stderr: "" });
    expect(ended.stdout).toContain(QUESTION.question);
    check();
    const provider = providerOverride();
    const first = lastRun();
    expect(first).toMatchObject({ ...RECORDED, stopCause: "input_required" });
    expect(store.runs.startOptions(first.id)).toMatchObject({ model: MODEL, provider: "openrouter", billing: "api", maxUsd: 5 });

    const { id } = store.questions.ofRun(first.id)!;
    await OPERATIONS.question_answer.run(store, PLANNER, { id, answer: "JSON", answered_by: "user" }, context());
    expect(await start(["worker", "--resume", id])).toEqual({ status: 0, stdout: "last words\n", stderr: "" });
    check();
    expect(providerOverride()).toBe(provider);
    expect(lastRun()).toMatchObject({ ...RECORDED, resumedFrom: first.id });
    expect(asked()).toEqual([generationId("resumed")]);
    expect([first.id, lastRun().id].map(joined)).toEqual([[reportOf(host, "first")], [reportOf(host, "resumed")]]);
    expect(session(host)).toMatchObject(RECORDED);
  }, SEVERAL_STARTS_MS);

  test.each(["claude-code", "codex"] as const)("on %s is ended at its limit by what its requests really cost", async (host) => {
    const ended = await start(onOpenRouter(host, "--max-usd", "2"), { waits: true }, { usd: 2.5 });
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(ended.stderr.trim()).toBe("tmb role start: the run reached its limit of $2: its requests really cost $2.5, by OpenRouter's reports, and tmb ended it");
    expect(lastRun()).toMatchObject({ ...RECORDED, outcome: "stopped", stopCause: "max_budget" });
    expect(joined(lastRun().id)).toEqual([reportOf(host, "first", 10, 2.5)]);
  });

  test.each(["claude-code", "codex"] as const)("on %s is ended as failed when OpenRouter refuses the key, and says how many requests have no cost", async (host) => {
    const ended = await start(onOpenRouter(host), { waits: true }, { status: 401 });
    expect(ended).toMatchObject({ status: 1, stdout: "" });
    expect(ended.stderr).toContain(`OpenRouter refused the key in ${VARIABLE}`);
    expect(ended.stderr).toContain("OpenRouter reported no cost for 1 of the run's 1 requests");
    expect(lastRun()).toMatchObject({ ...RECORDED, stopCause: "failed" });
    expect(joined(lastRun().id)).toEqual([]);
  });

  test("that ends well with a report that states no cost says so in one line, and keeps the report", async () => {
    const ended = await start(onOpenRouter("claude-code"), {}, { usd: null });
    expect(ended).toMatchObject({ status: 0, stdout: "last words\n" });
    expect(ended.stderr.trim()).toBe("tmb role start: OpenRouter reported no cost for 1 of the run's 1 requests, so the record lacks what they really cost");
    expect(joined(lastRun().id)).toMatchObject([{ providerRequestId: generationId("first"), usd: null }]);
  });

  test.each([
    ["the first ended the host", true, [], { outcome: "finished", stop_cause: null }],
    ["tmb ended the host at the limit", false, ["--max-usd", "0.4"], { outcome: "stopped", stop_cause: "max_budget" }],
  ] as const)("a stop signal during the last lookups ends them and records the run with the reports found so far, when %s", async (_, isInterrupted, limit, recorded) => {
    store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    store.createRole(PLANNER, { name: "lead", purpose: "Leads.", prompt: "You lead." });
    const args = ["lead", "agent=lead", "Lead.", "--host", "claude-code", "--provider", "openrouter", "--model", MODEL, ...limit];
    const { child, ended } = begin(args, { subagent: true, waits: true }, { usd: 0.5, lost: "subagent" });
    const lost = generationId("subagent");
    await until(() => lookups().includes(lost));
    if (isInterrupted) child.kill("SIGINT");
    await until(() => isGone(seen().pid));
    const before = lookups().length;
    await until(() => lookups().length >= before + 2);
    const atSignal = lookups().length;
    child.kill("SIGINT");
    const { stderr } = await ended();
    expect(lookups().length).toBeLessThanOrEqual(atSignal + 1);
    expect(child.signalCode).toBeNull();
    expect(stderr).toContain("OpenRouter reported no cost for 1 of the run's 2 requests");
    const run = store["log"].db.query("SELECT id, outcome, stop_cause FROM runs WHERE role = 'lead'").get() as { id: string };
    expect(run).toMatchObject(recorded);
    expect(joined(run.id)).toEqual([reportOf("claude-code", "first")]);
  }, SEVERAL_STARTS_MS);

  test("gives its provider and billing to a subagent started inside it, whose requests are looked up with the run's own", async () => {
    store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    store.createRole(PLANNER, { name: "lead", purpose: "Leads.", prompt: "You lead." });
    expect((await start(["lead", "agent=lead", "Lead.", "--host", "claude-code", "--provider", "openrouter", "--model", MODEL], { subagent: true })).status).toBe(0);
    const runs = store["log"].db.query("SELECT role, provider, billing FROM runs ORDER BY role").all();
    expect(runs).toEqual(["designer", "lead"].map((role) => ({ role, ...RECORDED })));
    const { id } = store["log"].db.query("SELECT id FROM runs WHERE role = 'lead'").get() as { id: string };
    expect(joined(id)).toEqual([reportOf("claude-code", "first"), reportOf("claude-code", "subagent", 5)]);
  });

  test.each(["claude-code", "codex"] as const)("on %s leaves the key in no argument, setting, record or line of output, whole or in part, even when the host writes it", async (host) => {
    const ended = await start(onOpenRouter(host), { says: `whole ${MADE_UP}, part ${MADE_UP.slice(20, 40)}\n`, exitCode: 1 });
    expect(ended.stderr).toContain("whole <API key>, part <API key>");
    for (const piece of [MADE_UP, MADE_UP.slice(20, 40)]) {
      for (const text of [ended.stdout, ended.stderr, JSON.stringify(seen().args)]) expect(text).not.toContain(piece);
      expect(filesHoldingText(path.join(project, ".tmb"), piece)).toEqual([]);
    }
  });

  test("reads the Keychain on macOS alone, and with no key there either is refused before the host runs, naming each place", async () => {
    const events = () => store["log"].db.query("SELECT count(*) AS n FROM events").get();
    const before = events();
    const items: string[] = [];
    const none: KeychainReader = (item) => (items.push(item), null);
    for (const host of ["claude-code", "codex"] as const) {
      const mac = await startKeyless(host, "darwin", none);
      expect(mac).toMatchObject({ status: 1, out: [] });
      expect(mac.err).toHaveLength(1);
      expect(mac.err[0]).toContain(`neither ${VARIABLE} nor the Keychain item tmb-adapter-openrouter holds an OpenRouter key`);
      expect(mac.err[0]).toContain("An OPENROUTER_API_KEY in the environment is not used by itself");
    }
    expect(items).toEqual(["tmb-adapter-openrouter", "tmb-adapter-openrouter"]);
    const linux = await startKeyless("codex", "linux", none);
    expect(linux.status).toBe(1);
    expect(linux.err).toHaveLength(1);
    expect(linux.err[0]).toContain(`${VARIABLE} holds no OpenRouter key`);
    expect(linux.err[0]).not.toContain("Keychain");
    expect(items).toHaveLength(2);
    expect(existsSync(seenFile())).toBe(false);
    expect(events()).toEqual(before);

    expect(await startKeyless("codex", "darwin", () => MADE_UP)).toEqual({ status: 0, out: ["last words"], err: [] });
    expectCodex();
  });

  test.each([
    [["--provider", "elsewhere", "--model", MODEL], 2, "--provider takes openrouter alone"],
    [["--provider", "openrouter"], 1, "name one with --model <maker/model>"],
    [["--provider", "openrouter", "--model", "opus"], 1, "by its own full ID, maker/model"],
    [["--provider", "openrouter", "--model", MODEL, "--server", "http://127.0.0.1:9"], 1, "--provider openrouter and --server do not go together"],
    [["--served-by", "coreweave"], 1, "need --provider openrouter"],
    [["--provider", "openrouter", "--model", MODEL, "--quantization", "fp8"], 1, "Codex has no way to send OpenRouter that choice"],
  ] as const)("refuses options that do not fit before the host runs: %p", async (args, status, why) => {
    const ended = await start(worker("codex", ...args));
    expect(ended).toMatchObject({ status, stdout: "" });
    expect(ended.stderr).toContain(why);
    expect(existsSync(seenFile())).toBe(false);
  });

  test("refuses the planner and a host that takes no key", async () => {
    writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", codex: "planner", antigravity: "planner" });
    expect((await start(["planner", "--host", "codex", "--provider", "openrouter", "--model", MODEL])).stderr).toContain("takes no --provider");
    expect((await start(["worker", `task_id=${task}`, "--host", "antigravity", "--provider", "openrouter", "--model", MODEL])).stderr).toContain("takes no API key from tmb yet");
  });
});

test("Claude Code's transcript shows an answer as ended once it has a stop reason or a later message follows it, and names its generation id", () => {
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = claudeHome();
  try {
    const transcript = path.join(claudeHome(), "projects", "one", `${SESSION}.jsonl`);
    mkdirSync(path.dirname(transcript), { recursive: true });
    const keep = (line: object) => appendFileSync(transcript, `${JSON.stringify({ sessionId: SESSION, ...line })}\n`);
    const part = (answer: Answer, stop_reason: string | null, requestId: string | undefined = generationId(answer)) =>
      keep({ type: "assistant", requestId, message: { id: heldId("claude-code", answer), role: "assistant", model: MODEL, stop_reason, usage: { input_tokens: 1 }, content: [] } });
    const look = HOST_ADAPTERS.find(({ id }) => id === "claude-code")!.openRouter!.requests!(SESSION);
    const shown = () => (look() as PaidUse).requests;
    const request = (answer: Answer, isEnded: boolean) => ({ id: heldId("claude-code", answer), providerRequestId: generationId(answer), isEnded });

    part("first", null);
    keep({ type: "api-request-route", provider: "customEndpoint" });
    expect(shown()).toEqual([request("first", false)]);
    keep({ type: "user", message: { role: "user", content: [] } });
    expect(shown()).toEqual([request("first", true)]);
    part("resumed", null);
    expect(shown()).toEqual([request("first", true), request("resumed", false)]);
    part("resumed", "end_turn");
    expect(shown()).toEqual([request("first", true), request("resumed", true)]);
    part("subagent", "end_turn", "");
    expect(shown()!.at(-1)).toEqual({ ...request("subagent", true), providerRequestId: null });
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = before;
  }
});
