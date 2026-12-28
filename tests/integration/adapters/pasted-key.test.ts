// A key pasted by mistake on an older session's card that asks how a host is billed, in every shape and through every input that
// reaches those paths (trustmybot/tmb#838): no answer, no recorded change and no config file holds it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { askUserQuestion, type AskUserQuestionLayout } from "../../../src/adapters/claude-code/ask-user-question.ts";
import "../../../src/adapters/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { configFilePath, readSettings, writeSetting } from "../../../src/engine/workspace/index.ts";
import { olderSessionQuestions } from "../../lib/setup-questions.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

/** Made up, and no vendor's form. */
const KEY = "sk-made-up-not-a-real-key-0000";
/** A piece of it, which a clipped or split copy would still hold. */
const PIECE = "made-up-not";
const HUMAN = { kind: "human" } as const;
const CARD = "How is Codex billed?";
const CHOICES = "Its answers are: Subscription, API key, Not sure.";

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-pasted-key-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", codex: "planner" });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const PASTES: Record<string, unknown> = {
  "the key alone": KEY,
  "the key among words": `my key is ${KEY}, thanks`,
  "several lines": `API key\n${KEY}\nexport KEY=${KEY}`,
  "a choice and the key in one text": `API key, ${KEY}`,
  "a list": [KEY],
  "a choice beside the key": ["API key", KEY],
  "the key beside a choice": [KEY, "API key"],
  "a nested list": [["API key", [KEY]]],
  "an object": { key: KEY },
  "an object named by the key": { [KEY]: "api" },
  "an object in a list": [{ codex: KEY }],
  "nested objects": { codex: { a: [{ b: KEY }] } },
  "nested names": { codex: { [KEY]: { [KEY]: true } } },
  "a valid answer beside the key": { "claude-code": "subscription", codex: KEY },
  "a valid answer beside a host named by the key": { "claude-code": "subscription", [KEY]: "api" },
  "JSON in a text": JSON.stringify({ codex: KEY }),
};

/** One call through the tool server; asserts it is refused, and that the key is in no place tmb writes. Returns its text. */
async function refusedCall(tool: string, input: Record<string, unknown>, cards: boolean): Promise<string> {
  const session = new ToolSession(project, "claude-code", false, undefined, undefined, undefined, undefined, undefined, cards ? askUserQuestion : undefined);
  try {
    const answer = await session.call(tool, { ...input, role: "planner" });
    const text = JSON.stringify(answer);
    expect(text).not.toContain(PIECE);
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(store.listSettingChanges())).not.toContain(PIECE);
    expect(readFileSync(configFilePath(store.folder), "utf8")).not.toContain(PIECE);
    // The record's own files too: the database and its write-ahead log.
    for (const name of ["trajectory.db", "trajectory.db-wal"]) expect(readFileSync(path.join(store.folder, name)).includes(PIECE)).toBe(false);
    expect(readSettings(store)).toMatchObject({ host_billing: null, sync: null });
    return (answer.content[0] as { text: string }).text;
  } finally {
    session.close();
  }
}

describe.each(Object.entries(PASTES))("a key pasted as %s", (_, paste) => {
  test("is not repeated or stored by settings_set", async () => {
    await refusedCall("settings_set", { host_billing: paste }, true);
  });

  test.each([["with cards", true], ["with no card", false]] as const)("is not repeated or stored by settings_answer, %s", async (_, cards) => {
    for (const under of ["host_billing:codex", ...(cards ? [CARD] : [])]) {
      const text = await refusedCall("settings_answer", { answers: { [under]: paste } }, cards);
      expect(text).toContain(`"${CARD}"`);
      expect(text).toContain(CHOICES);
    }
    const sync = await refusedCall("settings_answer", { answers: { issue_sync: paste } }, cards);
    expect(sync).toContain('"How much of the GitHub repo should tmb bring in?" Its answers are: All activity, Participating, Ignore.');
  });
});

test.each([["with cards", true], ["with no card", false]] as const)("a key pasted beside good answers, %s, is refused with its question's answers, not repeated, and leaves them stored", async (_, cards) => {
  for (const under of ["host_billing:codex", KEY]) {
    const session = new ToolSession(project, "claude-code", false, undefined, undefined, undefined, undefined, undefined, cards ? askUserQuestion : undefined);
    try {
      const answer = await session.call("settings_answer", { answers: { issue_sync: "ignore", [under]: KEY }, role: "planner" });
      const text = (answer.content[0] as { text: string }).text;
      expect(answer.isError).toBeUndefined();
      expect(text).not.toContain(PIECE);
      expect(JSON.parse(text)).toMatchObject({ refused: [{ why: expect.stringContaining("as it may be a key pasted by mistake") }] });
      expect(readFileSync(configFilePath(store.folder), "utf8")).not.toContain(PIECE);
      expect(JSON.stringify(store.listSettingChanges())).not.toContain(PIECE);
      expect(readSettings(store)).toMatchObject({ host_billing: null, sync: { preset: "ignore" } });
    } finally {
      session.close();
    }
  }
});

describe("a key pasted where repos or a repo's policy should be an object (trustmybot/tmb#1048)", () => {
  const NO_OBJECTS = [KEY, [KEY], [[KEY]], [{ web: KEY }], `my key is ${KEY}`];

  beforeEach(() => writeSetting(store, HUMAN, "repos", { web: { base_branch: "main" } }));

  test("is not repeated or stored by settings_set, which gives the shape", async () => {
    for (const paste of NO_OBJECTS) {
      expect(await refusedCall("settings_set", { repos: paste }, false)).toStartWith("repos must be an object of each repo's policy, {<repo>: {...}}; what was given is not repeated here");
      expect(await refusedCall("settings_set", { repos: { web: paste } }, false)).toStartWith("the repo web's policy must be an object; what was given is not repeated here");
      expect(readSettings(store).repos).toEqual({ web: { base_branch: "main" } });
    }
  });
});

describe.each([["with cards", true], ["with no card", false]] as const)("settings_answer, %s", (_, cards) => {
  test("does not repeat an unknown question id, and gives the ids it takes", async () => {
    for (const id of [KEY, `host_billing:${KEY}`, `role_model:${KEY}`, `How is ${KEY} billed?`, `a\n${KEY}`]) {
      const text = await refusedCall("settings_answer", { answers: { [id]: "api" } }, cards);
      expect(text).toContain("host_billing:claude-code, host_billing:codex");
    }
    for (const id of [`workflow:${KEY}`, `review_mode:${KEY}`]) await refusedCall("settings_answer", { answers: { [id]: "api" } }, cards);
  });

  test("does not repeat answers that are no object, and gives the shape", async () => {
    for (const answers of [KEY, [KEY], [{ "host_billing:codex": KEY }], [[KEY]]]) expect(await refusedCall("settings_answer", { answers }, cards)).toStartWith("answers must be an object, {<question's text or id>: <answer>}; ");
  });
});

test("an older card's own answers are still taken, and the refusal of a normal mistake names the question and its choices", async () => {
  const session = new ToolSession(project, "claude-code", false, undefined, undefined, undefined, undefined, undefined, askUserQuestion);
  try {
    const mistaken = await session.call("settings_answer", { answers: { [CARD]: "monthly" }, role: "planner" });
    expect((mistaken.content[0] as { text: string }).text).toBe(
      `Billing: what was given is not an answer to "${CARD}" ${CHOICES} What was given is not repeated here, as it may be a key pasted by mistake, and tmb takes no key. Nothing was stored.`,
    );
    expect(Object.keys((askUserQuestion.layOut(olderSessionQuestions(store, project)) as AskUserQuestionLayout).ids)).toContain(CARD);
    expect((await session.call("settings_answer", { answers: { [CARD]: "API key" }, role: "planner" })).isError).toBeUndefined();
    expect(readSettings(store).host_billing).toEqual({ codex: "api" });
  } finally {
    session.close();
  }
});

test("a config.toml that names a host by the key is refused by settings_get, which does not show it", async () => {
  const file = configFilePath(store.folder);
  const kept = readFileSync(file, "utf8");
  for (const line of [`host_billing."${KEY}" = "api"`, `host_billing.codex = ${KEY}`, `host_billing.codex = "${KEY}"`]) {
    writeFileSync(file, `${kept}\n${line}\n`);
    const session = new ToolSession(project, "claude-code");
    try {
      const answer = await session.call("settings_get", { role: "planner" });
      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer)).not.toContain(PIECE);
      expect(JSON.stringify(answer)).toMatch(/config\.toml(:| does not parse as TOML at line )\d+/);
    } finally {
      session.close();
    }
  }
});
