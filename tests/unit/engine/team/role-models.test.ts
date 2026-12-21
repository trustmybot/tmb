import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { isSessionModel, mergedRoleModels, parseRoleModel, SESSION_MODEL } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("a role's model as typed", () => {
  test("the session word is a pair of its own, kept apart from no pair at all", () => {
    expect(parseRoleModel("session")).toEqual({ model: SESSION_MODEL });
    expect(parseRoleModel(" Session ")).toEqual({ model: SESSION_MODEL });
    expect(isSessionModel(parseRoleModel("session"))).toBe(true);
    expect(isSessionModel(parseRoleModel("opus"))).toBe(false);
    expect(mergedRoleModels({ "host-a": { worker: { model: "opus", effort: "high" } }, "host-b": { worker: { model: "m" } } }, "host-a", { worker: parseRoleModel("session") })).toEqual({ "host-a": { worker: { model: SESSION_MODEL } }, "host-b": { worker: { model: "m" } } });
  });

  test("a model alone has no effort, and a model with one keeps it", () => {
    expect(parseRoleModel("sonnet")).toEqual({ model: "sonnet" });
    expect(parseRoleModel("opus:medium")).toEqual({ model: "opus", effort: "medium" });
  });

  test("the session takes no effort: it runs on the session's own", () => {
    expect(() => parseRoleModel("session:high")).toThrow(/takes no effort/);
  });
});
