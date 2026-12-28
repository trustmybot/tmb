// Local models at setup on Claude Code and Codex, through the tool server's session: setup searches for none
// and asks nothing about models, a user who wants another model is asked by id, and what the user picks, on an
// older session's cards too, is what is stored.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AskUserQuestionLayout, CardQuestion } from "../../../src/adapters/claude-code/ask-user-question.ts";
import { adapterById } from "../../../src/adapters/index.ts";
import { findLocalModels, type LocalModelsFinder, type ModelAdvice, readSettings, type Store, writeSetting } from "../../../src/engine/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { olderSessionQuestions, type Shown, signedIn } from "../../lib/setup-questions.ts";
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
  throw new Error("setup searches no server");
};

/** A tool session as `tmb mcp` builds it for the host, with its own question UI and model advice. */
function toolSession(host: string, localModels: LocalModelsFinder, advice: ModelAdvice | undefined = adapterById(host).recommendModels): ToolSession {
  const none = undefined;
  const session = new ToolSession(project, host, false, none, none, none, none, none, adapterById(host).askHuman, advice, none, null, none, none, none, none, none, none, none, none, none, none, none, none, localModels);
  sessions.push(session);
  return session;
}

async function called<T>(session: ToolSession, tool: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await session.call(tool, args);
  const text = (result.content[0] as { text: string }).text;
  if (result.isError) throw new Error(text);
  return JSON.parse(text) as T;
}

/** The questions an older session asks on `host`, with the local models found. */
const olderQuestions = async (host: string, models: ModelAdvice | undefined = adapterById(host).recommendModels) =>
  olderSessionQuestions(store, project, { models, host, localModels: await searching(readSettings(store).role_models) });

/** The worker's card questions, as an older Claude Code session asks them. */
async function workerCards(): Promise<CardQuestion[]> {
  const layout = adapterById("claude-code").askHuman!.layOut(await olderQuestions("claude-code")) as AskUserQuestionLayout;
  return layout.cards.flatMap((card) => card.questions).filter((question) => question.question.includes("for the worker?"));
}

/** Answers in a session that never searched, as after an update's hand-over or a resume. */
const answered = (host: string, answers: Record<string, unknown>) => called<{ stored: string[]; unchanged: string[]; next?: string }>(toolSession(host, neverSearching), "settings_answer", { answers });

const labelOf = (cards: CardQuestion[], model: string) => cards.flatMap((card) => card.options.map((option) => ({ card, label: option.label }))).find(({ label }) => label.startsWith(model.slice(0, 20)))!;

test.each(["claude-code", "codex", "antigravity"])("on %s, a new project with one login, five local models and three hosts is asked nothing and no server is searched", async (host) => {
  models = Array.from({ length: 5 }, (_, at) => `m-${at}`);
  writeSetting(store, { kind: "human" }, "host_roles", { "claude-code": "planner", codex: "planner", antigravity: "planner" });
  signedIn(store, project, "octo/shop", "octo");
  const answer = await called<{ ask?: unknown; may_ask: unknown; recommended: unknown }>(toolSession(host, searching), "settings_questions");
  const { ask, may_ask, recommended } = answer;
  expect(ask).toBeUndefined();
  expect(JSON.stringify(may_ask)).not.toMatch(/model|billing|billed/);
  expect(recommended).toMatchObject({ account: ["octo"], sync: { preset: "all-activity" } });
  expect(listsAsked).toBe(0);
});

describe("the models asked for by id on Claude Code, with five local models found", () => {
  const ROLES = ["worker", "reviewer"];
  const idsOf = (kind: string) => ROLES.map((role) => `${kind}:${role}`);
  const server = () => `http://127.0.0.1:${port}`;
  const cardsOf = async (session: ToolSession, ask: string[]) => (await called<{ ask: Shown<AskUserQuestionLayout> }>(session, "settings_questions", { ask })).ask.flatMap(({ show }) => show.cards.flatMap((card) => card.questions));

  beforeEach(() => {
    models = Array.from({ length: 5 }, (_, at) => `m-${at}`);
  });

  test("are one question a role, none split, with one option for a local model, whose pick leads to one question a role and is stored with its server", async () => {
    writeSetting(store, { kind: "human" }, "role_models", { "claude-code": { worker: { model: "claude-opus-5-5", effort: "high" } } });
    const session = toolSession("claude-code", searching);
    const cards = await cardsOf(session, idsOf("role_model"));
    expect(cards.map(({ question }) => question)).toEqual(ROLES.map((role) => expect.stringContaining(`Model and effort for the ${role}?`)));
    for (const { question, options } of cards) {
      expect(options).toHaveLength(4);
      expect(options.at(-1)!.label).toBe("A local model");
      expect(question).not.toContain("Part ");
    }
    expect(cards[0]!.options[0]!.label).toEndWith("(stored now)");

    const picked = await called<{ stored: string[]; next: string }>(session, "settings_answer", { answers: Object.fromEntries(cards.map(({ question }) => [question, "A local model"])) });
    expect(picked).toMatchObject({ stored: [], next: expect.stringContaining(JSON.stringify(idsOf("local_model"))) });
    const local = await cardsOf(session, idsOf("local_model"));
    expect(local.map(({ options }) => options.map(({ label }) => label))).toEqual(ROLES.map(() => [0, 1, 2, 3].map((at) => `m-${at} at ${server()}`)));
    expect(local[0]!.question).toContain(`m-4 at ${server()}`);
    const answers = { [local[0]!.question]: local[0]!.options[2]!.label, [local[1]!.question]: `m-4 at ${server()}` };
    expect(await answered("claude-code", answers)).toEqual({ stored: ["Worker model", "Review model"], unchanged: [] });
    expect(readSettings(store).role_models?.["claude-code"]).toEqual({ worker: { model: "m-2", server: server() }, reviewer: { model: "m-4", server: server() } });
    const [again] = await cardsOf(session, ["local_model:worker"]);
    expect(again!.options.map(({ label }) => label)).toEqual([`m-2 at ${server()} (stored now)`, ...[0, 1, 3].map((at) => `m-${at} at ${server()}`)]);
    expect(await answered("claude-code", { [again!.question]: again!.options[0]!.label })).toEqual({ stored: [], unchanged: ["Worker model"] });
  });

  test("with one local model, None of these beside it leaves the role as it is", async () => {
    models = ["m-0"];
    const [card] = await cardsOf(toolSession("claude-code", searching), ["local_model:worker"]);
    expect(card!.options.map(({ label }) => label)).toEqual([`m-0 at ${server()}`, "None of these"]);
    expect(await answered("claude-code", { [card!.question]: "None of these" })).toEqual({ stored: [], unchanged: [] });
    expect(readSettings(store).role_models).toBeNull();
  });

  test("in numbered text take the numbers it shows, and a refused answer leaves the others stored", async () => {
    const session = toolSession("claude-code", searching);
    await called(session, "settings_questions", { ask: [...idsOf("local_model"), "role_model:worker"], as_text: true });
    const { stored, refused, next } = await called<{ stored: string[]; refused: { id: string }[]; next: string }>(session, "settings_answer", { answers: { "local_model:worker": "2", "local_model:reviewer": "9" } });
    expect(stored).toEqual(["Worker model"]);
    expect(refused.map(({ id }) => id)).toEqual(["local_model:reviewer"]);
    expect(next).toContain('ask ["local_model:reviewer"] and as_text true.');
    expect(readSettings(store).role_models?.["claude-code"]).toEqual({ worker: { model: "m-1", server: server() } });
  });

  test("a refused answer on the cards leaves the others stored, and only its question is laid out again", async () => {
    const session = toolSession("claude-code", searching);
    const ids = ["issue_sync", "role_model:worker", "role_model:reviewer"];
    signedIn(store, project, "octo/shop", "octo");
    const cards = await cardsOf(session, ids);
    const [sync, worker, reviewer] = cards.map(({ question }) => question);
    const result = await called<{ stored: string[]; refused: { id: string; why: string }[]; next: string }>(session, "settings_answer", { answers: { [sync!]: "Ignore", [worker!]: ["Opus, high effort", "A local model"], [reviewer!]: "Opus, high effort" } });
    expect(result.stored).toEqual(["Issue sync", "Review model"]);
    expect(result.refused).toMatchObject([{ id: "role_model:worker", why: expect.stringContaining("Its answers are: ") }]);
    const again = JSON.parse(/ask (\[.*?\])/.exec(result.next)![1]!) as string[];
    expect((await cardsOf(session, again)).map(({ question }) => question)).toEqual([worker!]);
  });

  test("a setup question with more options than four is not split either: the rest are named, and taken typed", async () => {
    writeFileSync(path.join(project, "package.json"), JSON.stringify({ scripts: { lint: "l", typecheck: "t", test: "u" } }));
    for (const file of ["Cargo.toml", "go.mod"]) writeFileSync(path.join(project, file), "");
    const cards = await cardsOf(toolSession("claude-code", neverSearching), ["checks"]);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.options.map(({ label }) => label).at(-1)).toBe("No checks");
    expect(cards[0]!.options).toHaveLength(4);
    expect(cards[0]!.question).toMatch(/more answers to type: .*cargo test/);
    await answered("claude-code", { [cards[0]!.question]: [cards[0]!.options[0]!.label, "cargo test"] });
    expect(readSettings(store).checks).toEqual([expect.stringContaining("run "), "cargo test"]);
  });

  test("a model question's options past four are named as the text that stores them", async () => {
    const own = { model: "claude-own", effort: "high" };
    writeSetting(store, { kind: "human" }, "role_models", { "claude-code": { worker: own } });
    const session = toolSession("claude-code", searching);
    const [card] = await cardsOf(session, ["role_model:worker"]);
    const named = /more answers to type: ([^.;]+)/.exec(card!.question)![1]!.split(", ");
    for (const text of named) {
      await called(session, "settings_answer", { answers: { [card!.question]: text } });
      const { model, effort } = readSettings(store).role_models!["claude-code"]!.worker!;
      expect(effort === undefined ? model : `${model}:${effort}`).toBe(text);
    }
  });
});

describe("a local model picked on an older session's cards on Claude Code", () => {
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
  const { ask } = await called<{ ask: Shown<AskUserQuestionLayout> }>(toolSession("claude-code", searching), "settings_questions", { ask: ["local_model:worker"] });
  expect(listsAsked).toBe(1);
  expect(ask[0]!.show.cards[0]!.questions[0]!.options.map(({ label }) => label)).toEqual([`qwen3:8b at ${server} (stored now)`, `llama3.1:latest at ${server}`, `${LONG_MODEL} at ${server}`]);
});

/** A host whose adapter recommends no pair. */
const NO_PAIRS: ModelAdvice = { choices: () => [] };

test("on a host that recommends no pair, picking its default after a local model removes the pair, and with none stored changes nothing", async () => {
  const answered = (host: string, answers: Record<string, unknown>) => called<{ stored: string[]; unchanged: string[] }>(toolSession(host, neverSearching, NO_PAIRS), "settings_answer", { answers });
  const workerQuestion = async () => (await olderQuestions("codex", NO_PAIRS)).questions.find((question) => question.id === "role_model:worker")!;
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
