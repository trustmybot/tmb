// A role that asks the planner a question midway and goes on once it is answered, with the real command, the real hooks,
// the real tool server and a stand-in for `claude` that keeps one transcript per session, as Claude Code does.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import "../../../src/adapters/index.ts";
import { OPERATIONS, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { allDone } from "../../lib/checklist.ts";
import { hostReportOf } from "../../lib/record-rows.ts";
import { CLI_ENTRY, REPO_ROOT } from "../../lib/paths.ts";
import { withParentClimb } from "../../lib/test-flag.ts";
import { commitWork, context, FEATURE, HUMAN, PLANNER, project, spec, store, useTaskProject } from "../../unit/engine/tools/handlers/tasks-fixtures.ts";

setDefaultTimeout(30_000);
/** For a test that starts tmb, its hooks and its tool server several times over. */
const SEVERAL_STARTS_MS = 60_000;
useTaskProject();

/** Made up, and shaped like no vendor's key. */
const MADE_UP = "made-up-value-for-this-test-only";
const SESSION = "asking-session";
const API = ["--host", "claude-code", "--model", "claude-haiku-5-5", "--effort", "low", "--billing", "api", "--max-usd", "2"];
const QUESTION = { question: "Which format does the export take?", options: ["CSV", "JSON"], recommended: "JSON" };

/** One turn of the stand-in: the tools it calls in order, the tokens it reports, how it exits, and where it hangs, if it does: before its first hook, or once its tools answered. */
type Turn = { calls?: { name: string; args: Record<string, unknown> }[]; tokens: number; cost: number; exitCode?: number; hangs?: "unclaimed" | "asked" };
type Seen = { args: string[]; cwd: string; env: Record<string, string>; answers: { ok: boolean; text: string }[] };

const home = () => path.join(project, "claude-home");
const transcript = () => path.join(home(), "projects", "one", `${SESSION}.jsonl`);
const launches = () => path.join(project, "launches");
/** The process id of each host that ran, in order. */
const launched = () => (existsSync(launches()) ? readFileSync(launches(), "utf8").trim().split("\n").map(Number) : []);
const seen = () => JSON.parse(readFileSync(path.join(project, "seen.json"), "utf8")) as Seen;

function script(name: string, body: string): string {
  const bin = path.join(project, "bin");
  mkdirSync(bin, { recursive: true });
  const file = path.join(bin, name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  return file;
}

function standIn({ calls = [], tokens, cost, exitCode = 0, hangs }: Turn): string {
  const tmb = script("tmb-from-source", `#!/bin/sh\nexec '${process.execPath}' '${CLI_ENTRY}' "$@"\n`);
  const file = script(
    "claude.ts",
    `import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { askToolServer } from ${JSON.stringify(path.join(REPO_ROOT, "tests/lib/tool-server.ts"))};
const args = process.argv.slice(2);
const cwd = process.cwd();
const file = ${JSON.stringify(transcript())};
const resumed = args.includes("--resume");
if (resumed && !existsSync(file)) process.exit(1);
appendFileSync(${JSON.stringify(launches())}, process.pid + "\\n");
if (${hangs === "unclaimed"}) await Bun.sleep(60_000);
const hook = (name: string, event: string, more = {}) =>
  spawnSync(process.execPath, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "claude-code"], { cwd, encoding: "utf8", input: JSON.stringify({ session_id: "${SESSION}", cwd, hook_event_name: event, transcript_path: file, ...more }) });
hook("session-start", "SessionStart", { source: resumed ? "resume" : "startup" });
const say = (line: object) => console.log(JSON.stringify({ session_id: "${SESSION}", ...line }));
say({ type: "system", subtype: "init", model: "claude-haiku-5-5", apiKeySource: process.env.ANTHROPIC_API_KEY === undefined ? "none" : "ANTHROPIC_API_KEY" });
hook("user-prompt-submit", "UserPromptSubmit", { prompt: args[args.indexOf("-p") + 1] });
const usage = { input_tokens: ${tokens}, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
mkdirSync(path.dirname(file), { recursive: true });
const now = () => new Date().toISOString();
appendFileSync(file, [
  { type: "user", timestamp: now(), sessionId: "${SESSION}", message: { role: "user", content: args[args.indexOf("-p") + 1] } },
  { type: "assistant", timestamp: now(), sessionId: "${SESSION}", requestId: "r" + ${tokens}, message: { id: "m" + ${tokens}, role: "assistant", model: "claude-haiku-5-5", usage, content: [{ type: "tool_use", id: "t" + ${tokens}, name: "Bash", input: {} }] } },
].map((line) => JSON.stringify(line) + "\\n").join(""));
const answers = await askToolServer(${JSON.stringify(tmb)}, cwd, { ...process.env, CLAUDE_CODE_SESSION_ID: "${SESSION}", CLAUDE_PROJECT_DIR: ${JSON.stringify(project)} }, ${JSON.stringify(calls)});
writeFileSync(${JSON.stringify(path.join(project, "seen.json"))}, JSON.stringify({ args, cwd, env: process.env, answers }));
if (${hangs === "asked"}) await Bun.sleep(60_000);
hook("stop", "Stop");
const used = (tokens: number, costUSD: number) => ({ "claude-haiku-5-5": { inputTokens: tokens, outputTokens: 1, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD } });
// The conversation's totals count its earlier processes too, as Claude Code's do.
const earlier = resumed ? 1000 : 0;
say({ type: "result", subtype: "success", is_error: false, result: "last words", total_cost_usd: earlier + ${cost}, num_turns: 1, usage, modelUsage: used(earlier + ${tokens}, earlier + ${cost}), model_usage_since_last_result: used(${tokens}, ${cost}) });
hook("session-end", "SessionEnd");
// The tool server helper leaves a timer that would hold the process open.
process.exit(${exitCode});
`,
  );
  script("claude", `#!/bin/sh\nexec '${process.execPath}' '${file}' "$@"\n`);
  return path.join(project, "bin");
}

function environment(turn: Turn, over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  rmSync(path.join(project, "seen.json"), { force: true });
  return withParentClimb({ ...process.env, HOME: project, CLAUDE_CONFIG_DIR: home(), TMB_ANTHROPIC_API_KEY: MADE_UP, PATH: `${standIn(turn)}${path.delimiter}${process.env.PATH ?? ""}`, ...over }) as NodeJS.ProcessEnv;
}

function start(args: string[], turn: Turn, over: Record<string, string | undefined> = {}) {
  const env = environment(turn, over);
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI_ENTRY, "role", "start", ...args], { cwd: project, encoding: "utf8", env, input: "" });
  return { status, stdout, stderr };
}

/** The same start, still running when this returns. */
const startBeside = (args: string[], env: NodeJS.ProcessEnv) => Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", ...args], { cwd: project, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });

async function until(holds: () => boolean): Promise<void> {
  for (const stop = Date.now() + 20_000; !holds(); await Bun.sleep(20)) if (Date.now() > stop) throw new Error("waited 20 s in vain");
}

const isRunning = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
async function killed(pid: number): Promise<void> {
  process.kill(pid, "SIGKILL");
  await until(() => !isRunning(pid));
}

const started = () => existsSync(path.join(project, "seen.json"));
const ask = (role: string) => ({ name: "question_ask", args: { role, ...QUESTION } });
const answered = (id: string, answer = "JSON, as the other exports do") => OPERATIONS.question_answer.run(store, PLANNER, { id, answer, answered_by: "user" }, context());
const runs = (task: string) => store.listTaskRuns(task);

function openTask(): { id: string; worktree: string } {
  writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
  const { id, worktree } = taskStart(store, PLANNER, spec(), context());
  return { id, worktree };
}

describe.skipIf(process.platform === "win32")("a role that asks a question midway", () => {
  test("ends as input_required, is answered, and goes on in the same conversation on the same model, billing and folder, as a run of its own that closes the task", async () => {
    const { id: task, worktree } = openTask();
    const asked = start(["worker", `task_id=${task}`, ...API], { calls: [ask("worker")], tokens: 100, cost: 0.5, exitCode: 1 });
    const first = seen();
    expect(first.answers).toMatchObject([{ ok: true, text: expect.stringContaining("End your turn now") }]);
    const [run] = runs(task);
    const question = store.questions.ofRun(run!.id)!;
    expect(run).toMatchObject({ outcome: "stopped", stopCause: "input_required", stopDetail: QUESTION.question, endedAt: expect.any(String), cost: [{ inputTokens: 100 }], toolCalls: 1 });
    expect(question).toMatchObject({ ...QUESTION, answer: null });
    expect(asked.status).toBe(0);
    expect(asked.stdout).toStartWith(`The worker asks a question and waits for the answer:\n\n${QUESTION.question}\n\nOptions:\n- CSV\n- JSON (recommended)\n\nNext: answer it with the question_answer tool, with id ${question.id}`);
    expect(asked.stdout).not.toContain("last words");

    const { command, folder, argv } = await answered(question.id);
    expect({ command, folder }).toEqual({ command: `${argv[0]} role start worker --resume ${question.id}`, folder: worktree });
    commitWork(worktree);
    const ended = start(["worker", "--resume", question.id], { calls: [{ name: "task_close", args: { role: "worker", ...allDone(store, task) } }], tokens: 7, cost: 0.25 });
    expect(ended).toEqual({ status: 0, stdout: "last words\n", stderr: "" });
    const next = seen();
    expect(next.answers).toMatchObject([{ ok: true }]);
    expect(store.getTask(task)?.state).toBe("done");

    const prompt = next.args[next.args.indexOf("-p") + 1]!;
    expect(prompt).toContain(QUESTION.question);
    expect(prompt).toContain("The user's answer: JSON, as the other exports do");
    // The same command but for its prompt and the session it goes on with.
    const rest = ({ args }: Seen) => args.filter((_, at) => at !== args.indexOf("-p") + 1);
    expect(rest(next)).toEqual(["-p", "--resume", SESSION, ...rest(first).slice(1)]);
    expect(rest(next)).toContain("Edit(**)");
    expect(next.cwd).toBe(first.cwd);
    expect(next.env).toMatchObject({ CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1", ANTHROPIC_API_KEY: MADE_UP });

    const [before, after] = runs(task);
    expect(before).toEqual(run!);
    expect(after).toMatchObject({ resumedFrom: run!.id, sessionId: run!.sessionId, outcome: "finished", stopCause: null, billing: "api", requestedModel: "claude-haiku-5-5", effort: "low", cost: [{ inputTokens: 7, outputTokens: 1 }] });
    expect([before, after].map((each) => each!.vendorReportedCost)).toMatchObject([{ amount: 0.5 }, { amount: 0.25 }]);
    expect(hostReportOf(store, after!.id)).toMatchObject({ tokens: [{ inputTokens: 7, costUSD: 0.25 }], turns: 1 });
    expect(store.getSession(run!.sessionId!)?.endedAt).toEqual(expect.any(String));
  }, SEVERAL_STARTS_MS);

  test("may ask again after an answer, with a limit of its own for that start, and ends as finished when it closes its task after it asked", async () => {
    const { id: task, worktree } = openTask();
    start(["worker", `task_id=${task}`, ...API], { calls: [ask("worker")], tokens: 100, cost: 0.5 });
    await answered(store.questions.ofRun(runs(task)[0]!.id)!.id);
    const again = start(["worker", "--resume", store.questions.ofRun(runs(task)[0]!.id)!.id, "--max-usd", "9"], { calls: [ask("worker")], tokens: 30, cost: 0.1 });
    expect(again.stdout).toContain(QUESTION.question);
    expect(seen().args.join(" ")).toContain("--max-budget-usd 9 ");
    const second = runs(task)[1]!;
    expect(second).toMatchObject({ stopCause: "input_required", usageSource: "transcript", toolCalls: 1, cost: [{ inputTokens: 30 }] });
    await answered(store.questions.ofRun(second.id)!.id);

    commitWork(worktree);
    const closing = { name: "task_close", args: { role: "worker", ...allDone(store, task) } };
    const ended = start(["worker", "--resume", store.questions.ofRun(second.id)!.id], { calls: [ask("worker"), closing], tokens: 4, cost: 0.1 });
    expect(seen().args.join(" ")).toContain("--max-budget-usd 9 ");
    expect(ended).toMatchObject({ status: 0, stdout: "last words\n" });
    expect(runs(task)[2]).toMatchObject({ resumedFrom: second.id, outcome: "finished", stopCause: null, cost: [{ inputTokens: 4 }] });
  }, SEVERAL_STARTS_MS);

  test("on the subscription, a role the project created asks and goes on with no task, its start line rebuilt", async () => {
    openTask();
    store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
    const asked = start(["designer", "agent=designer", "Draw it.", "--host", "claude-code"], { calls: [ask("designer")], tokens: 50, cost: 0 }, { TMB_ANTHROPIC_API_KEY: undefined });
    expect(asked).toMatchObject({ status: 0, stderr: "" });
    const session = store.sessionOf("claude-code", SESSION)!.id;
    const first = store.claimedRun(session)!;
    expect(first).toMatchObject({ role: "designer", stopCause: "input_required" });
    const { id } = store.questions.ofRun(first.id)!;
    await answered(id);
    expect(start(["designer", "--resume", id], { tokens: 5, cost: 0 }, { TMB_ANTHROPIC_API_KEY: undefined })).toEqual({ status: 0, stdout: "last words\n", stderr: "" });
    expect(store.claimedRun(session)).toMatchObject({ role: "designer", resumedFrom: first.id, outcome: "finished", cost: [{ inputTokens: 5 }] });
  }, SEVERAL_STARTS_MS);

  test("goes on nowhere, and starts no host, without an answer, for another role, once continued or closed, or when the host lost the conversation", async () => {
    const { id: task } = openTask();
    start(["worker", `task_id=${task}`, ...API], { calls: [ask("worker")], tokens: 100, cost: 0.5 });
    const { id } = store.questions.ofRun(runs(task)[0]!.id)!;
    const refusedWith = (why: string, args = ["worker", "--resume", id], status = 1) => {
      const before = store["log"].db.query("SELECT count(*) AS n FROM events").get();
      const ended = start(args, { tokens: 1, cost: 0 });
      expect(ended).toMatchObject({ status, stdout: "" });
      expect(ended.stderr).toContain(why);
      expect(started()).toBe(false);
      expect(store["log"].db.query("SELECT count(*) AS n FROM events").get()).toEqual(before);
    };
    refusedWith("has no answer yet; answer it first with the question_answer tool");
    refusedWith("no question 01MA0000000000000000000000 is in this project's record", ["worker", "--resume", "01MA0000000000000000000000"]);
    refusedWith("reads the rest from the run that asked", ["worker", `task_id=${task}`, "--resume", id, "--model", "m"], 2);
    await answered(id);
    refusedWith(`continue it with \`role start worker --resume ${id}\``, ["reviewer", "--resume", id]);
    const kept = readFileSync(transcript(), "utf8");
    rmSync(transcript());
    refusedWith(`role start worker task_id=${task} --host claude-code --model claude-haiku-5-5 --effort low --billing api --max-usd 2\` and put the answer in it`);
    writeFileSync(transcript(), kept);
    start(["worker", "--resume", id], { tokens: 3, cost: 0.1 });
    refusedWith(`run ${runs(task)[1]!.id} went on with its answer already`);
  }, SEVERAL_STARTS_MS);

  test("is continued once by two starts at the same moment: one runs, the other starts no host and exits 1 with one line", async () => {
    const { id: task } = openTask();
    start(["worker", `task_id=${task}`, ...API], { calls: [ask("worker")], tokens: 100, cost: 0.5 });
    const { id } = store.questions.ofRun(runs(task)[0]!.id)!;
    await answered(id);
    const env = environment({ tokens: 7, cost: 0.25 });
    const both = [1, 2].map(() => startBeside(["worker", "--resume", id], env));
    const ended = await Promise.all(both.map(async (each) => ({ status: await each.exited, stderr: await new Response(each.stderr).text() })));
    ended.sort((a, b) => a.status - b.status);
    expect(ended).toEqual([{ status: 0, stderr: "" }, { status: 1, stderr: expect.stringMatching(/^tmb role start: question \w+ [^\n]*\n$/u) }]);
    expect(launched()).toHaveLength(2);
    expect(runs(task)).toMatchObject([{ stopCause: "input_required" }, { cost: [{ inputTokens: 7 }], vendorReportedCost: { amount: 0.25 } }]);
  }, SEVERAL_STARTS_MS);

  test("is held by a start only while it or its host runs: one that could not start or was killed before its claim leaves it free", async () => {
    const { id: task } = openTask();
    start(["worker", `task_id=${task}`, ...API], { calls: [ask("worker")], tokens: 100, cost: 0.5 });
    const { id } = store.questions.ofRun(runs(task)[0]!.id)!;
    await answered(id);
    const resume = ["worker", "--resume", id];
    expect(start(resume, { tokens: 1, cost: 0 }, { PATH: path.join(project, "empty") })).toMatchObject({ status: 1, stderr: expect.stringContaining("could not start") });

    const held = startBeside(resume, environment({ tokens: 1, cost: 0, hangs: "unclaimed" }));
    await until(() => launched().length === 2 && store.questions.reservation(id)?.processes.length === 2);
    const refused = () => expect(start(resume, { tokens: 1, cost: 0 })).toMatchObject({ status: 1, stderr: expect.stringContaining("another start goes on with it already") });
    refused();
    held.kill("SIGKILL");
    await held.exited;
    refused();
    expect(launched()).toHaveLength(2);
    await killed(launched()[1]!);
    expect(start(resume, { tokens: 7, cost: 0.25 })).toMatchObject({ status: 0, stderr: "" });
    expect(runs(task)).toMatchObject([{ stopCause: "input_required" }, { cost: [{ inputTokens: 7 }] }]);
  }, SEVERAL_STARTS_MS);

  test("goes on after the start that asked and its host were killed: the run that asked ends as input_required with what it used, and not while its host runs", async () => {
    const { id: task } = openTask();
    const asking = startBeside(["worker", `task_id=${task}`, ...API], environment({ calls: [ask("worker")], tokens: 100, cost: 0.5, hangs: "asked" }));
    await until(started);
    const [run] = runs(task);
    const { id } = store.questions.ofRun(run!.id)!;
    asking.kill("SIGKILL");
    await asking.exited;
    const { argv } = await answered(id);
    const resume = argv.slice(argv.indexOf("start") + 1);
    expect(start(resume, { tokens: 1, cost: 0 })).toMatchObject({ status: 1, stderr: expect.stringContaining("still runs") });
    expect(store.getRun(run!.id)!.endedAt).toBeNull();
    await killed(launched()[0]!);
    expect(start(resume, { tokens: 7, cost: 0.25 })).toMatchObject({ status: 0, stderr: "" });
    expect(runs(task)).toMatchObject([
      { id: run!.id, outcome: "stopped", stopCause: "input_required", stopDetail: QUESTION.question, usageSource: "transcript", cost: [{ inputTokens: 100 }] },
      { resumedFrom: run!.id, cost: [{ inputTokens: 7 }], billing: "api" },
    ]);
  }, SEVERAL_STARTS_MS);

  test("a reviewer's question waits on its feature branch, whose brief shows it, and is dropped once the branch is judged", async () => {
    const { id: task, worktree } = openTask();
    commitWork(worktree);
    await OPERATIONS.task_close.run(store, PLANNER, { ...allDone(store, task), reason: "a test's own close" }, context());
    await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE, review: "standard" }, context());
    const asked = start(["reviewer", `feature=${FEATURE}`, "--host", "claude-code"], { calls: [ask("reviewer")], tokens: 100, cost: 0 });
    expect(asked).toMatchObject({ status: 0, stderr: "" });
    expect(asked.stdout).toStartWith("The reviewer asks a question");
    const feature = store.findFeature(FEATURE)!;
    const brief = (await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, context())) as { question?: { id: string; next: string } };
    expect(brief.question).toMatchObject({ ...QUESTION, next: expect.stringContaining("question_answer") });
    const { id, runId } = store.questions.shownOn({ featureId: feature.id })!;
    await answered(id);
    expect(start(["reviewer", "--resume", id], { tokens: 9, cost: 0 }).status).toBe(0);
    expect(store.claimedRun(store.getRun(runId)!.sessionId!)).toMatchObject({ role: "reviewer", featureId: feature.id, resumedFrom: runId, cost: [{ inputTokens: 9 }] });
  }, SEVERAL_STARTS_MS);
});
