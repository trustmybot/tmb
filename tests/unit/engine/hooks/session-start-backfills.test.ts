// What a session start tells of the backfills: each kind that owes something, with its cost and its command, and that
// the Human is asked first; nothing after their no until more is owed.
import { spawnSync } from "node:child_process";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { BACKFILLS_HEADING, declineBackfill, keepBackfill, runningName, writeSetting } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { context, HUMAN, onboarded, setUpEachTest, type Shared, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);
const shared: Shared = { project: "" };
setUpEachTest(shared);

const REMOTE = "github.com/trustmybot/tmb";
const owes = (store: Store, owed: number, everyAuthor = false) => keepBackfill(store, REMOTE, "github-fields", { owed, requests: Math.ceil(owed / 100), what: "the size of held pull requests", everyAuthor });
const started = (use: (store: Store) => void): string => {
  withStore(use);
  return context();
};
function project(): void {
  spawnSync("git", ["init", "-q", shared.project]);
  spawnSync("git", ["-C", shared.project, "remote", "add", "origin", `https://${REMOTE}.git`]);
  withStore(onboarded);
}

describe("the session start", () => {
  test("names the kind, its count, its cost and its command, and that the Human is asked first, at each start", () => {
    project();
    const told = started((store) => owes(store, 120));
    expect(told).toContain("Ask the Human first, and never run one unasked");
    const line = `- \`${runningName()} sync backfill github-fields\`: 120 items written by the user's account, 2 requests to the remote. It reads the size of held pull requests.`;
    expect(told.split("\n")).toContain(line);
    expect(context().split("\n")).toContain(line);
  });

  test("names each kind that owes something by its own command", () => {
    project();
    const told = started((store) => {
      owes(store, 120);
      keepBackfill(store, REMOTE, "list-fields", { owed: 531, requests: 6, what: "the description of held pull requests", everyAuthor: false });
    });
    expect(told.split("\n")).toContain(`- \`${runningName()} sync backfill list-fields\`: 531 items written by the user's account, 6 requests to the remote. It reads the description of held pull requests.`);
    expect(told).toContain("sync backfill github-fields");
  });

  test("says nothing once nothing is owed, after a no until the count grows, or with sync off", () => {
    project();
    expect(started((store) => owes(store, 0))).not.toContain(BACKFILLS_HEADING);
    expect(started((store) => (owes(store, 5), declineBackfill(store, REMOTE, "github-fields")))).not.toContain(BACKFILLS_HEADING);
    expect(started((store) => owes(store, 3))).not.toContain(BACKFILLS_HEADING);
    expect(started((store) => owes(store, 4))).toContain(BACKFILLS_HEADING);
    expect(started((store) => writeSetting(store, HUMAN, "sync", { issues: { enabled: false }, pull_requests: { enabled: false }, milestones: { enabled: false }, labels: { enabled: false } }))).not.toContain(BACKFILLS_HEADING);
  });

  test("names the repo's folder in a workspace, and says when the count holds everyone's items", () => {
    withStore((store) => {
      onboarded(store);
      writeSetting(store, HUMAN, "repos", { api: { base_branch: "dev" } });
    });
    spawnSync("git", ["init", "-q", `${shared.project}/api`]);
    spawnSync("git", ["-C", `${shared.project}/api`, "remote", "add", "origin", `https://${REMOTE}.git`]);
    const lines = started((store) => owes(store, 1, true)).split("\n").filter((line) => line.includes("sync backfill"));
    expect(lines).toEqual([expect.stringContaining("in the folder api: 1 item written by anyone")]);
  });
});

test("in a workspace, only a repo that syncs has its backfills told (trustmybot/tmb#1048)", () => {
  withStore(onboarded);
  for (const name of ["web", "api"]) {
    spawnSync("git", ["init", "-q", `${shared.project}/${name}`]);
    spawnSync("git", ["-C", `${shared.project}/${name}`, "remote", "add", "origin", `https://github.com/trustmybot/${name}.git`]);
  }
  const folders = (web: boolean, api?: boolean): string[] => {
    const own = (enabled?: boolean) => ({ base_branch: "dev", ...(enabled === undefined ? {} : { sync: { enabled } }) });
    const told = started((store) => {
      for (const name of ["web", "api"]) keepBackfill(store, `github.com/trustmybot/${name}`, "github-fields", { owed: 1, requests: 1, what: "sizes", everyAuthor: false });
      writeSetting(store, HUMAN, "repos", { web: own(web), api: own(api) });
    });
    return [...told.matchAll(/in the folder (\w+)/g)].map(([, folder]) => folder!);
  };
  expect(folders(false)).toEqual(["api"]);
  withStore((store) => writeSetting(store, HUMAN, "sync", { enabled: false }));
  expect(folders(true)).toEqual(["web"]);
});
