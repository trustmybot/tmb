// What failed inside a failed check (trustmybot/tmb#897): the names in a job's log or a code scan's
// annotations, and the asks for them, which lose no failure and cost no other part of a poll. No network.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NewFailedCheck } from "../../../src/engine/index.ts";
import { type Answer, type Ask, foldPullRequest, keepRemoteLists, keptRemoteLists, type Request, syncProject } from "../../../src/syncer/index.ts";
import { FAILED_CHECKS_ROW } from "../../../src/syncer/failed-checks.ts";
import { askFailures, failedTestsIn, FAILURES_ASKS_MAX, FAILURES_ROW } from "../../../src/syncer/failures.ts";
import { jobLogPath } from "../../../src/syncer/github.ts";
import { askThroughGh, ghArgs, saysUpdateGh } from "../../../src/syncer/transport.ts";
import { annotationsAnswer, asksAnnotations, dir, eventCount, failedChecksAnswer, graphqlStandIn, openedStore, pollGivenUp, pullRequestNode, recordedAsk, REMOTE, setUpEachTest, withStore } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const REPO = { host: "github.com", owner: "trustmybot", name: "tmb" };
const SYNCER = { kind: "tmb", source: "syncer" } as const;
const NOW = new Date("2026-12-22T00:00:00Z");
const OUTSIDE_ANY_TEST = "(outside any test)";
const TIMEOUTS = "test timeouts > every test file sets its default timeout to 30 seconds";

// Lines of tmb's own logs: a byte order mark first, a time on most lines, colour codes on some, each failure twice.
const BUN_LOG = [
  "\uFEFF2026-11-30T20:09:09.0827207Z Current runner version: '2.338.2'",
  "2026-11-30T20:09:12.7409616Z \u001B[36;1mbun install --frozen-lockfile\u001B[0m",
  "      at <anonymous> (/home/runner/work/tmb/tmb/tests/lint/timeouts.test.ts:29:5)",
  `2026-11-30T20:14:26.6200122Z (fail) ${TIMEOUTS} [58.93ms]`,
  "2026-11-30T20:14:27.1420707Z (pass) tmb init, then tmb onboard > onboard refuses a review mode that does not exist, and writes nothing [108.60ms]",
  "2026-11-30T20:20:49.8560220Z 2 tests failed:",
  `2026-11-30T20:20:49.8560580Z (fail) ${TIMEOUTS} [58.93ms]`,
  "2026-11-30T20:20:49.8560590Z \u001B[31m(fail)\u001B[0m \u001B[1ma name with [brackets]\u001B[0m \u001B[2m[1.50s]\u001B[0m\r",
  "2026-11-30T20:20:49.8560600Z (fail) (unnamed) [3.54ms]",
  "2026-11-30T20:20:49.8560610Z   | (fail) quoted in a test's own code [1.00ms]",
].join("\n");
const RUST_LOG = [
  "2026-12-20T10:46:30.0086484Z test graph::tests::tags_are_removed ... ok",
  "2026-12-20T10:46:30.0305821Z test graph::tests::paths_are_named_once ... FAILED",
  "2026-12-20T10:46:30.3392954Z test result: FAILED. 36 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.40s",
].join("\n");

const answered = (status: number, body: string, headers: Record<string, string> = {}): Answer => ({ sent: true, status, headers, body });
const log = (body: string) => answered(200, body);
const graphql = (body: unknown) => answered(200, JSON.stringify(body));
const job = (id: number | string) => `https://github.com/trustmybot/tmb/actions/runs/7/job/${id}`;
const jobOf = (request: Request) => /\/jobs\/(\d+)\/logs$/.exec(request.path)?.[1];

/** Failed checks on pull request `number`; the first ended last, so it is asked for first. */
function failed(checks: Partial<NewFailedCheck>[], number = 2): void {
  withStore((store) => {
    const url = `https://github.com/trustmybot/tmb/pull/${number}`;
    const id = store.mirror.pullRequestAt(url)?.id ?? store.mirror.createMirrored(SYNCER, "pull_request", { url, repo_id: store.mirror.repoId(SYNCER, "."), state: "open", remote: REMOTE, remote_id: `P${number}` });
    store.recordFailedChecks(SYNCER, id, checks.map((check, index) => ({ remoteId: `CR${number}-${index}`, name: "test", headCommit: "aaa1111", conclusion: "failure", endedAt: new Date(NOW.getTime() - index * 60_000).toISOString(), url: null, ...check })));
  });
}
const jobs = (...ids: number[]) => ids.map((id) => ({ remoteId: `CR${id}`, url: job(id) }));
const names = () => withStore((store) => Object.fromEntries(store.failedChecks.pageFailedChecks({ limit: 100, offset: 0 }).checks.map((check) => [check.remoteId, check.failures])));
const row = () => withStore((store) => store.mirror.syncRows(REMOTE).find((each) => each.list === FAILURES_ROW));

/** Runs the ask alone and returns what it asked for: a job's id, or a check run's node id. */
async function run(answer: (request: Request) => Answer | Promise<Answer>, options: { pullRequest?: string; now?: Date } = {}): Promise<string[]> {
  const asked: string[] = [];
  const store = openedStore();
  await askFailures({
    store,
    repo: REPO,
    ask: async (request) => {
      asked.push(jobOf(request) ?? String(request.graphql?.variables.id));
      return answer(request);
    },
    clock: () => options.now ?? NOW,
    pullRequest: options.pullRequest,
  });
  return asked;
}

describe("the names in a log", () => {
  test("Bun's failed tests, each once, without their time, the line's time or colour codes; Rust's by their path", () => {
    expect(failedTestsIn(BUN_LOG)).toEqual([OUTSIDE_ANY_TEST, TIMEOUTS, "a name with [brackets]"]);
    expect(failedTestsIn(RUST_LOG)).toEqual(["graph::tests::paths_are_named_once"]);
  });

  test("none in a log with neither, and at most a hundred of three hundred characters, the first ones", () => {
    expect(failedTestsIn("2026-12-20T10:46:30.0086484Z ##[error]Process completed with exit code 1.\n")).toEqual([]);
    const many = failedTestsIn(Array.from({ length: 101 }, (_, index) => `(fail) ${index} ${"é".repeat(400)} [1.00ms]`).join("\n"));
    expect(many).toHaveLength(100);
    expect(many[0]).toStartWith("0 é");
    expect(Array.from(many[0]!)).toHaveLength(300);
  });

  test.each([
    ["an error while the file loads", `throw new Error("boom");`, "# Unhandled error between tests"],
    ["a hook at the top of the file", `beforeAll(() => { throw new Error("boom"); });`, "(fail) (unnamed) ["],
  ])("the installed Bun's words for %s give the one entry for a failure outside any test, beside the failed test's name", (_, failing, printed) => {
    const files = mkdtempSync(join(tmpdir(), "tmb-bun-log-"));
    try {
      writeFileSync(join(files, "outside.test.ts"), `import { beforeAll, test } from "bun:test";\n${failing}\ntest("never runs", () => {});\n`);
      writeFileSync(join(files, "named.test.ts"), `import { test } from "bun:test";\ntest("known", () => { throw new Error("boom"); });\n`);
      const env = { ...process.env, NO_COLOR: "1", FORCE_COLOR: undefined };
      const { stderr } = Bun.spawnSync([process.execPath, "test", "./named.test.ts", "./outside.test.ts"], { cwd: files, env });
      const printedLog = stderr.toString();
      expect(printedLog.split("\n")).toContainEqual(expect.stringMatching(new RegExp(`^${RegExp.escape(printed)}`)));
      expect(failedTestsIn(printedLog)).toEqual([OUTSIDE_ANY_TEST, "known"]);
    } finally {
      rmSync(files, { recursive: true, force: true });
    }
  });

  test("a failure outside any test is one entry however often it is printed, is read through times and colours, and is kept when the log holds more names than are kept", () => {
    const between = "2026-11-30T20:14:26.6200122Z \u001B[1m\u001B[2m#\u001B[0m \u001B[31m\u001B[1mUnhandled error\u001B[0m\u001B[2m between tests\u001B[0m\r";
    expect(failedTestsIn([between, "(fail) (unnamed) [0.15ms]", between].join("\n"))).toEqual([OUTSIDE_ANY_TEST]);
    expect(failedTestsIn("12 | # Unhandled error between tests")).toEqual([]);
    const all = Array.from({ length: 101 }, (_, index) => `test ${index}`);
    const kept = failedTestsIn([...all.map((name) => `(fail) ${name} [1.00ms]`), between].join("\n"));
    expect(kept).toEqual([OUTSIDE_ANY_TEST, ...all.slice(0, 99)]);
  });
});

test("only a link of exactly a job's form in the poll's own repo gives a log to ask for", () => {
  expect(jobLogPath(job(12), REPO)).toBe("repos/trustmybot/tmb/actions/jobs/12/logs");
  expect(jobLogPath("https://GitHub.com/TrustMyBot/TMB/actions/runs/7/job/12", REPO)).toBe("repos/trustmybot/tmb/actions/jobs/12/logs");
  for (const url of [
    null,
    "https://github.com/other/tmb/actions/runs/7/job/12",
    "https://github.com/trustmybot/other/actions/runs/7/job/12",
    "https://evil.example/trustmybot/tmb/actions/runs/7/job/12",
    "https://github.com@evil.example/trustmybot/tmb/actions/runs/7/job/12",
    "http://github.com/trustmybot/tmb/actions/runs/7/job/12",
    "https://evil.example/?https://github.com/trustmybot/tmb/actions/runs/7/job/12",
    `${job(12)}?pr=1`,
    `${job(12)}/../../../../secrets`,
    `${job(12)}\n`,
    job("12x"),
    "https://github.com/trustmybot/tmb/runs/12",
  ]) expect(jobLogPath(url, REPO)).toBeNull();
});

describe("what is asked and kept", () => {
  test("a job's log gives its tests, a code scan's annotations the titles of its failures; a commit status names none and is not asked", async () => {
    failed([...jobs(1), { remoteId: "SCAN", name: "CodeQL", url: "https://github.com/trustmybot/tmb/runs/9" }, { remoteId: "ELSEWHERE", url: "https://github.com/other/repo/actions/runs/7/job/3" }, { remoteId: "SC", failures: [] }]);
    const requests: Request[] = [];
    const asked = await run((request) => {
      requests.push(request);
      if (jobOf(request) !== undefined) return log(BUN_LOG);
      return request.graphql!.variables.id === "SCAN" ? annotationsAnswer(["SQL\ninjection", "FAILURE"], ["Unused variable", "WARNING"], [null, "FAILURE"], ["SQL injection", "FAILURE"]) : annotationsAnswer();
    });
    expect(asked).toEqual(["1", "SCAN", "ELSEWHERE"]);
    expect(requests[0]).toEqual({ host: "github.com", path: "repos/trustmybot/tmb/actions/jobs/1/logs", log: true });
    expect(names()).toEqual({ CR1: [OUTSIDE_ANY_TEST, TIMEOUTS, "a name with [brackets]"], SCAN: ["SQL injection"], ELSEWHERE: [], SC: [] });
    expect(row()).toMatchObject({ resume: null, lastError: null, waitUntil: null });
    expect(await run(() => log(""))).toEqual([]);
  });

  test("one that can no longer be read is read as naming none: a log gone or refused, a check run gone", async () => {
    failed([{ ...jobs(404)[0]!, endedAt: "2026-12-21T23:00:00Z" }, ...jobs(410, 403), { remoteId: "GONE" }, { remoteId: "REFUSED" }]);
    await run((request) => (jobOf(request) !== undefined ? answered(Number(jobOf(request)), '{"message":"Not here"}') : graphql({ data: { node: null }, errors: [{ type: request.graphql!.variables.id === "GONE" ? "NOT_FOUND" : "FORBIDDEN", message: "no" }] })));
    expect(names()).toEqual({ CR404: [], CR410: [], CR403: [], GONE: [], REFUSED: [] });
    expect(row()!.lastError).toBeNull();
  });

  test("a log not found is asked for again while its check ended under an hour ago, then read as naming none; with no end time, at once", async () => {
    failed([{ ...jobs(1)[0]!, endedAt: "2026-12-21T23:00:01Z" }, { ...jobs(2)[0]!, endedAt: null }, { ...jobs(3)[0]!, endedAt: "2026-12-21T23:00:00.500Z" }]);
    const missing = () => answered(404, '{"message":"Not Found"}');
    await run(missing);
    expect(names()).toEqual({ CR1: null, CR2: [], CR3: null });
    expect(row()!.waitUntil).toBeNull();
    await run((request) => (jobOf(request) === "1" ? log(RUST_LOG) : missing()), { now: new Date("2026-12-22T00:00:01Z") });
    expect(names()).toEqual({ CR1: ["graph::tests::paths_are_named_once"], CR2: [], CR3: [] });
  });

  test("the newest are asked first, at most ten a poll; a listener's event asks for its own pull request's alone", async () => {
    failed(jobs(...Array.from({ length: FAILURES_ASKS_MAX + 2 }, (_, index) => index + 1)));
    failed(jobs(90).map((each) => ({ ...each, headCommit: "bbb2222" })), 3);
    expect(await run(() => log(RUST_LOG), { pullRequest: "P3" })).toEqual(["90"]);
    expect(await run(() => log(RUST_LOG))).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    expect(await run(() => log(RUST_LOG))).toEqual(["11", "12"]);
  });
});

describe("an ask that gives no names", () => {
  test("a 5xx, an ask that throws, a partial answer and a log with no text leave them unread, cost the others nothing and are asked again last", async () => {
    failed([...jobs(1, 2, 3), { remoteId: "SCAN" }, ...jobs(4)]);
    const bad = (request: Request): Answer => {
      if (jobOf(request) === "1") return answered(502, "Bad Gateway");
      if (jobOf(request) === "2") throw new Error("broken");
      if (jobOf(request) === "3") return log("");
      if (jobOf(request) === undefined) return graphql({ data: { node: { annotations: null } }, errors: [{ message: "timed out" }] });
      return log(RUST_LOG);
    };
    expect(await run(bad)).toEqual(["1", "2", "3", "SCAN", "4"]);
    expect(names()).toEqual({ CR1: null, CR2: null, CR3: null, SCAN: null, CR4: ["graph::tests::paths_are_named_once"] });
    expect(row()!.lastError).toContain("failed: what failed in a check: the remote answered 502");
    failed([{ ...jobs(5)[0]!, endedAt: "2020-01-01T00:00:00Z" }]);
    expect(await run((request) => (jobOf(request) === "5" ? log(RUST_LOG) : annotationsAnswer()))).toEqual(["5", "1", "2", "3", "SCAN"]);
  });

  test("more that always err than one poll asks about do not keep a newer or an older one from its turn", async () => {
    const erring = Array.from({ length: FAILURES_ASKS_MAX }, (_, index) => index + 1);
    failed(jobs(...erring, 50));
    const answer = (request: Request) => (jobOf(request) === "50" ? log(RUST_LOG) : answered(500, ""));
    expect(await run(answer)).not.toContain("50");
    expect((await run(answer))[0]).toBe("50");
    expect(names().CR50).toEqual(["graph::tests::paths_are_named_once"]);
  });

  test("a wait is kept, stops the rest and every later ask until it ends; one on another row stops this ask", async () => {
    failed(jobs(1, 2));
    expect(await run(() => answered(403, '{"message":"secondary rate limit"}'))).toEqual(["1"]);
    expect(row()!.waitUntil).toBe("2026-12-22T00:01:00.000Z");
    expect(await run(() => log(RUST_LOG))).toEqual([]);
    const later = new Date("2026-12-22T00:02:00Z");
    withStore((store) => store.mirror.putSyncRow({ ...row()!, list: FAILED_CHECKS_ROW, waitUntil: "2026-12-22T00:03:00.000Z" }));
    expect(await run(() => log(RUST_LOG), { now: later })).toEqual([]);
    expect(await run(() => log(RUST_LOG), { now: new Date("2026-12-22T00:04:00Z") })).toEqual(["2", "1"]);
    expect(row()).toMatchObject({ waitUntil: null, lastError: null });
    failed([{ remoteId: "SCAN" }]);
    await run(() => graphql({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] }), { now: new Date("2026-12-22T00:10:00Z") });
    expect([names().SCAN, row()!.waitUntil]).toEqual([null, "2026-12-22T00:11:00.000Z"]);
  });

  test("with no network the asking stops at once", async () => {
    failed(jobs(1, 2));
    expect(await run(() => ({ sent: false, why: "no_network", said: "dial tcp" }))).toEqual(["1"]);
    expect(names()).toEqual({ CR1: null, CR2: null });
  });

  test("an error that names the log's signed address keeps none of its query", async () => {
    failed(jobs(1));
    await run(() => ({ sent: false, why: "failed", said: 'Get "https://logs.example/job-logs.txt?sig=secret&se=1": refused' }));
    expect(row()!.lastError).toContain('"https://logs.example/job-logs.txt": refused');
    expect(row()!.lastError).not.toContain("secret");
  });
});

describe("a log through gh", () => {
  const LOG: Request = { host: "github.com", path: "repos/a/b/actions/jobs/1/logs", log: true };
  /** Runs `use` with a stand-in gh, this shell, and its folder, where the script can write. */
  async function withGh<T>(script: string, use: (bin: string) => Promise<T>): Promise<T> {
    const bin = mkdtempSync(join(tmpdir(), "tmb-gh-"));
    writeFileSync(join(bin, "gh"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(bin, "gh"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      return await use(bin);
    } finally {
      process.env.PATH = path;
      rmSync(bin, { recursive: true, force: true });
    }
  }
  const through = (script: string, request = LOG): Promise<Answer> => withGh(script, (bin) => askThroughGh(bin)(request));
  /** A gh that notes each call in `calls`, then goes on with `script`. */
  const noting = (script: string): string => `echo "$*" >> "$(dirname "$0")/calls"\n${script}`;
  /** A gh older than 2.97: it refuses the flag in gh's words, usage text included, and answers with `script` without it. */
  const olderGh = (script: string): string =>
    noting(`case "$*" in *--allow-escape-sequences*)\nprintf 'unknown flag: --allow-escape-sequences\\n\\nUsage:  gh api <endpoint> [flags]\\n\\nFlags:\\n  -H, --header key:value   Add a HTTP request header, such as one with GH_TOKEN\\n' >&2\nexit 1;;\nesac\n${script}`);
  const flagsAsked = (bin: string): boolean[] => readFileSync(join(bin, "calls"), "utf8").trim().split("\n").map((call) => call.includes("--allow-escape-sequences"));
  const HEADERS = "printf 'HTTP/1.1 200 OK\\r\\nContent-Type: text/plain\\r\\n\\r\\n'";

  test("only a log's ask passes the flag", () => {
    expect(ghArgs({ host: "github.com", path: "p", log: true })).toEqual(["api", "--include", "--hostname", "github.com", "--method", "GET", "--allow-escape-sequences", "p"]);
    expect(ghArgs({ host: "github.com", path: "p" })).not.toContain("--allow-escape-sequences");
  });

  test("a body held back or cut short is no answer, though its 200 was printed; a whole one and a refusal are", async () => {
    const held = await through(`${HEADERS}\necho 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' >&2\nexit 1`);
    expect(held).toEqual({ sent: false, why: "failed", said: expect.stringContaining("terminal escape sequences") });
    expect(await through(`${HEADERS}\necho '(fail) a [1.00ms]'\necho 'unexpected EOF' >&2\nexit 1`)).toMatchObject({ sent: false });
    expect(await through(`${HEADERS}\necho '(fail) a [1.00ms]'`)).toMatchObject({ sent: true, status: 200, body: "(fail) a [1.00ms]\n" });
    expect(await through("printf 'HTTP/2.0 404 Not Found\\r\\n\\r\\n{}'\nexit 1")).toMatchObject({ sent: true, status: 404 });
    // GraphQL's errors exit 1 as well, with a whole body.
    expect(await through(`${HEADERS}\necho '{}'\nexit 1`, { host: "github.com", path: "graphql", graphql: { query: "", variables: {} } })).toMatchObject({ sent: true, status: 200 });
  });

  test("a gh that knows the flag is asked once, with it, whatever it answers", async () => {
    for (const script of [`${HEADERS}\necho '(fail) a [1.00ms]'`, `${HEADERS}\necho 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' >&2\nexit 1`, "echo 'some refusal' >&2\nexit 1"])
      expect(await withGh(noting(script), async (bin) => (await askThroughGh(bin)(LOG), flagsAsked(bin)))).toEqual([true]);
  });

  test("an older gh is asked again without the flag, and every failed test's name is read; the flag is tried once", async () => {
    failed(jobs(1, 2, 3));
    const coloured = `${HEADERS}\nprintf '\\033[31m(fail)\\033[0m a name \\033[2m[1.50s]\\033[0m\\n'`;
    await withGh(olderGh(coloured), async (bin) => {
      const ask = askThroughGh(bin);
      expect(await run(ask)).toEqual(["1", "2", "3"]);
      expect(flagsAsked(bin)).toEqual([true, false, false, false]);
      expect(await ask(LOG)).toMatchObject({ sent: true, status: 200, body: "\u001B[31m(fail)\u001B[0m a name \u001B[2m[1.50s]\u001B[0m\n" });
    });
    expect(names()).toEqual({ CR1: ["a name"], CR2: ["a name"], CR3: ["a name"] });
    expect(row()!.lastError).toBeNull();
  });

  test("an older gh that refuses the ask without the flag too gives its own words and says to update gh, at every log", async () => {
    failed(jobs(1, 2));
    await withGh(olderGh("echo 'some other refusal' >&2\nexit 1"), async (bin) => {
      const ask = askThroughGh(bin);
      for (const _ of [1, 2]) {
        const answer = await ask(LOG);
        expect(answer).toEqual({ sent: false, why: "failed", said: expect.stringContaining("some other refusal") });
        expect(saysUpdateGh((answer as { said: string }).said)).toBe(true);
      }
      await run(ask);
    });
    expect(row()!.lastError).toContain("some other refusal");
    expect(row()!.lastError).toContain("older than 2.97; update gh");
  });

  test("an older gh with no network or no sign-in is reported as that, with no word of its age", async () => {
    expect(await through(olderGh("echo 'dial tcp: no such host' >&2\nexit 1"))).toEqual({ sent: false, why: "no_network", said: "dial tcp: no such host" });
    expect(await through(olderGh("echo 'please run: gh auth login' >&2\nexit 4"))).toEqual({ sent: false, why: "no_sign_in", said: "please run: gh auth login" });
    expect(await through(olderGh(`${HEADERS}\necho '(fail) a'\necho 'unexpected EOF' >&2\nexit 1`))).toMatchObject({ sent: false, why: "no_network" });
  });

  test("the abort signal ends the ask without the flag too, which then never answers", async () => {
    await withGh(olderGh('touch "$(dirname "$0")/waiting"\nexec sleep 20'), async (bin) => {
      const stop = new AbortController();
      let settled = false;
      void askThroughGh(bin, stop.signal)(LOG).finally(() => (settled = true));
      while (!existsSync(join(bin, "waiting"))) await Bun.sleep(10);
      stop.abort();
      await Bun.sleep(200);
      expect(settled).toBe(false);
    });
  });

  test("a held-back body leaves the names unread", async () => {
    failed(jobs(1));
    const held = await through(`${HEADERS}\necho 'the response contains terminal escape sequences' >&2\nexit 1`);
    await run(() => held);
    expect(names()).toEqual({ CR1: null });
  });
});

describe("in a poll", () => {
  const failedRun = (id: number, name = `test ${id}`) => ({ id: `CR${id}`, name, conclusion: "FAILURE", completedAt: "2026-12-21T10:00:00Z", detailsUrl: job(id) });
  const failures = (...runs: ReturnType<typeof failedRun>[]) => failedChecksAnswer([{ id: "C1", oid: "aaa1111", status: { contexts: [{ id: "SC1", context: "deploy", state: "ERROR", createdAt: "2026-12-21T11:00:00Z", targetUrl: job(77) }] }, checkSuites: { pageInfo: {}, nodes: [{ id: "S1", checkRuns: { pageInfo: {}, nodes: runs } }] } }]);
  const pull = { html_url: "https://github.com/trustmybot/tmb/pull/2", node_id: "P2", number: 2, title: "Work", body: "", state: "open", merged_at: null, draft: false, user: { login: "octocat" }, head: { sha: "aaa1111", ref: "feat/2", repo: { full_name: "trustmybot/tmb" } }, base: { sha: "def5678", ref: "dev", repo: { full_name: "trustmybot/tmb" } }, labels: [], assignees: [], created_at: "2026-12-20T00:00:00Z", updated_at: "2026-12-21T00:00:00Z" };
  /** The remote with one open pull request whose jobs 1 and 2 failed, unless `runs` says otherwise, and whose logs `logs` answers. */
  const remote = (logs: (job: string) => Answer | Promise<Answer>, runs = [failedRun(1), failedRun(2)]) => {
    const details = graphqlStandIn({ P2: pullRequestNode({ checks: "FAILURE" }) });
    const answers = recordedAsk([
      ["graphql", (request) => (typeof request.graphql?.variables.id !== "string" || asksAnnotations(request) ? details(request) : request.graphql.query.includes("checkName:") ? failedChecksAnswer([]) : failures(...runs))],
      ["/pulls/2", graphql(pull)],
      ["/pulls?", graphql([pull])],
      ["repos/", graphql([])],
    ]);
    const ask: Ask = (request) => (jobOf(request) === undefined ? answers.ask(request) : Promise.resolve(logs(jobOf(request)!)));
    return ask;
  };

  test("the names are read after the failures; an ask that errs leaves the poll ok and every failure kept, and the next poll asks again", async () => {
    const asked: string[] = [];
    const first = await syncProject(dir, { askFor: () => remote((id) => (asked.push(id), id === "1" ? answered(500, "") : log(BUN_LOG))), force: true, now: () => NOW });
    expect(first).toMatchObject([{ ok: true }]);
    expect(asked.sort()).toEqual(["1", "2"]);
    expect(names()).toEqual({ CR1: null, CR2: [OUTSIDE_ANY_TEST, TIMEOUTS, "a name with [brackets]"], SC1: [] });
    withStore((store) => {
      for (const each of store.mirror.syncRows(REMOTE).filter((one) => one.list !== FAILURES_ROW)) expect([each.lastError, each.waitUntil]).toEqual([null, null]);
    });
    await syncProject(dir, { askFor: () => remote(() => log(RUST_LOG)), force: true, now: () => NOW });
    expect(names().CR1).toEqual(["graph::tests::paths_are_named_once"]);
  });

  test("a job copied into a later attempt of its run is not asked for, in its first poll or the next, and writes nothing", async () => {
    const asked: string[] = [];
    const poll = (...runs: ReturnType<typeof failedRun>[]) => syncProject(dir, { askFor: () => remote((id) => (asked.push(id), log(BUN_LOG)), runs), force: true, now: () => NOW });
    await poll(failedRun(1, "test"));
    const before = eventCount();
    for (let again = 0; again < 2; again += 1) expect(await poll(failedRun(1, "test"), failedRun(2, "test"))).toMatchObject([{ ok: true }]);
    expect(asked).toEqual(["1"]);
    expect(names()).toEqual({ CR1: [OUTSIDE_ANY_TEST, TIMEOUTS, "a name with [brackets]"], SC1: [] });
    expect(eventCount()).toBe(before);
  });

  test("a poll given up during a log keeps what was read by then, and the next asks for the rest", async () => {
    let asked = 0;
    const slow = remote(() => (++asked === 1 ? log(BUN_LOG) : new Promise<Answer>(() => {})));
    await pollGivenUp(500, { askFor: () => slow, now: () => NOW });
    expect(asked).toBe(2);
    expect(Object.values(names()).filter((each) => each === null)).toHaveLength(1);
    const left = Object.entries(names()).find(([, each]) => each === null)![0];
    // The one it hung on is behind a failure found since.
    failed([{ remoteId: "NEW", url: job(9), endedAt: "2020-01-01T00:00:00Z" }]);
    expect(await run(() => log(RUST_LOG))).toEqual(["9", left.slice(2)]);
  });

  describe("beside the read of the remote's lists", () => {
    const LISTS_READ = { labels: [{ name: "area/api", description: null }], types: [], fields: [], openMilestone: false };
    /** `remote`, whose labels, types and fields `lists` answers. */
    const withLists = (logs: (job: string) => Answer | Promise<Answer>, lists: () => Answer): Ask => {
      const others = remote(logs);
      return (request) => (request.graphql?.query.includes("labels(") ? Promise.resolve(lists()) : others(request));
    };
    const listsAnswer = () => graphql({ data: { repository: { labels: { nodes: LISTS_READ.labels, pageInfo: { hasNextPage: false, endCursor: null } }, issueTypes: { nodes: [] }, issueFields: { nodes: [] }, milestones: { totalCount: 0 } } } });
    const labels = () => withStore((store) => keptRemoteLists(store, REMOTE)?.lists.labels.map((label) => label.name));
    const keepOldLists = () => withStore((store) => keepRemoteLists(store, REMOTE, { ...LISTS_READ, labels: [] }, new Date(NOW.getTime() - 2 * 60 * 60_000)));

    test("a poll given up while it reads names has read the lists already", async () => {
      keepOldLists();
      let asked = 0;
      const slow = withLists(() => (asked++, new Promise<Answer>(() => {})), listsAnswer);
      await pollGivenUp(500, { askFor: () => slow, now: () => NOW });
      expect(asked).toBe(1);
      expect(labels()).toEqual(["area/api"]);
    });

    test("a wait asked for by either stops the other", async () => {
      keepOldLists();
      const limited = () => answered(403, '{"message":"secondary rate limit"}');
      let logs = 0;
      let lists = 0;
      const poll = (ask: Ask, now: Date) => syncProject(dir, { askFor: () => ask, force: true, now: () => now });
      await poll(withLists(() => (logs++, log(RUST_LOG)), limited), NOW);
      expect(logs).toBe(0);
      const later = new Date(NOW.getTime() + 2 * 60 * 60_000);
      withStore((store) => store.mirror.putSyncRow({ ...store.mirror.syncRows(REMOTE)[0]!, list: FAILURES_ROW, claimedBy: null, claimUntil: null, resume: null, waitUntil: new Date(later.getTime() + 60_000).toISOString() }));
      await poll(withLists(() => log(RUST_LOG), () => (lists++, listsAnswer())), later);
      expect(lists).toBe(0);
    });
  });

  test("a listener's event reads those of its pull request", async () => {
    failed(jobs(90), 3);
    const store = openedStore();
    expect(await foldPullRequest(store, ".", REPO, remote(() => log(RUST_LOG)), 2, { now: () => NOW })).toMatchObject({ ok: true });
    expect(names()).toEqual({ CR1: ["graph::tests::paths_are_named_once"], CR2: ["graph::tests::paths_are_named_once"], SC1: [], CR90: null });
  });
});
