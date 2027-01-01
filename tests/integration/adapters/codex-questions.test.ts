// Every tool that asks the user something, on Codex: its questions laid out for Codex's own question tool or
// as numbered text, and the answers stored or applied (trustmybot/tmb#1324). No codex runs; gh is a stub.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AskUserLayout } from "../../../src/adapters/codex/ask-user.ts";
import { adapter } from "../../../src/adapters/codex/index.ts";
import { plannedDoctor } from "../../../src/cli/commands/doctor/index.ts";
import { type CommandPlans, DEFAULT_LABEL_LIST, type FeedbackEnv, type LocalModelsFinder, readSettings, type TextLayout, unsetSetting, writeSetting } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import * as feedback from "../../lib/feedback.ts";
import { openCopiedProjectStore, withRecordAt } from "../../lib/record.ts";
import { LOGINS, severalLogins, type Shown } from "../../lib/setup-questions.ts";
import { CLI, tmbProcesses } from "../../lib/tmb-processes.ts";
import { buildDir, endedSession, oldBuild, sessionFile } from "../../unit/cli/doctor-fixable.ts";
import * as doctor from "../../unit/cli/doctor-fixtures.ts";

setDefaultTimeout(30_000);

const processes = tmbProcesses("tmb-codex-questions-");
afterAll(() => processes.cleanup());

const open: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

function toolSession(project: string, more: { feedback?: FeedbackEnv; commandPlans?: CommandPlans; localModels?: LocalModelsFinder } = {}): ToolSession {
  const none = undefined;
  const session = new ToolSession(project, "codex", false, more.feedback, none, none, none, none, adapter.askHuman, adapter.recommendModels, none, null, none, none, none, none, none, none, none, none, none, none, none, none, more.localModels, none, none, more.commandPlans, none, false, none, () => "tmb");
  open.push(() => session.close());
  return session;
}

async function called<T>(session: ToolSession, tool: string, args: Record<string, unknown> = {}): Promise<T> {
  const { content, isError } = await session.call(tool, { ...args, role: "planner" });
  const { text } = content[0] as { text: string };
  if (isError) throw new Error(text);
  return JSON.parse(text) as T;
}

type Asked<Layout> = { ask: Shown<Layout>; then: string };
type Answered = { stored: string[]; refused?: { id: string }[]; next?: string; push_gate?: unknown };

describe("onboarding's questions", () => {
  let project: string;
  let store: Store;
  let session: ToolSession;

  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-codex-questions-"));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    severalLogins(store, project);
    session = toolSession(project);
    open.push(() => rmSync(project, { recursive: true, force: true }), () => store.close());
  });

  const laidOut = async (ids: string[]) => (await called<Asked<AskUserLayout>>(session, "settings_questions", { ask: ids })).ask;
  const inText = async (ids: string[], more = {}) => (await called<Asked<TextLayout>>(session, "settings_questions", { ask: ids, ...more })).ask;

  test("are laid out for request_user_input_async once picked, and a picked option or a typed text is stored", async () => {
    expect((await called<{ ask?: unknown }>(session, "settings_questions")).ask).toBeUndefined();
    for (const [answer, account] of [[LOGINS[1], LOGINS[1]], ["ann", "ann"]] as const) {
      const [{ show }] = (await laidOut(["account"])) as [Shown<AskUserLayout>[number]];
      expect(show.tool).toBe("request_user_input_async");
      const [{ title, options }] = show.questions as [AskUserLayout["questions"][number]];
      expect(title).toBe("Which GitHub login is yours?");
      await called(session, "settings_answer", { answers: { [title]: options!.find((text) => text.includes(answer)) ?? answer } });
      expect(readSettings(store).account).toEqual([account]);
      unsetSetting(store, { kind: "human" }, "account");
    }
  });

  test("asked again as_text come whole as numbered text, store nothing, and take a number", async () => {
    await laidOut(["account"]);
    await expect(called(session, "settings_answer", { answers: { account: "2" } })).rejects.toThrow("last shown as numbered text");
    const [group] = await inText(["account"], { as_text: true });
    for (const login of LOGINS) expect(group!.show.text).toContain(login);
    expect(readSettings(store).account).toBeNull();
    await called(session, "settings_answer", { answers: { account: "2" } });
    expect(readSettings(store).account).toEqual([LOGINS[1]]);
  });

  test("with one to pick several of come whole as numbered text, beside a group that is laid out", async () => {
    writeFileSync(path.join(project, "web", "package.json"), JSON.stringify({ scripts: { lint: "x", test: "x" } }));
    const [remote, workspace] = await inText(["account", "checks:web"]);
    expect((remote!.show as unknown as AskUserLayout).questions).toHaveLength(1);
    expect(workspace!.show).not.toHaveProperty("questions");
    expect(workspace!.show.text).toContain("  1. npm run lint");
    await called(session, "settings_answer", { answers: { "checks:web": "1, 2" } });
    expect(readSettings(store).repos?.web?.checks).toEqual(["npm run lint", "npm run test"]);
  });

  test("refused leave the others stored, and are asked again with the question tool", async () => {
    await inText(["checks:web"]);
    const result = await called<Answered>(session, "settings_answer", { answers: { account: "not a login!", "checks:web": "make verify" } });
    expect(result.refused).toMatchObject([{ id: "account" }]);
    expect(result.next).toContain('call settings_questions with ask ["account"].');
    expect(readSettings(store)).toMatchObject({ account: null, repos: { web: { checks: ["make verify"] } } });
  });

  test("on another tool's push hook add tmb's line only on a yes", async () => {
    const hook = path.join(project, "web", ".git", "hooks", "pre-push");
    writeFileSync(hook, "#!/bin/sh\necho lint\n", { mode: 0o755 });
    for (const [words, on] of [["No, leave the hook", false], ["Yes, add the line", true]] as const) {
      const before = readFileSync(hook, "utf8");
      const [{ show }] = (await laidOut(["push_gate:web"])) as [Shown<AskUserLayout>[number]];
      const { title, options } = show.questions[0]!;
      const { push_gate } = await called<Answered>(session, "settings_answer", { answers: { [title]: options!.find((text) => text.includes(words)) } });
      expect(push_gate !== undefined).toBe(on);
      expect(readFileSync(hook, "utf8") !== before).toBe(on);
    }
  });

  test("on a role's local model store the pick with its server", async () => {
    const server = "http://127.0.0.1:11434";
    session = toolSession(project, { localModels: async () => [{ name: "Ollama", url: server, models: ["m-0", "m-1"].map((model) => ({ model, toolsKnown: true })), excluded: [] }] });
    const [{ show }] = (await laidOut(["local_model:worker"])) as [Shown<AskUserLayout>[number]];
    const { title, options } = show.questions[0]!;
    await called(session, "settings_answer", { answers: { [title]: options!.find((text) => text.includes("m-1 at")) } });
    expect(readSettings(store).role_models?.codex).toEqual({ worker: { model: "m-1", server } });
  });
});

describe("doctor's fixes", () => {
  doctor.setUpEachTest();
  const COMMAND = { command: "doctor --fix" };
  type Plan = { ask: TextLayout; fingerprint: string };

  test("come as numbered text, a stale plan's too, and just the picked ones are applied", async () => {
    oldBuild();
    const session = toolSession(doctor.project, { commandPlans: { "doctor --fix": () => plannedDoctor(doctor.env(), { inSession: true }) } });
    const { ask, fingerprint } = await called<Plan>(session, "command_plan", COMMAND);
    expect(ask.text).toContain("  1. ");
    endedSession();
    const { state, plan } = await called<{ state: string; plan: Plan }>(session, "command_apply", { ...COMMAND, answers: { fixes: "1" }, fingerprint });
    expect(state).toBe("stale");
    const line = plan.ask.text.split("\n").find((one) => one.includes("1.1.0") && /^ {2}\d+\. /.test(one))!;
    expect(await called(session, "command_apply", { ...COMMAND, answers: { fixes: line.trim().split(".")[0] }, fingerprint: plan.fingerprint })).toMatchObject({ state: "applied", changed: [{}] });
    expect([existsSync(buildDir("1.1.0")), existsSync(sessionFile())]).toEqual([false, true]);
  });
});

describe("the question on a drafted report", () => {
  feedback.setUpEachTest();

  test("is laid out for the question tool, after the whole report, and its answer sends it", async () => {
    const env = feedback.fakeEnv({ github: feedback.fakeGithub(true) });
    await feedback.withStore(async () => {});
    const session = toolSession(feedback.project, { feedback: env });
    const { draft_id, report, ask, next, search_skipped } = await called<{
      draft_id: string; report: string; ask: AskUserLayout; next: string; search_skipped: string[];
    }>(session, "feedback_draft", { ...feedback.DRAFT_INPUT, command: "task_close", error: "Error: boom" });
    expect(search_skipped).toContainEqual(expect.stringContaining("a GitHub search was not requested"));
    expect(env.github.searches).toEqual([]);
    expect(next).toMatch(/draft only, show it and stop/i);
    expect(next).toMatch(/show the user the whole report first, word for word.*then ask the question.*pass the user's answer to feedback_send/i);
    expect(report).toContain(feedback.DRAFT_INPUT.what_happened);
    expect(report).toContain("Error: boom");

    expect(ask.tool).toBe("request_user_input_async");
    expect(ask.questions).toHaveLength(1);
    const { title, options } = ask.questions[0]!;
    expect(title).toContain("read it whole");
    expect(title).toContain("What should tmb do with this report?");
    expect(ask.ids).toEqual({ [title]: "send" });
    expect(options).toEqual([expect.stringContaining("Send a new report"), expect.stringContaining("Send nothing")]);
    expect(env.github.issues).toEqual([]);
    expect(env.github.comments).toEqual([]);

    expect(await called(session, "feedback_send", { draft_id, answer: { [title]: options![0] } })).toMatchObject({ route: "issue" });
    expect(env.github.issues).toHaveLength(1);
    const [issue] = env.github.issues;
    expect(report).toBe(`Title: ${issue!.title}

${issue!.body.trimEnd()}`);
  });
});

test("a session's own `tmb mcp` lays the questions out for Codex, and asks a client that shows forms nothing itself", async () => {
  const project = processes.setUpProject("true");
  withRecordAt(project, (store) => {
    severalLogins(store, project);
    // Nothing is read from the remote: no poll, and no repo without a list.
    writeSetting(store, { kind: "human" }, "sync", { enabled: false });
    writeSetting(store, { kind: "human" }, "labels", DEFAULT_LABEL_LIST);
  });
  const client = new Client({ name: "codex", version: "1" }, { capabilities: { elicitation: { form: {}, url: {} } } });
  const requests: string[] = [];
  client.fallbackRequestHandler = async ({ method }) => (requests.push(method), {});
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--host", "codex", "--project", project], env: processes.env, stderr: "pipe" }));
  open.push(() => client.close());
  const { content } = (await client.callTool({ name: "settings_questions", arguments: { ask: ["account"], role: "planner" } })) as { content: { text: string }[] };
  expect(JSON.parse(content[0]!.text)).toMatchObject({ ask: [{ show: { tool: "request_user_input_async", questions: [{ title: "Which GitHub login is yours?" }] } }] });
  expect(requests).toEqual([]);
});
