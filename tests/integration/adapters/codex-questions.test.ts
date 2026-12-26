// Every tool that asks the user something, on Codex: the form a client of each protocol gets, what the
// tool answers, and the answers stored or applied (trustmybot/tmb#1134). No codex runs; gh is a stub.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { adapter } from "../../../src/adapters/codex/index.ts";
import { plannedDoctor } from "../../../src/cli/commands/doctor/index.ts";
import { type Answers, type CommandPlans, type FeedbackEnv, type Question, type QuestionForm, type QuestionOption, readSettings, type TextLayout } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import * as feedback from "../../lib/feedback.ts";
import { type Fill, formClient, modernClient, type Protocol, PROTOCOLS, type TestClient } from "../../lib/form-client.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";
import { CLI, tmbProcesses } from "../../lib/tmb-processes.ts";
import { buildDir, endedSession, oldBuild, sessionFile } from "../../unit/cli/doctor-fixable.ts";
import * as doctor from "../../unit/cli/doctor-fixtures.ts";

setDefaultTimeout(30_000);

const processes = tmbProcesses("tmb-codex-forms-");
afterAll(() => processes.cleanup());

const open: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
});

function toolSession(project: string, more: { unattended?: boolean; feedback?: FeedbackEnv; commandPlans?: CommandPlans; host?: string } = {}): ToolSession {
  const none = undefined;
  const session = new ToolSession(project, more.host ?? "codex", more.unattended ?? false, more.feedback, none, none, none, none, none, adapter.recommendModels, none, null, none, none, none, none, none, none, none, none, none, none, none, none, none, none, none, more.commandPlans, adapter.askInForms);
  open.push(() => session.close());
  return session;
}

async function connected(protocol: Protocol, session: ToolSession, fill: Fill, capabilities?: Record<string, unknown>): Promise<TestClient> {
  const client = await formClient(protocol, session, fill, capabilities);
  open.push(() => client.close());
  return client;
}

type Told = { ask?: TextLayout; answers?: Record<string, unknown>; then: string; next: string; [field: string]: unknown };
async function told(client: TestClient, tool: string, args: Record<string, unknown> = {}): Promise<Told> {
  const { isError, text } = await client.call(tool, { ...args, role: "planner" });
  if (isError) throw new Error(text);
  return JSON.parse(text) as Told;
}

/** Fills each field by the first pattern its description matches: the option whose text holds the words, or the words as typed text. */
const filling = (picks: [RegExp, string][]): Fill => ({ requestedSchema: { properties } }) => ({
  action: "accept",
  content: Object.fromEntries(
    Object.entries(properties).flatMap(([name, { description, oneOf }]) => {
      const words = picks.find(([about]) => about.test(description))?.[1];
      if (words === undefined) return oneOf === undefined ? [] : [[name, oneOf[0]!.const]];
      return [[name, oneOf === undefined ? words : oneOf.find(({ title }) => title.includes(words))!.const]];
    }),
  ),
});
const declining: Fill = () => ({ action: "decline" });
const cancelling: Fill = () => ({ action: "cancel" });
const broken: Fill = () => {
  throw new Error("cannot display this form");
};
const garbled: Fill = () => ({ action: "accept", content: { q01: "quokka" } });

describe.each(PROTOCOLS)("onboarding's questions, protocol %s", (protocol) => {
  let project: string;
  let store: Store;

  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-codex-questions-"));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    store = opened.store;
    open.push(() => rmSync(project, { recursive: true, force: true }), () => store.close());
  });

  test("are asked in one form in tmb's order, a typed model in a second, and the answers are stored as they are", async () => {
    const session = toolSession(project);
    const { ask } = await told(await connected(protocol, session, declining), "settings_questions", { as_text: true });
    const first = filling([[/GitHub repo/, "Ignore"], [/for the worker\?/, "Luna"], [/for the reviewer\?/, "Something else"]]);
    const client = await connected(protocol, session, (form) => (Object.keys(form.requestedSchema.properties).length === 1 ? filling([[/reviewer/, "gpt-6.2-sol:high"]])(form) : first(form)));
    const { answers, ask: left, then } = await told(client, "settings_questions");
    expect(client.forms).toHaveLength(2);
    const fields = client.forms[0]!.requestedSchema.properties;
    expect(Object.keys(fields).toSorted()).toEqual(Object.keys(fields));
    expect(Object.values(fields).map(({ description }) => Object.entries(ask!.ids).find(([sentence]) => description.includes(sentence))?.[1])).toEqual(Object.values(ask!.ids));
    expect(left).toBeUndefined();
    expect(answers).toMatchObject({ "role_model:reviewer": "gpt-6.2-sol:high" });
    expect(then).toContain("Pass it to settings_answer as it is");
    expect(readSettings(store).sync?.preset).toBeUndefined();
    await told(client, "settings_answer", { answers });
    expect(readSettings(store).sync).toMatchObject({ preset: "ignore" });
    expect(readSettings(store).role_models?.codex).toMatchObject({ worker: { model: "gpt-6-luna", effort: "medium" }, reviewer: { model: "gpt-6.2-sol", effort: "high" } });
  });

  test("come whole as numbered text when the form is declined, cancelled, fails or cannot be read, and store nothing", async () => {
    const session = toolSession(project);
    const before = readSettings(store);
    const { ask } = await told(await connected(protocol, session, declining), "settings_questions", { as_text: true });
    const typing = filling([[/for the worker\?/, "Something else"]]);
    const secondCancelled: Fill = (form) => (Object.keys(form.requestedSchema.properties).length === 1 ? { action: "cancel" } : typing(form));
    for (const [fill, why, forms] of [[declining, "declined", 1], [cancelling, "cancelled", 1], [broken, "could not be shown", 1], [garbled, "could not be shown or read", 1], [secondCancelled, "cancelled", 2]] as const) {
      const client = await connected(protocol, session, fill);
      const answer = await told(client, "settings_questions");
      expect(client.forms).toHaveLength(forms);
      expect(answer.ask).toEqual(ask!);
      expect(answer.answers).toBeUndefined();
      expect(answer.then).toMatch(new RegExp(`was not answered: it .*${why}`));
      expect(readSettings(store)).toEqual(before);
    }
    const client = await connected(protocol, session, declining);
    await told(client, "settings_questions");
    await told(client, "settings_answer", { answers: { "role_model:worker": "3" } });
    expect(readSettings(store).role_models?.codex?.worker).toMatchObject({ model: "gpt-6-luna" });
  });

  test("open no form for a client without forms, in an unattended run or with as_text", async () => {
    const attended = toolSession(project);
    const plain = await told(await connected(protocol, attended, declining, {}), "settings_questions");
    expect(plain.ask!.text).toContain("1. ");
    expect(plain.then).not.toContain("form");
    const urlOnly = await connected(protocol, attended, declining, { elicitation: { url: {} } });
    expect(await told(urlOnly, "settings_questions")).toEqual(plain);
    const asText = await connected(protocol, attended, declining);
    expect(await told(asText, "settings_questions", { as_text: true })).toEqual(plain);
    const unattended = await connected(protocol, toolSession(project, { unattended: true }), declining);
    expect((await told(unattended, "settings_questions")).ask as unknown).toEqual([]);
    for (const { forms } of [urlOnly, asText, unattended]) expect(forms).toEqual([]);
  });

  test("open a form for a client that names no mode of elicitation", async () => {
    const client = await connected(protocol, toolSession(project), declining, { elicitation: {} });
    await told(client, "settings_questions");
    expect(client.forms).toHaveLength(1);
  });
});

describe.each(PROTOCOLS)("doctor's fixes, protocol %s", (protocol) => {
  doctor.setUpEachTest();
  const session = () => toolSession(doctor.project, { host: "claude-code", commandPlans: { "doctor --fix": () => plannedDoctor(doctor.env(), { inSession: true }) } });
  const COMMAND = { command: "doctor --fix" };

  test("are a yes or no each, and just the ones answered yes are applied", async () => {
    oldBuild();
    endedSession();
    const client = await connected(protocol, session(), ({ requestedSchema: { properties } }) => ({ action: "accept", content: Object.fromEntries(Object.entries(properties).map(([name, { description }]) => [name, description.includes("1.1.0") ? "yes" : "no"])) }));
    const { answers, fingerprint, then } = await told(client, "command_plan", COMMAND);
    expect(client.forms.map(({ requestedSchema }) => Object.keys(requestedSchema.properties))).toEqual([["q01", "q02"]]);
    expect(answers).toEqual({ fixes: [expect.stringContaining("1.1.0")] });
    expect(then).toContain("command_apply");
    expect(existsSync(buildDir("1.1.0"))).toBe(true);
    expect(await told(client, "command_apply", { ...COMMAND, answers, fingerprint })).toMatchObject({ state: "applied", changed: [{}] });
    expect([existsSync(buildDir("1.1.0")), existsSync(sessionFile())]).toEqual([false, true]);
  });

  test("apply none when all are no, and a plan that went stale asks again in a form", async () => {
    oldBuild();
    const client = await connected(protocol, session(), ({ requestedSchema: { properties } }) => ({ action: "accept", content: Object.fromEntries(Object.keys(properties).map((name) => [name, "no"])) }));
    const { answers, fingerprint } = await told(client, "command_plan", COMMAND);
    endedSession();
    const stale = (await told(client, "command_apply", { ...COMMAND, answers, fingerprint })) as unknown as { state: string; plan: Told };
    expect(stale).toMatchObject({ state: "stale", plan: { answers } });
    expect(client.forms).toHaveLength(2);
    expect(await told(client, "command_apply", { ...COMMAND, answers: stale.plan.answers, fingerprint: stale.plan.fingerprint })).toMatchObject({ state: "applied", changed: [] });
  });

  test("that no form can ask come as numbered text beside the form's answers, and alone with no form", async () => {
    const option = (value: string): QuestionOption => ({ value, label: `Label ${value}`, detail: "" });
    const question = (id: string, more: Partial<Question>): Question => ({ id, topic: id, leadIn: "", question: `Which ${id}?`, kind: "pick_one", options: [option("a"), option("b")], found: [], other: null, humanOnly: true, asked: "everywhere", ...more });
    const long = question("long", { kind: "pick_several", options: ["v", "w", "x", "y", "z"].map(option) });
    const applied: Answers[] = [];
    const plansOf = (questions: Question[]): CommandPlans => ({
      "doctor --fix": () => ({ command: "doctor --fix", purpose: "", effects: [{ change: "Delete the stale lock", where: "a.lock", undo: null }], found: [], questionnaire: { name: "made-up", questions }, flags: {}, cli: "", notes: ["One fix is left out."], state: [], run: async (answers) => (applied.push(answers), { changed: [], not_done: [] }) }),
    });
    const both = await connected(protocol, toolSession(doctor.project, { host: "claude-code", commandPlans: plansOf([long, question("short", {})]) }), filling([[/short/, "Label b"]]));
    const { answers, ask, then, fingerprint } = await told(both, "command_plan", COMMAND);
    expect(both.forms).toHaveLength(1);
    for (const said of ["Delete the stale lock: a.lock", "One fix is left out."]) expect(both.forms[0]!.message).toContain(said);
    expect(answers).toEqual({ short: "b" });
    expect(Object.values(ask!.ids)).toEqual(["long"]);
    expect(then).toContain("The form could not ask the questions in ask");
    await told(both, "command_apply", { ...COMMAND, answers: { ...answers, long: "1, 3" }, fingerprint });
    expect(applied).toEqual([{ short: "b", long: ["v", "x"] }]);
    const alone = await connected(protocol, toolSession(doctor.project, { host: "claude-code", commandPlans: plansOf([long]) }), declining);
    const text = await told(alone, "command_plan", COMMAND);
    expect(alone.forms).toEqual([]);
    expect(text.ask!.text).toContain("5. Label z");
    expect(text.then).not.toContain("form");
  });
});

describe.each(PROTOCOLS)("the question on a drafted report, protocol %s", (protocol) => {
  feedback.setUpEachTest();
  const FAILING = { ...feedback.DRAFT_INPUT, command: "task_close", error: "Error: boom" };
  const drafts = () => readdirSync(path.join(feedback.stateDir, "feedback")).filter((file) => file.endsWith(".json"));
  async function setUp(fill: Fill) {
    const env = feedback.fakeEnv({ github: feedback.fakeGithub(true) });
    await feedback.withStore(async () => {});
    return { env, client: await connected(protocol, toolSession(feedback.project, { feedback: env }), fill) };
  }

  test("shows the whole report in the form, writes one draft, and its answer sends it", async () => {
    const { env, client } = await setUp(filling([[/this report/, "Send a new report"]]));
    const { draft_id, report, answers } = await told(client, "feedback_draft", FAILING);
    expect(client.forms.map(({ message }) => message)).toEqual([expect.stringContaining(report as string)]);
    expect(drafts()).toHaveLength(1);
    expect(answers).toEqual({ send: "new" });
    expect(env.github.issues).toHaveLength(0);
    await told(client, "feedback_send", { draft_id, answer: answers });
    expect(env.github.issues).toHaveLength(1);
  });

  test("comes as text for the one draft written when the form is declined", async () => {
    const { env, client } = await setUp(declining);
    const { draft_id, ask, next } = await told(client, "feedback_draft", FAILING);
    expect(ask!.text).toContain("What should tmb do with this report?");
    expect(next).toContain("was not answered: it was declined");
    expect(drafts()).toEqual([`${draft_id as string}.json`]);
    expect(env.github.issues).toHaveLength(0);
  });
});

describe("a repeated call of protocol 2026-07-28", () => {
  feedback.setUpEachTest();
  const FAILING = { ...feedback.DRAFT_INPUT, command: "task_close", error: "Error: boom", role: "planner" };
  const drafts = () => readdirSync(path.join(feedback.stateDir, "feedback")).filter((file) => file.endsWith(".json"));
  const call = { name: "feedback_draft", arguments: FAILING };

  async function client() {
    await feedback.withStore(async () => {});
    const opened = await modernClient(toolSession(feedback.project, { feedback: feedback.fakeEnv({ github: feedback.fakeGithub(true) }) }));
    open.push(() => opened.close());
    return opened;
  }

  test("completes the first one's answer in another process of tmb, and never drafts again", async () => {
    const { result: asked } = await (await client()).send("tools/call", call);
    expect(asked).toMatchObject({ resultType: "input_required", inputRequests: { questions: { method: "elicitation/create", params: { mode: "form" } } } });
    const { result } = await (await client()).send("tools/call", { ...call, requestState: asked!.requestState, inputResponses: { questions: { action: "accept", content: { q01: "none" } } } });
    expect(JSON.parse(result!.content![0]!.text)).toMatchObject({ draft_id: drafts()[0]!.replace(".json", ""), answers: { send: "none" } });
    expect(drafts()).toHaveLength(1);
  });

  test("is refused, and runs nothing, with a state that is not one of this tool", async () => {
    const { send } = await client();
    const { result: asked } = await send("tools/call", call);
    for (const [name, requestState] of [["feedback_draft", "quokka"], ["feedback_draft", "null"], ["feedback_draft", '{"format":2}'], ["settings_questions", asked!.requestState]]) {
      const { result } = await send("tools/call", { ...call, name, requestState, inputResponses: {} });
      expect(result, requestState).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("again with as_text") }] });
    }
    expect(drafts()).toHaveLength(1);
  });
});

test("server/discover is answered with 2026-07-28, and a client that then sends initialize of 2025-06-18 is asked by elicitation/create", async () => {
  const project = mkdtempSync(path.join(tmpdir(), "tmb-codex-questions-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  opened.store.close();
  open.push(() => rmSync(project, { recursive: true, force: true }));
  const elicited: QuestionForm[] = [];
  const client = await modernClient(toolSession(project), undefined, (request) => {
    expect(request.method).toBe("elicitation/create");
    elicited.push(request.params as unknown as QuestionForm);
    return { action: "decline" };
  });
  open.push(() => client.close());
  const { result: discovered } = await client.send("server/discover");
  expect(discovered).toMatchObject({ supportedVersions: ["2026-07-28"] });
  const { result: initialized } = await client.send("initialize", { protocolVersion: "2025-06-18", capabilities: { elicitation: { form: {}, url: {} } }, clientInfo: { name: "codex", version: "0.179.0" } }, null);
  expect(initialized).toMatchObject({ protocolVersion: "2025-06-18" });
  const { result } = await client.send("tools/call", { name: "settings_questions", arguments: { role: "planner" } }, null);
  expect(elicited).toHaveLength(1);
  expect(JSON.parse(result!.content![0]!.text)).toMatchObject({ then: expect.stringContaining("it was declined") });
});

test("a session's own `tmb mcp` asks Codex in a form, and another host's in none", async () => {
  const project = processes.setUpProject("true");
  for (const [host, forms] of [["codex", 1], ["antigravity", 0]] as const) {
    const client = new Client({ name: "form-client", version: "1" }, { capabilities: { elicitation: { form: {}, url: {} } } });
    let shown = 0;
    client.setRequestHandler(ElicitRequestSchema, () => (shown++, { action: "cancel" as const }));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--host", host, "--project", project], env: processes.env, stderr: "pipe" }));
    open.push(() => client.close());
    const { content } = (await client.callTool({ name: "settings_questions", arguments: { role: "planner" } })) as { content: { text: string }[] };
    expect(shown, host).toBe(forms);
    expect(content[0]!.text.includes("it was cancelled"), host).toBe(forms === 1);
  }
});
