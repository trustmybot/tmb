// The row of a post on the remote, from its author's account and role (issue 978).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { postRow } from "../../../../src/engine/session/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ACCOUNT = new Set(["carol"]);

describe("the row of a post", () => {
  test("row 1: the account's post that the planner decided, the login in any case and with any role", () => {
    expect(postRow("Carol", "OWNER", ACCOUNT, "planner")).toBe(1);
    expect(postRow("carol", null, new Set(["CAROL"]), "planner")).toBe(1);
  });

  test("row 2: any other post by the account", () => {
    expect(postRow("carol", "NONE", ACCOUNT, "human")).toBe(2);
    expect(postRow("CAROL", "OWNER", ACCOUNT, null)).toBe(2);
  });

  test.each(["OWNER", "MEMBER", "COLLABORATOR"])("row 3: another login with the role %s, whatever it decided", (role) => {
    expect(postRow("mia", role, ACCOUNT, "planner")).toBe(3);
  });

  test.each(["NONE", "CONTRIBUTOR", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR", "MANNEQUIN", "BOT", "owner", "MAINTAINER", "", null])("row 4: another login with the role %j", (role) => {
    expect(postRow("eve", role, ACCOUNT, null)).toBe(4);
  });

  test("row 4: a role and no login, as of a deleted account", () => {
    expect(postRow(null, "OWNER", ACCOUNT, "planner")).toBe(4);
    expect(postRow("", "MEMBER", ACCOUNT, null)).toBe(4);
  });

  test("with no account set nothing is row 1 or 2", () => {
    expect(postRow("carol", "OWNER", null, "planner")).toBe(3);
    expect(postRow("carol", "NONE", null, "planner")).toBe(4);
  });

  test("an account of two logins matches each", () => {
    const two = new Set(["carol", "carol-bot"]);
    expect(postRow("Carol-Bot", "NONE", two, "planner")).toBe(1);
    expect(postRow("carol", "NONE", two, null)).toBe(2);
    expect(postRow("eve", "NONE", two, "planner")).toBe(4);
  });
});
