// An issue's status in GitHub's words: the two name functions, the REST reader, and the fold into the record.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { CATEGORY_OF_STATUS, ISSUE_STATUSES } from "../../../src/engine/index.ts";
import { Folder } from "../../../src/syncer/index.ts";
import { githubStatusName, statusFromGithub, toIssue } from "../../../src/syncer/github.ts";
import { changes, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const REMOTE = "github.com/trustmybot/tmb";
const rawIssue = (over: Record<string, unknown> = {}) => ({ node_id: "I1", number: 1, html_url: "https://github.com/trustmybot/tmb/issues/1", title: "t", body: "", state: "open", ...over });

describe("GitHub's names for a status", () => {
  test("a name is the record's word in lower case with `_` for a space, and a word is the name again", () => {
    expect(statusFromGithub("In progress")).toBe("in_progress");
    expect(statusFromGithub("Not planned")).toBe("not_planned");
    expect(statusFromGithub("Done")).toBe("done");
    for (const status of ISSUE_STATUSES) expect(statusFromGithub(githubStatusName(status))).toBe(status);
    expect(githubStatusName("in_progress")).toBe("In progress");
    expect(githubStatusName("not_planned")).toBe("Not planned");
  });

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

  test("the REST reader takes the status's category as GitHub wrote it, and gives a status it names none for the known one", () => {
    const read = (status: unknown) => toIssue(rawIssue({ status }), REMOTE).statusCategory;
    expect(read({ id: 1, name: "In progress", category: "started" })).toBe("started");
    // GitHub's word wins over tmb's map, on the list or off it.
    expect(read({ name: "In progress", category: "planned" })).toBe("planned");
    expect(read({ name: "Building", category: "started" })).toBe("started");
    expect(read({ name: "Building", category: "paused" })).toBe("paused");
    // An older GitHub Enterprise Server may name no category.
    for (const status of ISSUE_STATUSES) expect(read({ name: githubStatusName(status) })).toBe(CATEGORY_OF_STATUS[status]);
    for (const name of ["Building", "constructor"]) expect(read({ name })).toBeNull();
    for (const none of [undefined, null, {}, { category: "started" }]) expect(read(none)).toBeNull();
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

  test("the category comes in with the status, follows a change of it, for a name off the list too, and goes when the status goes", () => {
    const steps: [string | null, string | null, string | null, boolean][] = [
      ["In progress", "started", "in_progress", true],
      ["Todo", "planned", "todo", false],
      ["Building", "started", "Building", true],
      ["Building", "paused", "Building", false],
      [null, null, null, false],
    ];
    for (const [index, [name, category, status, active]] of steps.entries()) {
      const { status: read, statusCategory } = toIssue(rawIssue(name === null ? {} : { status: { id: 1, name, category } }), REMOTE);
      const next = changes();
      next.issues[0] = { ...next.issues[0]!, status: read, statusCategory, remoteUpdatedAt: `2026-11-2${index}T00:00:00Z` };
      withStore((store) => new Folder(store, ".").fold(next));
      withStore((store) => expect(store.getIssue(store.listIssues()[0]!.id)).toMatchObject({ status, statusCategory: category, active }));
    }
  });

  test("a category first read on an issue that changed nothing else is folded, as after the upgrade to version 49", () => {
    withStore((store) => new Folder(store, ".").fold(withStatus("in_review")));
    const next = withStatus("in_review");
    next.issues[0]!.statusCategory = "started";
    withStore((store) => new Folder(store, ".").fold(next));
    withStore((store) => {
      const { id } = store.listIssues()[0]!;
      expect(store.getIssue(id)).toMatchObject({ status: "in_review", statusCategory: "started", active: true });
      expect(Object.keys(store.history(id).at(-1)!.data).sort()).toEqual(["remote_updated_at", "status_category"]);
    });
  });

  test("a name off the list is kept unchanged", () => {
    withStore((store) => new Folder(store, ".").fold(withStatus("Shipped")));
    withStore((store) => {
      expect(store.getIssue(store.listIssues()[0]!.id)!.status).toBe("Shipped");
      expect(store.pageIssues({ limit: 10, offset: 0 }).issues.map((issue) => issue.status)).toEqual(["Shipped"]);
    });
  });
});
