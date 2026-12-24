// Which tool calls ask for an issue the record lacks, before they run: the remote reader here is a
// stand-in that writes the row by hand, so no remote and no sync.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { type Actor, runTool, type Store } from "../../../../../src/engine/index.ts";
import type { OperationContext } from "../../../../../src/engine/tools/handlers/common.ts";
import { openRecord, type TestRecord } from "../../../../lib/record.ts";
import { SYNC_OFF } from "../../../../lib/values.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
const REF = "trustmybot/tmb#7";
const START = { issue_id: REF, kind: "code", intent: "do it", files: ["a"], criteria: ["c"] };

type Reader = NonNullable<OperationContext["readRemoteIssue"]>;
type Lookup = Parameters<Reader>[1];

let record: TestRecord;
let store: Store;
let asked: Lookup[];

beforeEach(() => {
  record = openRecord();
  store = record.store;
  asked = [];
  spawnSync("git", ["init", "-q", record.dir]);
  spawnSync("git", ["-C", record.dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]);
});
afterEach(() => record.close());

/** Brings in the issue asked for, or answers `why` and brings none. */
const reader = (why: string | null = null): Reader => async (into, lookup) => {
  asked.push(lookup);
  if (why === null) {
    into.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: `issue ${lookup.number}`, body: "", state: "open", repo_id: into.mirror.repoId({ kind: "tmb", source: "syncer" }, "."), remote: "github.com/trustmybot/tmb", remote_id: `I_${lookup.number}`, remote_url: `https://github.com/trustmybot/tmb/issues/${lookup.number}` });
  }
  return why;
};

const call = (name: string, input: Record<string, unknown>, actor: Actor = PLANNER, readRemoteIssue: Reader = reader()): Promise<any> =>
  runTool(name, store, actor, input, { projectDir: record.dir, readRemoteIssue }) as Promise<any>;

describe("a tool given a reference the record lacks", () => {
  test("issue_get asks for that issue of the repo's issue remote, the open ones only by default", async () => {
    expect((await call("issue_get", { id: REF })).issue.title).toBe("issue 7");
    expect(asked).toEqual([expect.objectContaining({ number: 7, openOnly: true, remote: { host: "github.com", owner: "trustmybot", name: "tmb" } })]);
  });

  test("issue_note, issue_history, issue_update and a link's target work at once", async () => {
    expect((await call("issue_note", { issue_id: REF, body: "n", kind: "note" })).body).toBe("n");
    expect((await call("issue_history", { id: "trustmybot/tmb#8" })).length).toBeGreaterThan(0);
    const updated = await call("issue_update", { id: "TrustMyBot/TMB#9", link: [{ kind: "blocked_by", target: "trustmybot/tmb#10" }] });
    expect(updated.changed).toEqual(["links"]);
  });

  test("task_start finds the issue, and refuses only for what comes after it", async () => {
    await expect(call("task_start", START)).rejects.toThrow(/strategy|base branch|commit/);
    expect(store.mirror.issuesNumbered(7)).toHaveLength(1);
  });

  test("an issue the reader does not bring in is refused with the reader's reason", async () => {
    await expect(call("issue_get", { id: REF }, PLANNER, reader("the remote has no issue of that number."))).rejects.toThrow(/no issue trustmybot\/tmb#7 in the record.*has no issue of that number/);
  });
});

describe("nothing is asked", () => {
  async function refused(name: string, input: Record<string, unknown>, actor: Actor = PLANNER): Promise<void> {
    await expect(call(name, input, actor)).rejects.toThrow();
    expect(asked).toEqual([]);
  }

  test("for a call the role may not make", () => refused("task_start", START, WORKER));
  test("for a call its input refuses", async () => {
    await refused("issue_note", { issue_id: REF, body: " ", kind: "note" });
    await refused("issue_update", { id: REF });
    await refused("task_start", { issue_id: REF });
  });
  test("for a bare number or another repository", async () => {
    await refused("issue_get", { id: "#7" });
    await refused("issue_get", { id: "other/repo#7" });
  });
  test("for a call another of whose references cannot be found", async () => {
    await refused("issue_update", { id: "other/repo#1", link: [{ kind: "parent", target: REF }] });
    await refused("issue_update", { id: "01MAFRKW5C5WWXB5EFPFRBRA5Y", link: [{ kind: "parent", target: REF }] });
  });
  test("with issue sync off", async () => {
    record.set("sync", SYNC_OFF);
    await refused("issue_get", { id: REF });
  });
  test("with issues off, pull requests still synced", async () => {
    record.set("sync", { issues: { enabled: false } });
    await refused("issue_get", { id: REF });
  });
});

test("in a workspace, only a repo that syncs issues is asked, by its own state (trustmybot/tmb#1048)", async () => {
  for (const name of ["web", "api"]) {
    spawnSync("git", ["init", "-q", `${record.dir}/${name}`]);
    spawnSync("git", ["-C", `${record.dir}/${name}`, "remote", "add", "origin", `https://github.com/trustmybot/${name}.git`]);
  }
  const repos = (web: Record<string, unknown>) => record.set("repos", { web: { base_branch: "main", sync: web }, api: { base_branch: "main" } });
  repos({ issues: { state: "all" } });
  for (const name of ["web", "api"]) await call("issue_get", { id: `trustmybot/${name}#7` }).catch(() => undefined);
  expect(asked.map(({ repo, openOnly }) => [repo.path, openOnly])).toEqual([["web", false], ["api", true]]);
  asked = [];
  repos({ enabled: false });
  await expect(call("issue_get", { id: "trustmybot/web#9" })).rejects.toThrow();
  expect(asked).toEqual([]);
  record.set("sync", SYNC_OFF);
  repos({ enabled: true, issues: { enabled: true } });
  await call("issue_get", { id: "trustmybot/web#9" }).catch(() => undefined);
  expect(asked.map(({ repo }) => repo.path)).toEqual(["web"]);
});

test("in a workspace, an issue of a remote several repos share is asked for by the sync of the one that decides", async () => {
  for (const name of ["web", "api"]) {
    spawnSync("git", ["init", "-q", `${record.dir}/${name}`]);
    spawnSync("git", ["-C", `${record.dir}/${name}`, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]);
  }
  const repos = (api: Record<string, unknown>) => record.set("repos", { web: { base_branch: "main", sync: { issues: { state: "all" } } }, api: { base_branch: "main", sync: api } });
  repos({ issues: { enabled: false } });
  await expect(call("issue_get", { id: REF })).rejects.toThrow();
  expect(asked).toEqual([]);
  repos({ enabled: false });
  await call("issue_get", { id: REF });
  expect(asked.map(({ repo, openOnly }) => [repo.path, openOnly])).toEqual([["web", false]]);
});
