// Local models at setup on Claude Code and Codex, through the tool server's session: what the user picks
// on the real cards is what is stored, although the answer reaches a session that never searched.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AskUserQuestionLayout, CardQuestion } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { adapterById } from "../../../src/adapters/index.ts";
import { findLocalModels, type LocalModelsFinder, MAX_EXCLUDED_NAMED, MAX_LOCAL_MODEL_OPTIONS, type ModelAdvice, type Question, type QuestionUi, readSettings, type Store, type TextLayout, writeSetting } from "../../../src/engine/index.ts";
import { TOOL_ANSWER_CAP } from "../../../src/engine/tools/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { questionsAsGiven } from "../../lib/questions-as-given.ts";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const LONG_MODEL = "hf.co/bartowski/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M";
const MODELS = ["qwen3:8b", "llama3.1:latest", LONG_MODEL];

let project: string;
let store: Store;
let stub: Server;
let models: string[];
let withoutTools: ReadonlySet<string>;
let port: number;
let listsAsked: number;
const sessions: ToolSession[] = [];

beforeEach(async () => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-local-setup-"));
  execFileSync("git", ["init", "-q", "-b", "main", project]);
  store = openRecord({}, project).store;
  listsAsked = 0;
  models = MODELS;
  withoutTools = new Set();
  stub = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const lists = request.url === "/v1/models";
      if (lists) listsAsked++;
      const shown = lists ? "" : (JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model: string }).model;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(lists ? { data: models.map((id) => ({ id })) } : { capabilities: withoutTools.has(shown) ? ["completion"] : ["completion", "tools"] }));
    });
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  port = (stub.address() as { port: number }).port;
});

afterEach(async () => {
  for (const session of sessions.splice(0)) session.close();
  store.close();
  await new Promise<void>((resolve) => stub.close(() => resolve()));
  rmSync(project, { recursive: true, force: true });
});

const searching: LocalModelsFinder = (roleModels) => findLocalModels({ roleModels, candidates: [{ name: "Ollama", url: `http://127.0.0.1:${port}` }] });
const neverSearching: LocalModelsFinder = () => {
  throw new Error("settings_answer searches no server");
};

/** A tool session as `tmb mcp` builds it for the host, with its own question UI and model advice. */
function toolSession(host: string, localModels: LocalModelsFinder, advice: ModelAdvice | undefined = adapterById(host).recommendModels, questionUi: QuestionUi | undefined = adapterById(host).askHuman): ToolSession {
  const none = undefined;
  const session = new ToolSession(project, host, false, none, none, none, none, none, questionUi, advice, none, null, none, none, none, none, none, none, none, none, none, none, none, none, localModels);
  sessions.push(session);
  return session;
}

async function called<T>(session: ToolSession, tool: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await session.call(tool, args);
  const text = (result.content[0] as { text: string }).text;
  if (result.isError) throw new Error(text);
  return JSON.parse(text) as T;
}

/** The worker's card questions, as a new Claude Code session asks them. */
async function workerCards(): Promise<CardQuestion[]> {
  const { ask } = await called<{ ask: AskUserQuestionLayout }>(toolSession("claude-code", searching), "settings_questions");
  return ask.cards.flatMap((card) => card.questions).filter((question) => question.question.includes("for the worker?"));
}

/** Answers in a session that never searched, as after an update's hand-over or a resume. */
const answered = (host: string, answers: Record<string, unknown>) => called<{ stored: string[]; unchanged: string[]; next?: string }>(toolSession(host, neverSearching), "settings_answer", { answers });

const labelOf = (cards: CardQuestion[], model: string) => cards.flatMap((card) => card.options.map((option) => ({ card, label: option.label }))).find(({ label }) => label.startsWith(model.slice(0, 20)))!;

describe("a local model picked on Claude Code's cards", () => {
  for (const model of MODELS) {
    test(`${model}: its label, under the card's text or the question's id, and its value store it with its server in a session that never searched`, async () => {
      const server = `http://127.0.0.1:${port}`;
      const cards = await workerCards();
      expect(cards.length).toBeGreaterThan(1);
      const { card, label } = labelOf(cards, model);
      for (const answers of [{ [card.question]: label }, { "role_model:worker": label }, { "role_model:worker": `${model} at ${server}` }]) {
        await called(toolSession("claude-code", neverSearching), "settings_set", { role_models: { "claude-code": {} } });
        expect(await answered("claude-code", answers)).toEqual({ stored: ["Worker model"], unchanged: [] });
        expect(readSettings(store).role_models?.["claude-code"]).toEqual({ worker: { model, server } });
      }
    });

    test(`${model}: the label with the stored mark keeps the stored pair, and still stores it once another is stored`, async () => {
      const server = `http://127.0.0.1:${port}`;
      await answered("claude-code", { "role_model:worker": `${model} at ${server}` });
      const { card, label } = labelOf(await workerCards(), model);
      expect(label).toEndWith(" (stored now)");
      expect(await answered("claude-code", { [card.question]: label })).toEqual({ stored: [], unchanged: ["Worker model"] });
      await answered("claude-code", { "role_model:worker": "session" });
      expect((await answered("claude-code", { [card.question]: label })).stored).toEqual(["Worker model"]);
      expect(readSettings(store).role_models?.["claude-code"]?.worker).toEqual({ model, server });
    });
  }

  test("two models whose names differ only in case are each stored as picked, by label and by value, whichever is stored", async () => {
    models = ["Qwen3:8b", "qwen3:8b"];
    const server = `http://127.0.0.1:${port}`;
    for (const by of ["label", "value"]) {
      for (const model of [...models, ...models]) {
        const cards = await workerCards();
        const { card, label } = labelOf(cards, model);
        await answered("claude-code", by === "label" ? { [card.question]: label } : { "role_model:worker": `${model} at ${server}` });
        expect(readSettings(store).role_models?.["claude-code"]?.worker).toEqual({ model, server });
      }
    }
  });

  test("answers to every part of the split question are read as one", async () => {
    const cards = await workerCards();
    const { card, label } = labelOf(cards, "qwen3:8b");
    const answers = Object.fromEntries(cards.map((each) => [each.question, each === card ? label : "None of these"]));
    expect((await answered("claude-code", answers)).stored).toEqual(["Worker model"]);
    expect(readSettings(store).role_models?.["claude-code"]?.worker).toEqual({ model: "qwen3:8b", server: `http://127.0.0.1:${port}` });
  });

  test("a name with no server that the host did not offer is stored with a word on how to name a local model's server", async () => {
    const { stored, next } = await answered("claude-code", { "role_model:worker": "qwen3:8b" });
    expect(stored).toEqual(["Worker model"]);
    expect(next).toContain("qwen3:8b");
    expect(next).toContain("no server");
    expect(next).toContain("<model> at <server>");
    expect((await answered("claude-code", { "role_model:reviewer": "Opus, high effort" })).next).toBeUndefined();
  });
});

test("a server role_models names as localhost and found at 127.0.0.1 is asked once and offered once, its stored pair marked", async () => {
  const server = `http://localhost:${port}`;
  await answered("claude-code", { "role_model:worker": `qwen3:8b at ${server}` });
  const labels = (await workerCards()).flatMap((card) => card.options.map((option) => option.label));
  expect(listsAsked).toBe(1);
  expect(labels.filter((label) => label.includes(" at http"))).toEqual([`qwen3:8b at ${server} (stored now)`, `llama3.1:latest at ${server}`, `${LONG_MODEL} at ${server}`]);
});

/** A host whose adapter recommends no pair. */
const NO_PAIRS: ModelAdvice = { choices: () => [] };

test("on a host that recommends no pair, picking its default after a local model removes the pair, and with none stored changes nothing", async () => {
  const answered = (host: string, answers: Record<string, unknown>) => called<{ stored: string[]; unchanged: string[] }>(toolSession(host, neverSearching, NO_PAIRS), "settings_answer", { answers });
  const workerQuestion = async () => (await called<{ ask: Question[] }>(toolSession("codex", searching, NO_PAIRS, questionsAsGiven), "settings_questions")).ask.find((question) => question.id === "role_model:worker")!;
  const fresh = await workerQuestion();
  const byDefault = fresh.options[0]!;
  expect(byDefault).toMatchObject({ label: "Use Codex's default", stored: true, recommended: true });
  expect(await answered("codex", { "role_model:worker": byDefault.label })).toEqual({ stored: [], unchanged: ["Worker model"] });
  expect(readSettings(store).role_models).toBeNull();

  expect((await answered("codex", { "role_model:worker": fresh.options[1]!.label })).stored).toEqual(["Worker model"]);
  expect(readSettings(store).role_models?.codex?.worker).toEqual({ model: "qwen3:8b", server: `http://127.0.0.1:${port}` });
  const again = await workerQuestion();
  expect(again.options.filter((option) => option.stored).map((option) => option.label)).toEqual([fresh.options[1]!.label]);

  expect(await answered("codex", { "role_model:worker": byDefault.label })).toEqual({ stored: ["Worker model"], unchanged: [] });
  expect(readSettings(store).role_models?.codex?.worker).toBeUndefined();
  expect(await answered("codex", { "role_model:worker": byDefault.value })).toEqual({ stored: [], unchanged: ["Worker model"] });
});

describe("with more local models than the question offers and 100 without tools, long names all", () => {
  const LEFT_OUT = 100;
  const longName = (kind: string, at: number) => `hf.co/bartowski/${kind}-Coder-30B-A3B-Instruct-GGUF-${at}:Q4_K_M`;

  beforeEach(() => {
    const usable = Array.from({ length: 2 * MAX_LOCAL_MODEL_OPTIONS }, (_, at) => longName("Qwen3", at));
    const useless = Array.from({ length: LEFT_OUT }, (_, at) => longName("Gemma3", at));
    models = [...useless, ...usable];
    withoutTools = new Set(useless);
    writeSetting(store, { kind: "human" }, "host_roles", { "claude-code": "planner", codex: "planner" });
  });

  /** The whole text of settings_questions on `host`, with a typed pair stored for each role, so that every option there can be is offered. */
  async function asked(host: string): Promise<string> {
    const server = `http://127.0.0.1:${port}`;
    await answered(host, { "role_model:worker": `${longName("Mine", 0)}, medium effort at ${server}`, "role_model:reviewer": `${longName("Mine", 1)}, medium effort at ${server}` });
    const result = await toolSession(host, async (roleModels) => findLocalModels({ roleModels, candidates: [{ name: "Ollama", url: server }], timeoutMs: 20_000 })).call("settings_questions", {});
    return (result.content[0] as { text: string }).text;
  }

  test("Claude Code gets every card whole, and each option of both roles", async () => {
    const text = await asked("claude-code");
    expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(text) as { ask: AskUserQuestionLayout; answer_cut?: string };
    expect(answer.answer_cut).toBeUndefined();
    const cards = answer.ask.cards.flatMap((card) => card.questions);
    expect([...new Set(Object.values(answer.ask.ids))]).toEqual(expect.arrayContaining(["role_model:worker", "role_model:reviewer", "issue_sync", "host_billing:claude-code", "host_billing:codex"]));
    expect(cards.length + answer.ask.in_a_message.length).toBe(Object.keys(answer.ask.ids).length);
    for (const role of ["worker", "reviewer"]) {
      const labels = cards.filter((card) => card.question.includes(`for the ${role}?`)).flatMap((card) => card.options.map((option) => option.label));
      expect(labels.filter((label) => label.includes(" at http"))).toHaveLength(MAX_LOCAL_MODEL_OPTIONS + 1);
    }
    expect(text).toContain(`${LEFT_OUT - MAX_EXCLUDED_NAMED} more local models left out`);
  });

  test("Codex gets every question whole", async () => {
    const text = await asked("codex");
    expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(text) as { ask: TextLayout; answer_cut?: string };
    expect(answer.answer_cut).toBeUndefined();
    expect(Object.values(answer.ask.ids)).toEqual(expect.arrayContaining(["role_model:worker", "role_model:reviewer", "issue_sync", "host_billing:claude-code", "host_billing:codex"]));
    for (const role of ["worker", "reviewer"]) {
      const shown = answer.ask.text.split("\n\n").find((part) => part.includes(`for the ${role}?`))!;
      expect(shown.split("\n").filter((line) => /^ {2}\d+\. /.test(line))).toHaveLength(3 + 1 + 1 + MAX_LOCAL_MODEL_OPTIONS);
      expect(shown).toContain(`${LEFT_OUT - MAX_EXCLUDED_NAMED} more local models left out`);
    }
  });
});

describe("a stored local pair, picked again on the cards", () => {
  for (const [model, effort] of [["phi3:medium"], ["custom:high"], ["qwen3:max"], ["zz:8b", "ultra"], ["phi3:medium", "high"], ["hf.co/org/name:Q4:low", "max"], ["a, high effort"], ["a, high effort", "effort"]] as const) {
    test(`${model}${effort === undefined ? "" : ` at ${effort} effort`} is kept as it is, and stored the same once another is`, async () => {
      const pair = { model, ...(effort === undefined ? {} : { effort }), server: `http://127.0.0.1:${port}` };
      await called(toolSession("claude-code", neverSearching), "settings_set", { role_models: { "claude-code": { worker: pair } } });
      const stored = (await workerCards()).flatMap((card) => card.options.map((option) => ({ card, label: option.label }))).find(({ label }) => label.endsWith(" (stored now)"))!;
      expect(await answered("claude-code", { [stored.card.question]: stored.label })).toEqual({ stored: [], unchanged: ["Worker model"] });
      await answered("claude-code", { "role_model:worker": "session" });
      expect((await answered("claude-code", { [stored.card.question]: stored.label })).stored).toEqual(["Worker model"]);
      expect(readSettings(store).role_models?.["claude-code"]?.worker).toEqual(pair);
    });
  }
});
