// The syncer against a local remote (trustmybot/tmb#71): syncProject asks through its real
// transport, the user's `gh`, which here is the GitHub stand-in on PATH. The project's origin has
// a GitHub address that git rewrites to a bare repository, so no network is ever reached.
import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { openProjectStore, readSettings, type Store } from "../../../src/engine/index.ts";
import { LISTS, listsSynced, syncProject } from "../../../src/syncer/index.ts";
import { githubStandIn, REMOTE, REMOTE_ACCOUNT } from "../../lib/github-stand-in.ts";
import { tmbProcesses } from "../../lib/tmb-processes.ts";
import { usingStore } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const { scratch, env, git, setUpProject, cleanup } = tmbProcesses("tmb-syncer-local-remote-");
// The syncer runs in this process, so this process's PATH must find the stand-in's gh first.
const pathBefore = process.env.PATH;
const envPath = env.PATH;
let github: ReturnType<typeof githubStandIn>;
let project: string;

afterAll(() => {
  process.env.PATH = pathBefore;
  cleanup();
});

beforeEach(() => {
  // A fresh stand-in for each test: an empty remote, online.
  env.PATH = envPath!;
  github = githubStandIn(scratch, env, git);
  process.env.PATH = env.PATH;
  github.offline(false);
  project = setUpProject("true", undefined, { origin: true });
  github.point(project);
});

function withStore<T>(work: (store: Store) => T): T {
  return usingStore(openProjectStore(project, { create: false }), work);
}

const eventCount = (): number => withStore((store) => store.recentEventKinds(100_000).length);
const heldIssue = (number: number) => withStore((store) => store.mirror.findMirrored("issue", `I_${number}`));
const poll = (now?: Date) => syncProject(project, { force: true, ...(now === undefined ? {} : { now: () => now }) });

describe("the syncer against a local remote", () => {
  test("the first poll copies the remote's open issues in as events by the syncer, and a second with nothing changed is not modified and writes no event", async () => {
    const first = github.openIssue("Mirror the remote", "bring it in");
    const second = github.openIssue("Second");
    github.comment(first, "first words");
    const pullRequest = github.openPullRequest("Mirror", "mirror");

    const [outcome] = await poll();
    expect(outcome).toMatchObject({ ok: true, remote: REMOTE, fullPass: true, changed: true });
    withStore((store) => {
      const issues = store.listIssues().map((summary) => store.getIssue(summary.id)!);
      expect(issues.map((issue) => [issue.title, issue.state, issue.remoteUrl]).sort()).toEqual([
        ["Mirror the remote", "open", `https://github.com/example/project/issues/${first}`],
        ["Second", "open", `https://github.com/example/project/issues/${second}`],
      ]);
      // The pull request in the issues list is mirrored as a pull request, never as an issue.
      expect(store.mirror.findMirrored("pull_request", `PR_${pullRequest}`)).toMatchObject({ url: `https://github.com/example/project/pull/${pullRequest}`, author: REMOTE_ACCOUNT });
      for (const issue of issues) expect(store.history(issue.id).map((event) => event.actor)).toEqual([{ kind: "tmb", source: "syncer", remote: REMOTE_ACCOUNT }]);
      const held = issues.find((issue) => issue.title === "Mirror the remote")!;
      expect(store.listComments(held.id).map((comment) => comment.body)).toEqual(["first words"]);
      // Every list the settings switch on keeps its tag; the batched ask's own row keeps none.
      const lists = store.mirror.syncRows(REMOTE).filter((row) => (LISTS as readonly string[]).includes(row.list));
      expect(lists.map((row) => row.list).sort()).toEqual(listsSynced(readSettings(store), LISTS).sort());
      // `sync.releases` is off by default, so neither of its lists is read.
      expect(lists.filter((row) => ["releases", "tags"].includes(row.list))).toEqual([]);
      expect(lists.every((row) => row.syncedAt !== null && row.lastError === null && row.tag !== null)).toBe(true);
    });

    const before = eventCount();
    const asked = github.log().split("\n").length;
    const [again] = await poll();
    expect(again).toMatchObject({ ok: true, changed: false, fullPass: false, count: { created: 0, updated: 0 } });
    expect(eventCount()).toBe(before);
    // Every list was asked with the tag kept from the first poll.
    const lists = github.log().split("\n").slice(asked - 1).filter((line) => line !== "" && !line.endsWith(" graphql"));
    expect(lists).toHaveLength(5);
    for (const line of lists) expect(line).toContain("If-None-Match: W/");
  });

  test("the batched ask goes to the remote only for what changed: a GraphQL POST for the new pull request and one for its failed checks, then one a poll while no check is known to have passed on it", async () => {
    github.openIssue("Open");
    const pullRequest = github.openPullRequest("Mirror", "mirror");
    await poll();
    const asks = () => github.log().split("\n").filter((line) => line.includes("--method POST") && line.endsWith(" graphql"));
    expect(asks()).toHaveLength(2);
    expect(withStore((store) => store.mirror.findMirrored("pull_request", `PR_${pullRequest}`))).toMatchObject({ closes: "[]", review_decision: null, checks: null });
    // Nothing changed, but a check that starts or finishes would not say so: its result alone is asked for again.
    await poll();
    expect(asks()).toHaveLength(3);
  });

  test("an issue closed on the remote and a new comment come in at the next forced poll", async () => {
    const closing = github.openIssue("To close");
    const talked = github.openIssue("To talk about");
    await poll();
    github.closeIssue(closing);
    github.comment(talked, "a new comment");

    const [outcome] = await poll();
    expect(outcome).toMatchObject({ ok: true, changed: true, fullPass: false, count: { created: 1, updated: 1 } });
    withStore((store) => {
      expect(heldIssue(closing)).toMatchObject({ state: "closed", state_reason: "completed" });
      // The batched ask names the account that closed it on the close's own event.
      expect(store.history(String(heldIssue(closing)!.id)).at(-1)).toMatchObject({ actor: { kind: "tmb", source: "syncer", remote: REMOTE_ACCOUNT }, data: { state: "closed" } });
      expect(store.listComments(String((heldIssue(talked)!.id))).map((comment) => [comment.body, comment.remoteAuthor])).toEqual([["a new comment", REMOTE_ACCOUNT]]);
    });
  });

  test("an item deleted on the remote is marked gone by the full pass, never deleted", async () => {
    const kept = github.openIssue("Kept");
    const deleted = github.openIssue("Deleted");
    await poll();
    github.deleteIssue(deleted);

    // The changed-since read cannot see a deletion: no list says so.
    await poll();
    expect(heldIssue(deleted)).toMatchObject({ remote_gone_at: null });

    // A week on, the full pass reads the lists whole and asks for the missing issue directly.
    const week = new Date(Date.now() + 8 * 24 * 60 * 60_000);
    const [outcome] = await poll(week);
    expect(outcome).toMatchObject({ ok: true, fullPass: true });
    expect(github.log()).toContain(`repos/example/project/issues/${deleted}\n`);
    withStore((store) => {
      expect(store.getIssue(String(heldIssue(deleted)!.id))!.remoteGoneAt).not.toBeNull();
      expect(store.getIssue(String(heldIssue(kept)!.id))!.remoteGoneAt).toBeNull();
      expect(store.listIssues()).toHaveLength(2);
    });
  });

  test("with no network the poll records its error in the sync state, changes no issue and does not throw", async () => {
    const number = github.openIssue("Before the network went");
    await poll();
    github.closeIssue(number);
    github.offline(true);
    const before = eventCount();

    const outcomes = await poll();
    expect(outcomes).toEqual([{ repo: ".", remote: REMOTE, ok: false, cannot: "no_network", why: expect.stringContaining("error connecting to api.github.com") }]);
    expect(eventCount()).toBe(before);
    expect(heldIssue(number)).toMatchObject({ state: "open" });
    withStore((store) => {
      // The lists' rows; the batched ask's own row is not reached by a poll whose lists fail.
      const rows = store.mirror.syncRows(REMOTE).filter((row) => (LISTS as readonly string[]).includes(row.list));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.lastError).toStartWith("no_network: error connecting to api.github.com");
    });

    // Back online, the next poll brings in what it missed and clears the error.
    github.offline(false);
    const [outcome] = await poll();
    expect(outcome).toMatchObject({ ok: true });
    expect(heldIssue(number)).toMatchObject({ state: "closed" });
    withStore((store) => expect(store.mirror.syncRows(REMOTE).every((row) => row.lastError === null)).toBe(true));
  });
});
