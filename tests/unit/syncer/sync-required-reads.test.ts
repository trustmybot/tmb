// The sync fills what a repo may require: an issue's fields, and a pull request's labels, assignees and
// milestone, on rows the record held before it read them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { Folder } from "../../../src/syncer/fold.ts";
import { toDetails, toIssue } from "../../../src/syncer/github.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { missingRequiredSection, takeOutsideChanges } from "../../../src/engine/session/index.ts";
import { changes, item, REMOTE, setUpEachTest, withStore } from "./sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

setUpEachTest();

/** What the session start says the pull request at `url` lacks. */
const lacksAtStart = (store: Parameters<typeof missingRequiredSection>[0], url: string) =>
  missingRequiredSection(store)(20).split("\n").find((line) => line.startsWith(`- ${url} `))?.split(": ").at(-1)!.split(", ") ?? [];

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

describe("whether a pull request's closing list was read", () => {
  const PULL_URL = "https://github.com/trustmybot/tmb/pull/2";
  const node = (closingIssuesReferences: unknown) => toDetails({ id: "P1", state: "OPEN", closingIssuesReferences, reviewDecision: null });

  test("a list GitHub did not give is left unread, one it gave as empty is read", () => {
    for (const unread of [null, { nodes: null }, { nodes: [null] }]) {
      expect(node(unread)).not.toHaveProperty("closes");
    }
    expect(node({ nodes: [] })!.closes).toEqual([]);
    expect(node({ nodes: [{ number: 3 }, null] })!.closes).toEqual([3]);
  });

  test("development is named only once a read gave an empty list, however many polls run", () => {
    withStore((store) => {
      writeSetting(store, { kind: "human" }, "required", { development: true });
      const listed = changes({ pullRequests: [PULL] });
      const lacks = () => lacksAtStart(store, PULL_URL);
      const asked = () => {
        const { beforeFold, afterFold } = new Folder(store, ".").wanted(listed);
        return [...beforeFold, ...afterFold].filter((entry) => entry.kind === "pull_request").map((entry) => entry.remoteId);
      };
      // Refused, a null node and a null list each leave the fold with no list to keep.
      for (const details of [new Map(), new Map([["P1", node(null)!]])]) {
        new Folder(store, ".").fold(listed, details);
        new Folder(store, ".").fold(listed, details);
        expect(lacks()).toEqual([]);
        // The row holds its labels by now, so an unchanged one is not asked for again.
        expect(asked()).toEqual([]);
      }
      new Folder(store, ".").settle([{ kind: "pull_request", remoteId: "P1", close: false }], new Map([["P1", node({ nodes: [] })!]]));
      expect(lacks()).toEqual(["development"]);
      store.rebuildProjections();
      expect(lacks()).toEqual(["development"]);
    });
  });
});

describe("a closing list read once", () => {
  test("is not read any more once the pull request changes and the list cannot be read", () => {
    withStore((store) => {
      writeSetting(store, { kind: "human" }, "required", { development: true });
      const lacks = () => lacksAtStart(store, PULL.url);
      const read = new Map([["P1", toDetails({ id: "P1", state: "OPEN", closingIssuesReferences: { nodes: [] }, reviewDecision: null })!]]);
      new Folder(store, ".").fold(changes({ pullRequests: [PULL] }), read);
      // An unchanged one keeps what was read, though this ask gave nothing.
      new Folder(store, ".").fold(changes({ pullRequests: [PULL] }));
      expect(lacks()).toEqual(["development"]);
      new Folder(store, ".").fold(changes({ pullRequests: [{ ...PULL, remoteUpdatedAt: "2026-11-29T00:00:00Z" }] }));
      expect(lacks()).toEqual([]);
      store.rebuildProjections();
      expect(lacks()).toEqual([]);
      new Folder(store, ".").settle([{ kind: "pull_request", remoteId: "P1", close: false }], read);
      expect(lacks()).toEqual(["development"]);
    });
  });
});

describe("rows held before the values were read", () => {
  test("an open pull request is asked for its closing list though the remote shows it unchanged", () => {
    withStore((store) => {
      const repo = store.mirror.repoId({ kind: "tmb", source: "syncer" }, ".");
      store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "pull_request", { url: PULL.url, repo_id: repo, state: "open", remote: PULL.remote, remote_id: "P1", remote_updated_at: PULL.remoteUpdatedAt });
      expect(new Folder(store, ".").wanted(changes({ pullRequests: [PULL] })).beforeFold.map((entry) => entry.remoteId)).toContain("P1");
    });
  });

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
