// An issue is someone else's when the account is set, the issue has an assignee, and none of its
// assignees is the account; logins compare case-insensitively (trustmybot/tmb#411).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { othersAssignees } from "../../../../src/engine/record/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("othersAssignees", () => {
  test("an issue assigned only to other logins is someone else's, with its assignees", () => {
    expect(othersAssignees(["alice", "bob"], "carol")).toEqual(["alice", "bob"]);
  });

  test("an issue assigned to the account, among others, is the user's", () => {
    expect(othersAssignees(["alice", "carol"], "carol")).toBeNull();
  });

  test("an issue with no assignee is the user's", () => {
    expect(othersAssignees([], "carol")).toBeNull();
  });

  test("with the account unset every issue is the user's", () => {
    expect(othersAssignees(["alice"], null)).toBeNull();
  });

  test("logins compare case-insensitively", () => {
    expect(othersAssignees(["Carol"], "cAROL")).toBeNull();
    expect(othersAssignees(["Alice"], "carol")).toEqual(["Alice"]);
  });
});
