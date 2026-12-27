// The process a push starts for the review marks that waited for it: it tries again while GitHub lacks
// the commit or is out of reach, ends at a refusal, and lets the newest verdict land last. GitHub, the
// clock and the pauses are stand-ins.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PUSHED_MARK_RETRY, sendPushedMarks } from "../../../../../src/engine/tools/handlers/marks.ts";
import type { GhResult } from "../../../../../src/engine/platform/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const COMMIT = "a".repeat(40);
const OTHER = "b".repeat(40);
const SENT: GhResult = { ok: true, stdout: "" };
const failed = (why: string): GhResult => ({ ok: false, why, notFound: false });
const MISSING = failed("gh: No commit found for SHA: aaaa (HTTP 422)");

let project: string;
let store: Store;
let featureId: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-pushed-marks-"));
  git(project, "init", "-q");
  git(project, "remote", "add", "origin", "https://github.com/example/project.git");
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  featureId = store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit: "0".repeat(40) });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

function mark(commitSha: string, state: "success" | "failure", sentAt: string | null = null): string {
  return store.recordReviewMark(PLANNER, { featureId, commitSha, kind: state === "success" ? "pass" : "fail", state, sentAt, description: state });
}
const isSent = (id: string): boolean => store.listReviewMarks().find((each) => each.id === id)!.sentAt !== null;

/** Runs the process on `commits`, each send answered by `answer`; time passes only in the pauses, and by `sendMs` in each send. */
async function run(commits: string[], answer: (nth: number, commit: string) => GhResult, sendMs = 0) {
  let clock = 0;
  const pauses: number[] = [];
  const sent: string[] = [];
  const lines: string[] = [];
  await sendPushedMarks(project, PLANNER, project, commits, {
    log: (line) => lines.push(line),
    now: () => clock,
    pause: async (ms) => void (pauses.push(ms), (clock += ms)),
    send: (_dir, _repo, commit, _context, state) => {
      sent.push(`${commit[0]} ${state}`);
      clock += sendMs;
      return answer(sent.length, commit);
    },
  });
  return { pauses, sent, lines };
}

describe("sending the marks a push's commits waited with", () => {
  const passing = {
    "GitHub lacks the commit": MISSING,
    "a server error": failed("gh: Bad Gateway (HTTP 502)"),
    "a timeout": failed("spawnSync gh ETIMEDOUT"),
    "no network": failed("error connecting to api.github.com"),
    "a rate limit": failed("gh: API rate limit exceeded for user ID 1. (HTTP 403)"),
    "a secondary rate limit": failed("gh: You have exceeded a secondary rate limit (HTTP 429)"),
  };
  for (const [what, answer] of Object.entries(passing)) {
    test(`${what}: it tries again after a pause, and records the mark as sent`, async () => {
      const id = mark(COMMIT, "success");
      const { pauses, sent, lines } = await run([COMMIT], (nth) => (nth === 1 ? answer : SENT));
      expect(sent).toEqual(["a success", "a success"]);
      expect(pauses).toEqual([PUSHED_MARK_RETRY.firstPauseMs]);
      expect(isSent(id)).toBe(true);
      expect(lines).toEqual([`${COMMIT.slice(0, 12)}: its review mark was sent`]);
    });
  }

  test("a commit GitHub never gets: the pauses grow, it gives up at the end, and the mark waits", async () => {
    const id = mark(COMMIT, "success");
    const { pauses, lines } = await run([COMMIT], () => MISSING);
    expect(pauses.length).toBeGreaterThan(2);
    expect(pauses.slice(1, -1).every((ms, i) => ms > pauses[i]!)).toBe(true);
    expect(pauses.reduce((sum, ms) => sum + ms, 0)).toBe(PUSHED_MARK_RETRY.endMs);
    expect(isSent(id)).toBe(false);
    expect(lines).toEqual([expect.stringContaining("not sent (gh: No commit found")]);
  });

  test("the time slow sends take counts towards the end", async () => {
    mark(COMMIT, "success");
    const { sent } = await run([COMMIT], () => failed("spawnSync gh ETIMEDOUT"), PUSHED_MARK_RETRY.endMs);
    expect(sent).toHaveLength(1);
  });

  for (const [status, text] of [[401, "Bad credentials"], [403, "Resource not accessible by personal access token"], [404, "Not Found"]] as const) {
    test(`a ${status} ends it at once, with nothing asked about the next commit`, async () => {
      const ids = [mark(COMMIT, "success"), mark(OTHER, "success")];
      const { pauses, sent, lines } = await run([COMMIT, OTHER], () => failed(`gh: ${text} (HTTP ${status})`));
      expect(sent).toEqual(["a success"]);
      expect(pauses).toEqual([]);
      expect(ids.map(isSent)).toEqual([false, false]);
      expect(lines).toHaveLength(2);
    });
  }

  test("a commit GitHub has is sent once, though another is still missing", async () => {
    mark(COMMIT, "success");
    mark(OTHER, "failure");
    const { sent } = await run([COMMIT, OTHER], (nth) => (nth === 1 ? MISSING : SENT));
    expect(sent).toEqual(["a success", "b failure", "a success"]);
  });

  for (const [what, sentAt] of [["not sent", null], ["sent by its own review", "2026-01-01T00:00:00.000Z"]] as const) {
    test(`a newer verdict recorded during a send, ${what}, lands last`, async () => {
      mark(COMMIT, "success");
      let newer = "";
      const { sent } = await run([COMMIT], (nth) => {
        if (nth === 1) newer = mark(COMMIT, "failure", sentAt);
        return SENT;
      });
      expect(sent).toEqual(["a success", "a failure"]);
      expect(isSent(newer)).toBe(true);
    });
  }

  test("a newer verdict recorded during a send that timed out lands last too, as the older may have reached GitHub", async () => {
    mark(COMMIT, "success");
    const { sent } = await run([COMMIT], (nth) => {
      if (nth > 1) return SENT;
      mark(COMMIT, "failure", "2026-01-01T00:00:00.000Z");
      return failed("spawnSync gh ETIMEDOUT");
    });
    expect(sent).toEqual(["a success", "a failure"]);
  });

  test("a mark another process sent meanwhile is not sent again", async () => {
    mark(COMMIT, "success", "2026-01-01T00:00:00.000Z");
    expect((await run([COMMIT], () => SENT)).sent).toEqual([]);
  });

  test("it ends when the project is gone between two tries", async () => {
    mark(COMMIT, "success");
    const { sent, pauses } = await run([COMMIT], () => {
      rmSync(path.join(project, ".tmb"), { recursive: true, force: true });
      return MISSING;
    });
    expect(sent).toHaveLength(1);
    expect(pauses).toHaveLength(1);
  });
});
