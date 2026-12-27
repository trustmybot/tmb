// Every tool that asks the user something, on Codex: the form a client of each protocol gets, what the
// tool answers, and the answers stored or applied (trustmybot/tmb#1134). No codex runs; gh is a stub.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { adapter } from "../../../src/adapters/codex/index.ts";
import { plannedDoctor } from "../../../src/cli/commands/doctor/index.ts";
import { type Answers, type CommandPlan, type CommandPlans, DEFAULT_LABEL_LIST, type FeedbackEnv, type LocalModelsFinder, type PlannedRun, type Question, type QuestionForm, type QuestionOption, readSettings, type TextLayout, unsetSetting, writeSetting } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { LOGINS, severalLogins, type Shown } from "../../lib/setup-questions.ts";
import * as feedback from "../../lib/feedback.ts";
import { type Fill, formClient, modernClient, type Protocol, PROTOCOLS, type TestClient } from "../../lib/form-client.ts";
import { openCopiedProjectStore, withRecordAt } from "../../lib/record.ts";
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

function toolSession(project: string, more: { unattended?: boolean; feedback?: FeedbackEnv; commandPlans?: CommandPlans; host?: string; localModels?: LocalModelsFinder } = {}): ToolSession {
  const none = undefined;
  const session = new ToolSession(project, more.host ?? "codex", more.unattended ?? false, more.feedback, none, none, none, none, none, adapter.recommendModels, none, null, none, none, none, none, none, none, none, none, none, none, none, none, more.localModels, none, none, more.commandPlans, none, adapter.askInForms, false, none, () => "tmb");
  open.push(() => session.close());
  return session;
}

async function connected(protocol: Protocol, session: ToolSession, fill: Fill, capabilities?: Record<string, unknown>): Promise<TestClient> {
  const client = await formClient(protocol, session, fill, capabilities);
  open.push(() => client.close());
  return client;
}

const ASK = { ask: ["account"] };

type Told = { ask?: TextLayout; answers?: Record<string, unknown>; then: string; next: string; [field: string]: unknown };
/** The text of the one group a call lays out. */
const shownText = (ask: unknown): TextLayout => (ask as Shown<TextLayout>)[0]!.show;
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
    severalLogins(store, project);
    open.push(() => rmSync(project, { recursive: true, force: true }), () => store.close());
  });

  test("are the account alone, picked in a form or typed in a second, and the answers are stored as they are", async () => {
    for (const [words, forms, account] of [[LOGINS[1], 1, LOGINS[1]], ["Something else", 2, "ann"]] as const) {
      unsetSetting(store, { kind: "human" }, "account");
      const client = await connected(protocol, toolSession(project), (form) => filling([[/./, Object.values(form.requestedSchema.properties)[0]!.oneOf === undefined ? "ann" : words]])(form));
      const { answers, ask, then } = await told(client, "settings_questions", ASK);
      expect(client.forms).toHaveLength(forms);
      expect(Object.values(client.forms[0]!.requestedSchema.properties).map(({ description }) => description)).toEqual([expect.stringContaining("Which GitHub login is yours?")]);
      expect(ask).toBeUndefined();
      expect(answers).toEqual({ account });
      expect(then).toContain("Pass it to settings_answer as it is");
      expect(readSettings(store).account).toBeNull();
      await told(client, "settings_answer", { answers });
      expect(readSettings(store).account).toEqual([account]);
    }
  });

  test("on another tool's push hook are a yes or no that names the hook, and only a yes adds tmb's line", async () => {
    const hook = path.join(project, "web", ".git", "hooks", "pre-push");
    const others = "#!/bin/sh\necho lint\n";
    writeFileSync(hook, others, { mode: 0o755 });
    for (const [words, on] of [["No, leave the hook", false], ["Yes, add the line", true]] as const) {
      const client = await connected(protocol, toolSession(project), filling([[/this hook/, words]]));
      const { answers } = await told(client, "settings_questions", { ask: ["push_gate:web"] });
      const fields = Object.values(client.forms[0]!.requestedSchema.properties);
      expect(fields).toHaveLength(1);
      expect(fields[0]!.description).toContain("pre-push is another tool's");
      expect(fields[0]!.oneOf!.map(({ const: value }) => value)).toEqual(["yes", "no"]);
      expect(answers).toEqual({ "push_gate:web": on ? "yes" : "no" });
      expect(readFileSync(hook, "utf8")).toBe(others);
      const { push_gate } = await told(client, "settings_answer", { answers });
      if (on) expect(push_gate).toMatchObject([{ dir: path.join(project, "web"), on }]);
      else expect(push_gate).toBeUndefined();
      expect(readFileSync(hook, "utf8") === others).toBe(!on);
    }
  });

  test("on the checks as numbered text read a label joined with a typed command apart", async () => {
    const client = await connected(protocol, toolSession(project), declining);
    await told(client, "settings_answer", { answers: { "checks:web": ["npm test"] } });
    await told(client, "settings_answer", { answers: { "checks:web": "npm test, make verify" } });
    expect(readSettings(store).repos?.web?.checks).toEqual(["npm test", "make verify"]);
  });

  test("open no form until the planner picks a question", async () => {
    const client = await connected(protocol, toolSession(project), declining);
    const { ask, may_ask } = await told(client, "settings_questions");
    expect(ask).toBeUndefined();
    expect(may_ask).toMatchObject([{ group: "remote" }, { group: "workspace" }]);
    expect(client.forms).toEqual([]);
  });

  test("of two groups come in a form each: the first call asks the remote's and says to call again for the workspace's", async () => {
    const client = await connected(protocol, toolSession(project), filling([[/login is yours/, LOGINS[0]], [/Something else/, "No"]]));
    const { answers, then } = await told(client, "settings_questions", { ask: ["checks:web", "account"] });
    expect(client.forms).toHaveLength(1);
    expect(answers).toEqual({ account: LOGINS[0] });
    expect(then).toContain('call settings_questions again with ask ["checks:web"]');
    const second = await told(client, "settings_questions", { ask: ["checks:web"] });
    expect(client.forms).toHaveLength(2);
    expect(Object.keys(second.answers!)).toEqual(["checks:web"]);
    expect(second.then).not.toContain("again with ask");
  });

  test("with a refused answer, leave the others stored, and a form then asks the refused question alone", async () => {
    let typed = "not a login!";
    const typing = (form: QuestionForm) => Object.values(form.requestedSchema.properties)[0]!.oneOf === undefined;
    const client = await connected(protocol, toolSession(project), (form) => filling([[/login is yours/, typing(form) ? typed : "Something else"], [/GitHub repo/, "Ignore"]])(form));
    const { answers } = await told(client, "settings_questions", { ask: ["account", "issue_sync"] });
    const result = await told(client, "settings_answer", { answers });
    expect(result).toMatchObject({ stored: ["Issue sync"], refused: [{ id: "account", why: expect.stringContaining("Its answers are: ") }] });
    expect(result.next).toContain('call settings_questions with ask ["account"].');
    expect(readSettings(store)).toMatchObject({ account: null, sync: { preset: "ignore" } });
    typed = "ann";
    const again = await told(client, "settings_questions", ASK);
    expect(again.answers).toEqual({ account: "ann" });
    expect(Object.keys(client.forms.at(-2)!.requestedSchema.properties)).toHaveLength(1);
  });

  test("on the models, asked by id, are one field a role, and a local model picked leads to a field a role whose pick is stored with its server", async () => {
    const server = "http://127.0.0.1:11434";
    const found = [{ name: "Ollama", url: server, models: ["m-0", "m-1", "m-2", "m-3", "m-4"].map((model) => ({ model, toolsKnown: true })), excluded: [] }];
    const client = await connected(protocol, toolSession(project, { localModels: async () => found }), filling([[/Model and effort/, "A local model"], [/Which local model/, "m-2 at"]]));
    const picked = await told(client, "settings_questions", { ask: ["role_model:worker", "role_model:reviewer"] });
    const { next } = await told(client, "settings_answer", { answers: picked.answers });
    expect(next).toContain('ask ["local_model:worker","local_model:reviewer"]');
    const local = await told(client, "settings_questions", { ask: ["local_model:worker", "local_model:reviewer"] });
    for (const form of client.forms) {
      const fields = Object.values(form.requestedSchema.properties);
      expect(fields).toHaveLength(2);
      // The last pick of a field is to type the answer.
      for (const { oneOf } of fields) expect(oneOf!.length).toBeLessThanOrEqual(5);
    }
    await told(client, "settings_answer", { answers: local.answers });
    expect(readSettings(store).role_models?.codex).toEqual({ worker: { model: "m-2", server }, reviewer: { model: "m-2", server } });
  });

  test("come whole as numbered text when the form is declined, cancelled, fails or cannot be read, and store nothing", async () => {
    const session = toolSession(project);
    const before = readSettings(store);
    const { ask } = await told(await connected(protocol, session, declining), "settings_questions", { ...ASK, as_text: true });
    const typing = filling([[/login is yours/, "Something else"]]);
    const secondCancelled: Fill = (form) => (Object.values(form.requestedSchema.properties)[0]!.oneOf === undefined ? { action: "cancel" } : typing(form));
    for (const [fill, why, forms] of [[declining, "declined", 1], [cancelling, "cancelled", 1], [broken, "could not be shown", 1], [garbled, "could not be shown or read", 1], [secondCancelled, "cancelled", 2]] as const) {
      const client = await connected(protocol, session, fill);
      const answer = await told(client, "settings_questions", ASK);
      expect(client.forms).toHaveLength(forms);
      expect(answer.ask).toEqual(shownText(ask));
      expect(answer.answers).toBeUndefined();
      expect(answer.then).toMatch(new RegExp(`was not answered: it .*${why}`));
      expect(readSettings(store)).toEqual(before);
    }
    const client = await connected(protocol, session, declining);
    await told(client, "settings_questions", ASK);
    await told(client, "settings_answer", { answers: { account: "2" } });
    expect(readSettings(store).account).toEqual([LOGINS[1]]);
  });

  test("open no form for a client without forms, in an unattended run or with as_text", async () => {
    const attended = toolSession(project);
    const plain = await told(await connected(protocol, attended, declining, {}), "settings_questions", ASK);
    expect(shownText(plain.ask).text).toContain("1. ");
    expect(plain.then).not.toContain("form");
    const urlOnly = await connected(protocol, attended, declining, { elicitation: { url: {} } });
    expect(await told(urlOnly, "settings_questions", ASK)).toEqual(plain);
    const asText = await connected(protocol, attended, declining);
    expect(await told(asText, "settings_questions", { ...ASK, as_text: true })).toEqual(plain);
    const unattended = await connected(protocol, toolSession(project, { unattended: true }), declining);
    expect((await told(unattended, "settings_questions", ASK)).ask).toBeUndefined();
    for (const { forms } of [urlOnly, asText, unattended]) expect(forms).toEqual([]);
  });

  test("open a form for a client that names no mode of elicitation", async () => {
    const client = await connected(protocol, toolSession(project), declining, { elicitation: {} });
    await told(client, "settings_questions", ASK);
    expect(client.forms).toHaveLength(1);
  });
});

describe.each(PROTOCOLS)("the planner's own questions, protocol %s", (protocol) => {
  let project: string;
  const option = (label: string, recommended?: true) => ({ label, detail: `Keeps ${label}`, ...(recommended ? { recommended } : {}) });
  const STORE = { topic: "Store", question: "Where are orders kept?", options: [option("Postgres", true), option("SQLite")] };
  const REGION = { topic: "Region", question: "Which region is first?", options: [option("Europe"), option("Asia")], typed: true };
  const NAME = { topic: "Name", question: "What is the shop called?" };
  const LIMIT = { topic: "Limit", question: "How many items fit in an order?", options: [option("Ten"), option("Fifty")] };
  const FOUR = [STORE, REGION, NAME, LIMIT];
  const TOOL = "question_ask_user";
  // Put together at run time, so no key's shape stands in the source.
  const KEY = ["sk", "proj", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6"].join("-");

  beforeEach(() => {
    project = mkdtempSync(path.join(tmpdir(), "tmb-codex-questions-"));
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    opened.store.close();
    open.push(() => rmSync(project, { recursive: true, force: true }));
  });

  test("are asked in one form, a typed pick in a second, and answered by topic", async () => {
    const picks = filling([[/orders kept/, "SQLite"], [/region/, "Something else"], [/shop called/, "Corner"], [/items fit/, "Fifty"]]);
    const client = await connected(protocol, toolSession(project), (form) => (Object.keys(form.requestedSchema.properties).length === 1 ? filling([[/region/, "Africa"]])(form) : picks(form)));
    const { answers, ask, then } = await told(client, TOOL, { questions: FOUR });
    expect(client.forms).toHaveLength(2);
    const fields = Object.values(client.forms[0]!.requestedSchema.properties);
    expect(fields.map(({ title }) => title)).toEqual(["Store", "Region", "Name", "Limit"]);
    expect(fields[0]!.oneOf!.map(({ title }) => title)).toEqual(["Postgres (Recommended): Keeps Postgres", "SQLite: Keeps SQLite"]);
    expect(answers).toEqual({ Store: "SQLite", Region: "Africa", Name: "Corner", Limit: "Fifty" });
    expect(ask).toBeUndefined();
    expect(then).toContain("Nothing is recorded");
  });

  test("come as numbered text to ask at once, with no word of a card shown, where no form was answered", async () => {
    const session = toolSession(project);
    const plain = await told(await connected(protocol, session, declining, {}), TOOL, { questions: FOUR });
    expect(plain.ask!.text).toContain("  1. Postgres (recommended): Keeps Postgres\n  2. SQLite: Keeps SQLite");
    expect(plain.ask!.text).toContain("What is the shop called?\nType your answer.");
    expect(plain.then).toStartWith("Ask in your message now");
    expect(plain.then).toContain("never say that a card or a form was shown");
    expect(plain.answers).toBeUndefined();
    const asText = await connected(protocol, session, declining);
    expect(await told(asText, TOOL, { questions: FOUR, as_text: true })).toEqual(plain);
    expect(asText.forms).toEqual([]);
    for (const [fill, why] of [[declining, "declined"], [cancelling, "cancelled"], [broken, "could not be shown"]] as const) {
      const answer = await told(await connected(protocol, session, fill), TOOL, { questions: FOUR });
      expect(answer.ask).toEqual(plain.ask!);
      expect(answer.answers).toBeUndefined();
      expect(answer.then).toContain(why);
      expect(answer.then).toEndWith(plain.then);
    }
  });

  test("are refused, and open no form, when there are five or none, or one is not a question to answer", async () => {
    const client = await connected(protocol, toolSession(project), declining);
    for (const [questions, why] of [
      [[...FOUR, { ...NAME, topic: "Fifth" }], "at most 4"],
      [[], "at least 1"],
      [[{ ...STORE, options: [option("Postgres")] }], "has one option"],
      [[{ ...STORE, options: [option("Postgres", true), option("SQLite", true)] }], "more than one option"],
      [[{ ...STORE, options: [option("Postgres"), option("postgres ")] }], "two options"],
      [[{ ...STORE, options: [{ label: "Postgres" }, option("SQLite")] }], "questions must be a list"],
      [[STORE, { ...NAME, topic: "store" }], "two questions have the topic"],
      [[STORE, { ...NAME, topic: "\u0000\u0007" }], "the topic of question 2 is blank"],
      [[{ ...STORE, options: [option("Postgres"), { ...option("SQLite"), label: "\u001b \u0001" }] }], "the label of option 2 of question 1 is blank"],
    ] as const) {
      const { isError, text } = await client.call(TOOL, { questions, role: "planner" });
      expect(isError, why).toBe(true);
      expect(text).toContain(why);
    }
    expect(client.forms).toEqual([]);
  });

  const wide = (columns: number) => "长".repeat(columns / 2);
  const sized = ({ topic = 24, question = 240, label = 30, detail = 100, options = 4 }: Partial<Record<"topic" | "question" | "label" | "detail" | "options", number>>) => ({
    topic: "t".repeat(topic),
    question: wide(question),
    options: Array.from({ length: options }, (_, at) => ({ label: `${at}`.padEnd(label, "l"), detail: "d".repeat(detail) })),
  });

  test("are asked with every text and the options at their limits, and refused, asking nothing, with one over", async () => {
    const atLimit = await connected(protocol, toolSession(project), (form) => ({ action: "accept", content: Object.fromEntries(Object.entries(form.requestedSchema.properties).map(([name, { oneOf }]) => [name, oneOf![0]!.const])) }));
    expect((await told(atLimit, TOOL, { questions: [sized({})] })).answers).toEqual({ ["t".repeat(24)]: "0".padEnd(30, "l") });
    const client = await connected(protocol, toolSession(project), declining);
    for (const [over, which, limit] of [
      [{ topic: 25 }, "the topic of question 2 takes 25 columns", 24],
      [{ question: 242 }, "the text of question 2 takes 242 columns", 240],
      [{ label: 31 }, "the label of option 1 of question 2 takes 31 columns", 30],
      [{ detail: 101 }, "the detail of option 1 of question 2 takes 101 columns", 100],
      [{ options: 5 }, "question 2 has 5 options", 4],
    ] as const) {
      for (const as_text of [false, true]) {
        const { isError, text } = await client.call(TOOL, { questions: [STORE, sized(over)], as_text, role: "planner" });
        expect(isError, which).toBe(true);
        expect(text).toContain(`${which}, over the limit of ${limit}`);
        expect(text).toContain("put the background in your message before the call. Nothing was asked.");
      }
    }
    expect(client.forms).toEqual([]);
  });

  test("are refused to a worker, a reviewer and an unattended run", async () => {
    const client = await connected(protocol, toolSession(project), declining);
    for (const role of ["worker", "reviewer"]) {
      const { isError, text } = await client.call(TOOL, { questions: FOUR, role });
      expect(isError).toBe(true);
      expect(text).toContain(`the ${role} may not`);
    }
    const unattended = await connected(protocol, toolSession(project, { unattended: true }), declining);
    const { isError, text } = await unattended.call(TOOL, { questions: FOUR, role: "planner" });
    expect(isError).toBe(true);
    expect(text).toContain("Take the default");
    expect([...client.forms, ...unattended.forms]).toEqual([]);
  });

  test("refuse an answer with the shape of a key, typed in either form, and do not repeat it", async () => {
    const first = filling([[/shop called/, KEY]]);
    const second: Fill = (form) => (Object.keys(form.requestedSchema.properties).length === 1 ? filling([[/region/, KEY]])(form) : filling([[/region/, "Something else"]])(form));
    for (const [questions, fill, topic] of [[[STORE, NAME], first, "Name"], [[STORE, REGION], second, "Region"]] as const) {
      const { isError, text } = await (await connected(protocol, toolSession(project), fill)).call(TOOL, { questions, role: "planner" });
      expect(isError).toBe(true);
      expect(text).toContain(`the answer to "${topic}" has the shape of a key`);
      expect(text).not.toContain(KEY);
    }
  });
});

test("the tool for the planner's own questions is listed only on a host asked in forms", () => {
  const project = mkdtempSync(path.join(tmpdir(), "tmb-codex-questions-"));
  open.push(() => rmSync(project, { recursive: true, force: true }));
  const names = (session: ToolSession) => session.tools().map(({ name }) => name);
  const without = new ToolSession(project, "claude-code");
  open.push(() => without.close());
  expect(names(toolSession(project)).filter((name) => !names(without).includes(name))).toEqual(["question_ask_user"]);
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

const effect = (change: string): CommandPlan["effects"][number] => ({ change, where: `${change}.lock`, undo: null });
const pick = (value: string): QuestionOption => ({ value, label: `Label ${value}`, detail: "" });
const KEEP: Question = { id: "keep", topic: "Keep", leadIn: "", question: "Which one is kept?", kind: "pick_one", options: [pick("a"), pick("b")], found: [], other: null, humanOnly: true, asked: "everywhere" };

/** The plan of a made-up command that asks one question, and how many times it was read. */
function madeUpPlans(effects: CommandPlan["effects"], notes: string[]): { plans: CommandPlans; reads: () => number } {
  let reads = 0;
  const plan: PlannedRun = { command: "doctor --fix", purpose: "", effects, found: [], questionnaire: { name: "made-up", questions: [KEEP] }, flags: {}, cli: "", notes, state: [], run: async () => ({ changed: [], not_done: [] }) };
  return { plans: { "doctor --fix": () => (reads++, plan) }, reads: () => reads };
}

describe.each(PROTOCOLS)("a plan whose effects and notes come before its question, protocol %s", (protocol) => {
  doctor.setUpEachTest();
  const NOTES = ["One fix is left out."];
  const planned = async (effects: CommandPlan["effects"], capabilities?: Record<string, unknown>) => {
    const client = await connected(protocol, toolSession(doctor.project, { commandPlans: madeUpPlans(effects, NOTES).plans }), filling([[/kept/, "Label b"]]), capabilities);
    return { client, answer: await told(client, "command_plan", { command: "doctor --fix" }) };
  };

  test("is asked in a form that holds them all when they fit in it", async () => {
    const { client, answer } = await planned([effect("Delete one"), effect("Delete two")]);
    expect(client.forms.map(({ message }) => message)).toEqual(["Applying this plan also does:\n- Delete one: Delete one.lock\n- Delete two: Delete two.lock\nOne fix is left out.\n\ntmb has one question for you."]);
    expect(answer.answers).toEqual({ keep: "b" });
  });

  test("is asked as on a client without forms, with them all in the answer, when they do not", async () => {
    const effects = Array.from({ length: 30 }, (_, at) => effect(`Delete ${at + 1}`));
    const { client, answer } = await planned(effects);
    expect(client.forms).toEqual([]);
    expect(answer).toMatchObject({ effects, notes: NOTES });
    expect(answer.ask!.text).toContain("2. Label b");
    expect(answer.answers).toBeUndefined();
    expect(answer.then).not.toContain("form");
    expect(answer).toEqual((await planned(effects, {})).answer);
  });
});

describe.each(PROTOCOLS)("the question on a drafted report, protocol %s", (protocol) => {
  feedback.setUpEachTest();
  const drafts = () => readdirSync(path.join(feedback.stateDir, "feedback")).filter((file) => file.endsWith(".json"));

  test.each([["short", 1], ["long", 60]])("comes as text with the whole %s report and opens no form, writes one draft, and its answer sends it", async (_, lines) => {
    const env = feedback.fakeEnv({ github: feedback.fakeGithub(true) });
    await feedback.withStore(async () => {});
    const client = await connected(protocol, toolSession(feedback.project, { feedback: env }), filling([[/this report/, "Send a new report"]]));
    const error = Array.from({ length: lines }, (_line, at) => `Error: boom ${at + 1}`).join("\n");
    const { draft_id, report, ask, answers, next } = await told(client, "feedback_draft", { ...feedback.DRAFT_INPUT, command: "task_close", error });
    expect(client.forms).toEqual([]);
    expect(report).toContain(error);
    expect(ask!.text).toContain("What should tmb do with this report?");
    expect(answers).toBeUndefined();
    expect(next).toStartWith("Show the user the whole report first, word for word");
    expect(next).not.toContain("form");
    expect(drafts()).toEqual([`${draft_id as string}.json`]);
    expect(env.github.issues).toHaveLength(0);
    await told(client, "feedback_send", { draft_id, answer: "1" });
    expect(env.github.issues).toHaveLength(1);
  });
});

describe("a repeated call of protocol 2026-07-28", () => {
  doctor.setUpEachTest();
  const call = { name: "command_plan", arguments: { command: "doctor --fix", role: "planner" } };

  async function planClient() {
    const { plans, reads } = madeUpPlans([effect("Delete one")], []);
    const opened = await modernClient(toolSession(doctor.project, { commandPlans: plans }));
    open.push(() => opened.close());
    return { send: opened.send, reads };
  }

  test("completes the first one's answer in another process of tmb, and never runs the tool again", async () => {
    const { result: asked } = await (await planClient()).send("tools/call", call);
    expect(asked).toMatchObject({ resultType: "input_required", inputRequests: { questions: { method: "elicitation/create", params: { mode: "form" } } } });
    const other = await planClient();
    const { result } = await other.send("tools/call", { ...call, requestState: asked!.requestState, inputResponses: { questions: { action: "accept", content: { q01: "b" } } } });
    expect(JSON.parse(result!.content![0]!.text)).toMatchObject({ effects: [effect("Delete one")], answers: { keep: "b" } });
    expect(other.reads()).toBe(0);
  });

  test("is refused, and runs nothing, with a state that is not one of this tool", async () => {
    const { send, reads } = await planClient();
    const { result: asked } = await send("tools/call", call);
    const noForm = JSON.stringify({ ...JSON.parse(asked!.requestState!), asking: { questionnaire: {}, form: null } });
    for (const [name, requestState] of [["command_plan", "quokka"], ["command_plan", "null"], ["command_plan", '{"format":2}'], ["command_plan", noForm], ["settings_questions", asked!.requestState]]) {
      const { result } = await send("tools/call", { ...call, name, requestState, inputResponses: {} });
      expect(result, requestState).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("again with as_text") }] });
    }
    expect(reads()).toBe(1);
  });
});

test("server/discover is answered with 2026-07-28, and a client that then sends initialize of 2025-06-18 is asked by elicitation/create", async () => {
  const project = mkdtempSync(path.join(tmpdir(), "tmb-codex-questions-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  severalLogins(opened.store, project);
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
  const { result } = await client.send("tools/call", { name: "settings_questions", arguments: { ...ASK, role: "planner" } }, null);
  expect(elicited).toHaveLength(1);
  expect(JSON.parse(result!.content![0]!.text)).toMatchObject({ then: expect.stringContaining("it was declined") });
});

test("a session's own `tmb mcp` asks Codex in a form, and another host's in none", async () => {
  const project = processes.setUpProject("true");
  withRecordAt(project, (store) => {
    severalLogins(store, project);
    // Nothing is read from the remote: no poll, and no repo without a list.
    writeSetting(store, { kind: "human" }, "sync", { enabled: false });
    writeSetting(store, { kind: "human" }, "labels", DEFAULT_LABEL_LIST);
  });
  for (const [host, forms] of [["codex", 1], ["antigravity", 0]] as const) {
    const client = new Client({ name: "form-client", version: "1" }, { capabilities: { elicitation: { form: {}, url: {} } } });
    let shown = 0;
    client.setRequestHandler(ElicitRequestSchema, () => (shown++, { action: "cancel" as const }));
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--host", host, "--project", project], env: processes.env, stderr: "pipe" }));
    open.push(() => client.close());
    const { content } = (await client.callTool({ name: "settings_questions", arguments: { ...ASK, role: "planner" } })) as { content: { text: string }[] };
    expect(shown, host).toBe(forms);
    expect(content[0]!.text.includes("it was cancelled"), host).toBe(forms === 1);
  }
});
