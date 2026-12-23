// An issue's status in GitHub's words: the name reader, the REST reader, and the fold into the record.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Folder } from "../../../src/syncer/index.ts";
import { statusFromGithub, toIssue } from "../../../src/syncer/github.ts";
import { changes, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const REMOTE = "github.com/trustmybot/tmb";
const rawIssue = (over: Record<string, unknown> = {}) => ({ node_id: "I1", number: 1, html_url: "https://github.com/trustmybot/tmb/issues/1", title: "t", body: "", state: "open", ...over });

describe("GitHub's names for a status", () => {
  test("a name off the list is kept as GitHub wrote it", () => {
    expect(statusFromGithub("Shipped")).toBe("Shipped");
    expect(statusFromGithub("Blocked on legal")).toBe("Blocked on legal");
  });

  test("the REST reader takes the status's name, and a missing or null status is none", () => {
    expect(toIssue(rawIssue({ status: { name: "In review" } }), REMOTE).status).toBe("in_review");
    expect(toIssue(rawIssue(), REMOTE).status).toBeNull();
    expect(toIssue(rawIssue({ status: null }), REMOTE).status).toBeNull();
    expect(toIssue(rawIssue({ status: {} }), REMOTE).status).toBeNull();
  });
});

describe("folding an issue's status into the record", () => {
  const withStatus = (status: string | null, remoteUpdatedAt = "2026-11-27T00:00:00Z") => {
    const next = changes();
    next.issues[0] = { ...next.issues[0]!, status, remoteUpdatedAt };
    return next;
  };

  test("the status comes in as GitHub's word, a change of it is folded, and none stays none", () => {
    withStore((store) => new Folder(store, ".").fold(changes()));
    withStore((store) => expect(store.getIssue(store.listIssues()[0]!.id)!.status).toBeNull());
    withStore((store) => new Folder(store, ".").fold(withStatus("in_progress")));
    withStore((store) => expect(store.getIssue(store.listIssues()[0]!.id)!.status).toBe("in_progress"));
    withStore((store) => new Folder(store, ".").fold(withStatus(null, "2026-11-28T00:00:00Z")));
    withStore((store) => expect(store.getIssue(store.listIssues()[0]!.id)!.status).toBeNull());
  });

  test("a name off the list is kept unchanged", () => {
    withStore((store) => new Folder(store, ".").fold(withStatus("Shipped")));
    withStore((store) => {
      expect(store.getIssue(store.listIssues()[0]!.id)!.status).toBe("Shipped");
      expect(store.pageIssues({ limit: 10, offset: 0 }).issues.map((issue) => issue.status)).toEqual(["Shipped"]);
    });
  });
});
