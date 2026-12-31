// The titles Codex keeps of its chats, read from a session_index.jsonl in a temporary Codex home folder: tests never read the user's.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../../src/adapters/codex/index.ts";
import { sessionNames } from "../../../../src/adapters/codex/session-names.ts";
import { sessionNamesOf } from "../../../../src/adapters/index.ts";
import { isolateCodexHome } from "../../../lib/codex-home.ts";
import { messageActs, withRecordAt } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

isolateCodexHome();

let index: string;

beforeEach(() => {
  index = path.join(process.env.CODEX_HOME!, "session_index.jsonl");
});

const titled = (id: unknown, title: unknown) => JSON.stringify({ id, thread_name: title, updated_at: "2026-12-26T10:00:00Z" });
const write = (...lines: string[]) => writeFileSync(index, `${lines.join("\n")}\n`);
const names = () => [...adapter.sessionNames()];

describe("sessionNames", () => {
  test("gives each chat's title, trimmed, by its session id", () => {
    write(titled("one", " Billing "), titled("two", "导出 🚀"));
    expect(names()).toEqual([["one", "Billing"], ["two", "导出 🚀"]]);
  });

  test("gives a renamed chat the title of its last line, at the next read", () => {
    write(titled("one", "Billing"), titled("two", "Export"));
    expect(adapter.sessionNames().get("one")).toBe("Billing");
    write(titled("one", "Billing"), titled("two", "Export"), titled("one", "Invoices"));
    expect(adapter.sessionNames().get("one")).toBe("Invoices");
    expect(adapter.sessionNames().get("two")).toBe("Export");
  });

  test("leaves out a blank title", () => {
    write(titled("one", "  "), titled("two", "Export"));
    expect(names()).toEqual([["two", "Export"]]);
  });

  test("skips each line of another shape, and one cut off while Codex writes it, and keeps the others", () => {
    const cutOff = titled("one", "Invoices").slice(0, -12);
    writeFileSync(index, ["not json", "", "7", "null", "[]", titled(1, "Number"), titled("three", null), '{"id":"four"}', titled("one", "Billing"), cutOff].join("\n"));
    expect(names()).toEqual([["one", "Billing"]]);
  });

  test("gives none when the file is missing, empty or cannot be read", () => {
    expect(names()).toEqual([]);
    writeFileSync(index, "");
    expect(names()).toEqual([]);
    process.env.CODEX_HOME = path.join(process.env.CODEX_HOME!, "unreadable");
    mkdirSync(path.join(process.env.CODEX_HOME, "session_index.jsonl"), { recursive: true });
    expect(names()).toEqual([]);
  });

  test("reads the folder CODEX_HOME names, else .codex in the home folder", () => {
    write(titled("one", "Billing"));
    const home = path.join(process.env.CODEX_HOME!, "home");
    mkdirSync(path.join(home, ".codex"), { recursive: true });
    writeFileSync(path.join(home, ".codex", "session_index.jsonl"), titled("two", "Export"));
    expect([...sessionNames({ HOME: home, CODEX_HOME: process.env.CODEX_HOME })]).toEqual([["one", "Billing"]]);
    expect([...sessionNames({ HOME: home })]).toEqual([["two", "Export"]]);
  });
});

test("a session whose title is known when its address is first needed gets the address from it, and keeps the address after a rename", () => {
  withRecordAt(path.join(process.env.CODEX_HOME!, "project"), (store) => {
    const [session] = ["one", "untitled"].map((hostSessionId) => store.openSession({ host: adapter.id, hostSessionId, role: "planner" }));
    const acts = messageActs(store, { kind: "agent", role: "planner", host: adapter.id, session: session! }, {}, sessionNamesOf([adapter]));
    const listed = () =>
      acts
        .list()
        .sessions.map(({ address, shown_name }) => [address, shown_name])
        .sort();
    write(titled("one", "Billing work"));
    expect(listed()).toEqual([["billing-work", "Billing work"], ["codex", null]]);
    write(titled("one", "Billing work"), titled("one", "Invoices"));
    expect(listed()).toEqual([["billing-work", "Invoices"], ["codex", null]]);
    write("not json");
    expect(listed()).toEqual([["billing-work", "Invoices"], ["codex", null]]);
  });
});
