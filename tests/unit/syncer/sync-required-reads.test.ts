// The sync fills what a repo may require: an issue's fields, and a pull request's labels, assignees and
// milestone, on rows the record held before it read them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Folder } from "../../../src/syncer/fold.ts";
import { toIssue } from "../../../src/syncer/github.ts";
import { takeOutsideChanges } from "../../../src/engine/session/index.ts";
import { changes, item, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

setUpEachTest();

describe("issue fields as the reader takes them", () => {
  const read = (values: unknown) => toIssue({ node_id: "I1", html_url: "https://github.com/trustmybot/tmb/issues/1", number: 1, issue_field_values: values }, REMOTE).fields;

  test("takes a single select's option name, joins a multi-select's, and writes any other value as text", () => {
    expect(
      read([
        { issue_field_name: "Priority", data_type: "single_select", value: 3, single_select_option: { name: "High" } },
        { issue_field_name: "Effort", data_type: "number", value: 5 },
        { issue_field_name: "Teams", data_type: "multi_select", value: null, multi_select_options: [{ name: "cli" }, { name: "docs" }] },
        { issue_field_name: "Note", data_type: "text", value: "" },
      ]),
    ).toEqual({ Effort: "5", Priority: "High", Teams: "cli, docs" });
  });

  test("an answer without the key reads as null, not as no fields", () => {
    expect(read(undefined)).toBeNull();
    expect(read([])).toEqual({});
  });
});

const PULL = {
  ...item("P1", "https://github.com/trustmybot/tmb/pull/2"),
  number: 2,
  title: "A change",
  body: "",
  state: "open" as const,
  draft: false,
  headCommit: "abc",
  baseRemote: REMOTE,
  headRemote: REMOTE,
  baseBranch: "main",
  headBranch: "x",
  labels: ["area/cli"],
  assignees: ["octocat"],
  milestoneRemoteId: "M1",
};

describe("rows held before the values were read", () => {
  test("the next fold fills them, keeps them null where the answer has none, and tells the planner of nothing", () => {
    withStore((store) => {
      const folded = changes({ pullRequests: [PULL] });
      new Folder(store, ".").fold(folded);
      const issueId = store.mirror.findMirrored("issue", "I1")!.id;
      const pull = () => store.mirror.findMirrored("pull_request", "P1")!;
      const milestone = store.mirror.findMirrored("milestone", "M1")!.id;
      expect(store.mirror.rowOf("issue", issueId)!.fields).toBeNull();
      expect(pull()).toMatchObject({ labels: '["area/cli"]', assignees: '["octocat"]', milestone_id: milestone });
      takeOutsideChanges(store);

      const again = changes({ pullRequests: [{ ...PULL, labels: [], milestoneRemoteId: null }] });
      again.issues[0]!.fields = { Priority: "High" };
      new Folder(store, ".").fold(again);
      expect(store.mirror.rowOf("issue", issueId)!.fields).toBe('{"Priority":"High"}');
      expect(pull()).toMatchObject({ labels: "[]", milestone_id: null });
      expect(takeOutsideChanges(store)).toBe("");
      store.rebuildProjections();
      expect(store.mirror.rowOf("issue", issueId)!.fields).toBe('{"Priority":"High"}');
      expect(pull().labels).toBe("[]");
    });
  });

  test("a pull request whose milestone is not held yet stays unread", () => {
    withStore((store) => {
      new Folder(store, ".").fold(changes({ milestones: [], issues: [], comments: [], pullRequests: [{ ...PULL, milestoneRemoteId: "M9" }] }));
      expect(store.mirror.findMirrored("pull_request", "P1")).toMatchObject({ labels: null, assignees: null, milestone_id: null });
    });
  });
});
