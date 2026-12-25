import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { isSessionModel, mergedRoleModels, parseRoleModel, roleModelText, SESSION_MODEL } from "../../../../src/engine/index.ts";

setDefaultTimeout(30_000);

describe("a role's model as typed", () => {
  test("the session word is a pair of its own, kept apart from no pair at all", () => {
    expect(parseRoleModel("session")).toEqual({ model: SESSION_MODEL });
    expect(parseRoleModel(" Session ")).toEqual({ model: SESSION_MODEL });
    expect(isSessionModel(parseRoleModel("session"))).toBe(true);
    expect(isSessionModel(parseRoleModel("opus"))).toBe(false);
    expect(mergedRoleModels({ "host-a": { worker: { model: "opus", effort: "high" } }, "host-b": { worker: { model: "m" } } }, "host-a", { worker: parseRoleModel("session") })).toEqual({ "host-a": { worker: { model: SESSION_MODEL } }, "host-b": { worker: { model: "m" } } });
  });

  test("the session takes no effort: it runs on the session's own", () => {
    expect(() => parseRoleModel("session:high")).toThrow(/takes no effort/);
  });

  test("reads back the text roleModelText writes, including a server and a model name holding a colon", () => {
    const pairs = [
      { model: "gpt-oss:20b" },
      { model: "gpt-oss:20b", effort: "medium" },
      { model: "gpt-oss:20b", server: "http://127.0.0.1:11434" },
      { model: "gpt-oss:20b", effort: "medium", server: "http://127.0.0.1:11434" },
      { model: "llama3", server: "https://ollama.local:8080/api" },
      { model: "llama3", effort: "low", server: "https://ollama.local:8080/api" },
    ];
    for (const pair of pairs) {
      expect(parseRoleModel(roleModelText(pair))).toEqual(pair);
    }
    expect(parseRoleModel("llama3.1:latest at http://127.0.0.1:11434")).toEqual({ model: "llama3.1:latest", server: "http://127.0.0.1:11434" });
    expect(parseRoleModel("gpt-oss:20b at https://127.0.0.1:11434/")).toEqual({ model: "gpt-oss:20b", server: "https://127.0.0.1:11434" });
  });

  test("refuses a server beside session or an invalid server address", () => {
    expect(() => parseRoleModel("session at http://127.0.0.1:11434")).toThrow(/takes no server/);
    expect(() => parseRoleModel("session:high at http://127.0.0.1:11434")).toThrow(/takes no effort/);
    expect(() => parseRoleModel("gpt-oss:20b at http://user:pass@127.0.0.1:11434")).toThrow(/user or password/);
    expect(() => parseRoleModel("gpt-oss:20b at http://127.0.0.1:11434?x=1")).toThrow(/query or hash/);
    expect(() => parseRoleModel("gpt-oss:20b at http://")).toThrow(/http or https address/);
    expect(() => parseRoleModel("gpt-oss:20b: at http://127.0.0.1:11434")).toThrow(/a model is given as/);
  });
});
