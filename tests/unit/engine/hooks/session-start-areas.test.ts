// The session start of a session that owns areas: its areas' open issues first, and only the gaps
// that fall to it.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { handleEvent, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { missingRequiredSection, openWork } from "../../../../src/engine/session/index.ts";
import { HUMAN, onboarded, setUpEachTest, type Shared, withStore } from "./session-start-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const shared: Shared = { project: "" };
setUpEachTest(shared);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" };
const start = (hostSessionId: string) =>
  handleEvent({ type: "session-start", projectDir: shared.project, unattended: false, host: "claude-code", hostSessionId }).context;
const give = (store: Store, hostSessionId: string, areas: string[]) =>
  store.setSessionAreas(PLANNER, store.openSession({ host: "claude-code", hostSessionId, role: "planner" }), areas);
const OWNS = "This session owns area/dashboard. Start from its open issues below. File a problem outside it under its own area, and leave it to that area's session.";

describe("the session start of a session that owns areas", () => {
  test("lists its areas' open issues first, newest first, then counts the others; a session owning none reads as before", () => {
    let older = "";
    let newer = "";
    let elsewhere = "";
    withStore((store) => {
      onboarded(store);
      older = store.createIssue(HUMAN, { title: "Older", labels: ["area/dashboard"] });
      elsewhere = store.createIssue(HUMAN, { title: "Elsewhere", labels: ["area/cli"] });
      newer = store.createIssue(HUMAN, { title: "Newer", labels: ["area/dashboard"] });
      store.createIssue(HUMAN, { title: "Unlabelled" });
    });
    const before = start("two");
    withStore((store) => void give(store, "one", ["area/dashboard"]));

    const owned = start("one");
    expect(owned).toContain(`## Open work in the record\n\n${OWNS}\n\nNewest first:\n\n- ${newer} Newer\n- ${older} Older\n\n2 other open issues; issue_list shows them.`);
    expect(owned).not.toContain(elsewhere);
    // The same host id after a compaction or a resume keeps the areas.
    expect(start("one")).toContain(OWNS);
    expect(start("two")).toBe(before);
    expect(before).not.toContain("This session owns");
  });

  test("says so when its areas hold no open issue, and counts what a short list leaves out", () => {
    withStore((store) => {
      store.createIssue(HUMAN, { title: "Elsewhere", labels: ["area/cli"] });
      expect(openWork(store, 20, undefined, ["area/dashboard"])).toContain("No open issues in its areas.\n\n1 other open issue; issue_list shows them.");
      store.createIssue(HUMAN, { title: "A", labels: ["area/dashboard"] });
      store.createIssue(HUMAN, { title: "B", labels: ["area/dashboard"] });
      expect(openWork(store, 1, undefined, ["area/dashboard"])).toContain("- …and 1 older open issues; issue_list shows them all.");
    });
  });

  test("names only the gaps in its areas, those in no area, and the pull requests of its areas", () => {
    withStore((store) => {
      writeSetting(store, HUMAN, "required", { assignees: true });
      const syncer = { kind: "tmb", source: "syncer" } as const;
      const repo = store.mirror.repoId(syncer, ".");
      const mirrored = (title: string, number: number, labels: string[]) =>
        store.mirror.createMirrored(syncer, "issue", { title, labels, state: "open", assignees: [], repo_id: repo, remote: "github.com/o/r", remote_id: `I${number}`, remote_url: `https://github.com/o/r/issues/${number}` });
      mirrored("Mine", 1, ["area/dashboard"]);
      mirrored("Theirs", 2, ["area/cli"]);
      mirrored("Nobody's", 3, ["theme/regression"]);
      const pullRequest = (number: number, labels: string[], closes: number[]) =>
        store.mirror.createMirrored(syncer, "pull_request", { url: `https://github.com/o/r/pull/${number}`, repo_id: repo, remote: "github.com/o/r", remote_id: `P${number}`, state: "open", labels, assignees: [], closes });
      pullRequest(10, ["area/dashboard"], []);
      pullRequest(11, [], [1]);
      pullRequest(12, ["area/cli"], [2]);
      pullRequest(13, [], []);

      const section = missingRequiredSection(store, ["area/dashboard"])(20);
      for (const named of ["issues/1 ", "issues/3 ", "pull/10 ", "pull/11 "]) expect(section).toContain(named);
      for (const left of ["issues/2 ", "pull/12 ", "pull/13 "]) expect(section).not.toContain(left);
      expect(missingRequiredSection(store)(20)).toContain("pull/13 ");
    });
  });
});
