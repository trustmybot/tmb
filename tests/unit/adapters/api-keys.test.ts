// The user's API keys leave tmb's environment as it starts, so nothing tmb starts inherits one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HOST_ADAPTERS, keychainReader, openRouterKeyOf, takeApiKeys, withoutApiKey } from "../../../src/adapters/index.ts";
import { executableIn } from "../../lib/stand-in-process.ts";

setDefaultTimeout(30_000);

const MADE_UP = "made-up-value-for-this-test-only";

test("a key is taken out of the environment under its host's id, and the user's own variable of the host stays", () => {
  const env = { TMB_ANTHROPIC_API_KEY: ` ${MADE_UP}\n`, ANTHROPIC_API_KEY: "the-users-other-value", PATH: "/bin" };
  expect([...takeApiKeys(env, HOST_ADAPTERS)]).toEqual([["claude-code", MADE_UP]]);
  expect(env as Record<string, string>).toEqual({ ANTHROPIC_API_KEY: "the-users-other-value", PATH: "/bin" });
});

test("a blank key is none, and inside a start a key pays for, the host's variable holds that key and goes too", () => {
  const env = { TMB_ANTHROPIC_API_KEY: " ", ANTHROPIC_API_KEY: MADE_UP, TMB_START_LINE: "agent=designer", TMB_START_ID: "one", TMB_START_BILLING: "api" };
  expect([...takeApiKeys(env, HOST_ADAPTERS)]).toEqual([]);
  expect(JSON.stringify(env)).not.toContain(MADE_UP);
});

test("the OpenAI key is Codex's, and a hook of a run it pays for does not hand it on", () => {
  const env = { TMB_OPENAI_API_KEY: MADE_UP, OPENAI_API_KEY: "the-users-other-value" };
  expect([...takeApiKeys(env, HOST_ADAPTERS)]).toEqual([["codex", MADE_UP]]);
  expect(env as Record<string, string>).toEqual({ OPENAI_API_KEY: "the-users-other-value" });
});

test("the OpenRouter key is no host's, and inside a start it pays for, Claude Code's variable of it goes too", () => {
  const env = { TMB_OPENROUTER_API_KEY: MADE_UP, OPENROUTER_API_KEY: "the-users-other-value" };
  expect([...takeApiKeys(env, HOST_ADAPTERS)]).toEqual([["openrouter", MADE_UP]]);
  expect(env as Record<string, string>).toEqual({ OPENROUTER_API_KEY: "the-users-other-value" });
  const inside = { ANTHROPIC_AUTH_TOKEN: MADE_UP, TMB_OPENROUTER_API_KEY: MADE_UP, TMB_START_LINE: "agent=designer", TMB_START_ID: "one", TMB_START_BILLING: "api" };
  takeApiKeys(inside, HOST_ADAPTERS);
  expect(JSON.stringify(inside)).not.toContain(MADE_UP);
});

describe("the OpenRouter key", () => {
  const unread = () => {
    throw new Error("the Keychain was read");
  };
  test("is the environment's first, else the Keychain's on macOS alone", () => {
    expect(openRouterKeyOf(new Map([["openrouter", MADE_UP]]), "darwin", unread)).toBe(MADE_UP);
    expect(openRouterKeyOf(new Map([["codex", "another"]]), "darwin", (item) => `${item}'s`)).toBe("tmb-adapter-openrouter's");
    expect(openRouterKeyOf(undefined, "darwin", () => null)).toBeNull();
    expect(openRouterKeyOf(undefined, "linux", unread)).toBeNull();
  });

  test.skipIf(process.platform === "win32")("is read from the Keychain by its item's name, and is none when the command fails, prints nothing or is not there", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "tmb-keychain-"));
    try {
      const told = path.join(dir, "args");
      const security = (name: string, body: string) => executableIn(dir, name, `#!/bin/sh\n${body}\n`);
      expect(keychainReader(security("holds", `echo "$@" > '${told}'; echo ' ${MADE_UP} '`))("an-item")).toBe(MADE_UP);
      expect(readFileSync(told, "utf8")).toBe("find-generic-password -s an-item -w\n");
      expect(keychainReader(security("fails", "echo partial; exit 44"))("an-item")).toBeNull();
      expect(keychainReader(security("blank", "echo"))("an-item")).toBeNull();
      expect(keychainReader(path.join(dir, "not-there"))("an-item")).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("withoutApiKey", () => {
  const KEY = `sk-proj-${"MadeUp0nly4Tests".repeat(4)}WxYz`;
  const hidden = "<API key>";
  test.each([
    [`a ${KEY} b`, `a ${hidden} b`],
    [`provided: ${KEY.slice(0, 10)}${"*".repeat(30)}WxYz.`, `provided: ${hidden}.`],
    [`{"message":"line\\n${KEY.slice(0, 9)}***WxYz"}`, `{"message":"line\\n${hidden}"}`],
    [`ends in ...WxYz`, `ends in ${hidden}`],
    [`starts with sk-proj-Made… here`, `starts with ${hidden} here`],
    [`a piece ${KEY.slice(12, 24)} of it`, `a piece ${hidden} of it`],
    ["another key sk-svcacct-0ther4MadeUpValue99", `another key ${hidden}`],
    ["another masked sk-0th***9999", `another masked ${hidden}`],
  ])("hides the key, a piece of it and another key's form: %p", (text, shown) => expect(withoutApiKey(text, KEY)).toBe(shown));

  const CLAUDE_KEY = `sk-ant-api03-${"MadeUp0nly4Tests".repeat(4)}WxYz`;
  test.each([
    [KEY, "branch task-proj-list, task-proj-..., disk-proj-**bold** and the sk-proj- prefix"],
    [KEY, "my-sk-learn-Fork-2026-plan and fix_sk-proj-listing-page"],
    [`sk-or-v1-${"MadeUp0nly4Tests".repeat(4)}`, "the sk-or-v1- prefix, then sk-or-v1-..."],
    [CLAUDE_KEY, "the sk-ant-api03- prefix, then sk-ant-api03-... and task-ant-api03-list"],
  ])("shows ordinary text that holds only the public prefix of %p as written", (key, text) => expect(withoutApiKey(text, key)).toBe(text));

  const ROUTER_KEY = `sk-or-v1-${"MadeUp0nly4Tests".repeat(4)}WxYz`;
  test.each([KEY, CLAUDE_KEY, ROUTER_KEY])("hides a whole, masked or partial %p with the prefix beside it", (key) => {
    const prefix = key.slice(0, key.indexOf("MadeUp"));
    const forms = [key, `${prefix}***WxYz`, `${prefix}Mad...WxYz`, `${prefix}Mad...`, key.slice(0, prefix.length + 8), key.slice(3, prefix.length + 12), key.slice(prefix.length + 5, prefix.length + 13)];
    for (const form of forms) expect(withoutApiKey(`a "${form}" b`, key)).toBe(`a "${hidden}" b`);
  });

  test("hides a key of no known form by its value alone, masked too", () => {
    expect(withoutApiKey(`${MADE_UP} and made-up-****only`, MADE_UP)).toBe(`${hidden} and ${hidden}`);
  });

  test("leaves other text as it is", () => {
    const text = "***bold*** and **sk-learn-utils**, wait... then src/task-project/a.ts at 0198c0de-0000-7000-8000-000000000001";
    expect(withoutApiKey(text, KEY)).toBe(text);
  });
});
