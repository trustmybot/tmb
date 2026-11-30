// Shared setup for the syncer tests: a fresh project per test, recorded `gh` answers and made-up remote changes. No network.
import { afterEach, beforeEach } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProjectStore, type Store } from "../../../src/engine/index.ts";
import { type Answer, type Ask, type Changes, type Request } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";

export const REMOTE = "github.com/trustmybot/tmb";
export const recorded = (name: string): string => readFileSync(join(import.meta.dir, "fixtures", `${name}.txt`), "utf8");
export const onePage = (raw: string): string => raw.replace(/^Link:.*\r\n/m, "");

export let dir: string;

export function withStore<T>(work: (store: Store) => T): T {
  const opened = openProjectStore(dir, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return work(opened.store);
  } finally {
    opened.store.close();
  }
}

export const eventCount = (): number => withStore((store) => store.recentEventKinds(10_000).length);

/** Answers each request from the first recording whose key its path contains, and counts the asks. */
export function recordedAsk(answers: [string, string | Answer][]): { ask: Ask; asked: Request[] } {
  const asked: Request[] = [];
  const ask: Ask = async (request) => {
    asked.push(request);
    const found = answers.find(([key]) => request.path.includes(key));
    if (found === undefined) throw new Error(`no recording for ${request.path}`);
    return typeof found[1] === "string" ? readGhOutput(found[1], "") : found[1];
  };
  return { ask, asked };
}

export const everyList = (): [string, string][] => [
  ["/issues/comments", onePage(recorded("comments"))],
  ["/pulls/comments", recorded("review")],
  ["/issues?", onePage(recorded("issues"))],
  ["/pulls?", onePage(recorded("pulls"))],
  ["/milestones", onePage(recorded("ms"))],
];

/** Every list answers "not modified", as the remote does for a tag when nothing changed. */
export const nothingChanged = (): [string, string][] => [["repos/", recorded("not-modified")]];

export const item = (remoteId: string, url: string, at = "2026-11-26T00:00:00Z") => ({ remote: REMOTE, remoteId, remoteUpdatedAt: at, gone: false, url, author: "octocat", createdAt: at });

export function changes(overrides: Partial<Changes> = {}): Changes {
  return {
    milestones: [{ ...item("M1", "https://github.com/trustmybot/tmb/milestone/1"), number: 1, title: "Level 1", description: "", state: "open" }],
    issues: [
      {
        ...item("I1", "https://github.com/trustmybot/tmb/issues/1"),
        number: 1,
        title: "Mirror the remote",
        body: "bring it in",
        state: "open",
        stateReason: null,
        type: "Feature",
        labels: ["type/feature"],
        assignees: ["octocat"],
        milestoneRemoteId: "M1",
      },
    ],
    comments: [
      { ...item("C1", "https://github.com/trustmybot/tmb/issues/1#issuecomment-1"), body: "first words", on: { kind: "issue", number: 1 }, review: false },
      { ...item("C2", "https://github.com/trustmybot/tmb/pull/2#issuecomment-2"), body: "on a pull request", on: { kind: "pull_request", number: 2 }, review: false },
    ],
    pullRequests: [
      {
        ...item("P2", "https://github.com/trustmybot/tmb/pull/2"),
        number: 2,
        title: "Mirror",
        body: "",
        state: "open",
        draft: false,
        headCommit: "abc1234",
        baseRemote: REMOTE,
        headRemote: REMOTE,
        baseBranch: "dev",
        headBranch: "feat/mirror",
        labels: [],
        assignees: [],
        milestoneRemoteId: null,
      },
    ],
    ...overrides,
  };
}

/** Registers the per-test setup and cleanup in the calling test file. */
export function setUpEachTest(): void {
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "tmb-sync-"));
    spawnSync("git", ["init", "-q", dir]);
    spawnSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]);
    const opened = openProjectStore(dir, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}
