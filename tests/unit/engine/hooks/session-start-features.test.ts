// IP-9: the open feature branches are told only in the planner's session start, read from the
// record; the reviewer host's start and the worker's and reviewer's subagent prompts never carry them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { handleEvent, SUBAGENT_ROLES, writeSetting } from "../../../../src/engine/index.ts";
import { HUMAN, onboarded, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);
let project: string;
setUpEachTest({
  get project() {
    return project;
  },
  set project(value) {
    project = value;
  },
});

const HEADING = "Open feature branches, oldest first:";
const REVIEWER_HOST = "host-b";

function withOpenFeature(): void {
  withStore((store) => {
    onboarded(store);
    writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", [REVIEWER_HOST]: "reviewer" });
    const issueId = store.createIssue(HUMAN, { title: "Index titles" });
    const featureId = store.createFeature(HUMAN, { name: "feat/search", baseBranch: "main", baseCommit: "0".repeat(40) });
    store.appendTask(HUMAN, { issueId, title: "first", state: "done", featureId, commitSha: "1".repeat(40) });
  });
}

const start = (host: string) => handleEvent({ type: "session-start", projectDir: project, unattended: false, host }).context;

describe("open feature branches in the session start", () => {
  test("the planner's start lists the open feature branch with its next step", () => {
    withOpenFeature();
    const told = start("host-a");
    expect(told).toContain(HEADING);
    expect(told).toContain("- feat/search (repo project folder): issues: issue ");
    expect(told).toContain("feature_brief shows its next step");
  });

  test("the reviewer host's start does not carry the section", () => {
    withOpenFeature();
    expect(start(REVIEWER_HOST)).not.toContain(HEADING);
  });

  test("the worker's and the reviewer's subagent prompts do not carry the section", () => {
    for (const role of SUBAGENT_ROLES) expect(role.prompt).not.toContain(HEADING);
  });

  test("reading the section writes nothing to the record", () => {
    withOpenFeature();
    start("host-a");
    let before = "";
    withStore((store) => {
      before = JSON.stringify([store.listFeatures(), store.listTasks("done"), store.listIssues(), store.listReviews(), store.listWaivers()]);
    });
    start("host-a");
    withStore((store) => {
      expect(JSON.stringify([store.listFeatures(), store.listTasks("done"), store.listIssues(), store.listReviews(), store.listWaivers()])).toBe(before);
    });
  });
});
