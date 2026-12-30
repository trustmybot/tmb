// How many tasks each build of a local model passed the first time, on each server.
import { expect, setDefaultTimeout, test } from "bun:test";
import { LOCAL_PROVIDER, type LocalResult, localResults, type Store } from "../../../../src/engine/record/index.ts";
import { PLANNER, WORKER, openTestStore, useStoreFixture } from "../../../lib/store-fixtures.ts";

setDefaultTimeout(30_000);

const MODEL = "gpt-oss:20b";
const REVIEWER = { kind: "agent", role: "reviewer", host: "host-a" } as const;

let store: Store | undefined;
useStoreFixture(() => {
  store?.close();
  store = undefined;
});

type WorkerRun = { provider?: string; model?: string; buildId?: string; server?: string; resumedFrom?: string; neverStarted?: boolean };

const CLOUD: WorkerRun = { provider: "anthropic", model: "claude-opus-5-6" };

function setUp() {
  const s = (store = openTestStore());
  const issueId = s.createIssue(PLANNER, { title: "Compare local models" });
  const featureId = s.createFeature(PLANNER, { name: "feat/compare", baseBranch: "main", baseCommit: "base" });
  const q4 = s.models.findOrAddBuild({ modelId: MODEL, digest: "sha-q4", quantization: "Q4_K_M" });
  let commits = 0;
  const nextCommit = () => `commit-${++commits}`;

  const work = (taskId: string, { provider = LOCAL_PROVIDER, model = MODEL, buildId = q4, server = "Ollama", resumedFrom, neverStarted = false }: WorkerRun = {}, details = true): string => {
    const run = s.appendRun(PLANNER, { role: "worker", taskId, resumedFrom: resumedFrom ?? null });
    s.runs.setRunProvider(WORKER, run, provider);
    if (provider === LOCAL_PROVIDER && details) s.localRuns.record(WORKER, run, { buildId, server });
    s.endRun(WORKER, run, neverStarted ? { model, outcome: "stopped", stopCause: "not_started", stopDetail: "the host exited" } : { model });
    return run;
  };
  const start = (first?: WorkerRun, details = true) => {
    const taskId = s.appendTask(PLANNER, { issueId, featureId, title: "A task", state: "in_progress" });
    return { taskId, run: work(taskId, first, details) };
  };
  const check = (taskId: string, result: string) => s.appendCheckRun(WORKER, { taskId, commitSha: "checked", result });
  const close = (taskId: string): string => {
    check(taskId, "passed");
    const commitSha = nextCommit();
    s.updateTask(WORKER, taskId, { state: "done", move: { cause: "folded", causeRef: null }, commitSha });
    return commitSha;
  };
  const passFirst = (first?: WorkerRun, details = true) => {
    const { taskId } = start(first, details);
    return { taskId, commit: close(taskId) };
  };
  const review = (commitSha: string, verdict: string, ...findings: { text: string; blocking: boolean }[]) => s.appendReview(REVIEWER, { featureId, commitSha, verdict, findings });
  return { s, q4, work, start, check, close, passFirst, review };
}

const counts = (rows: LocalResult[]) => rows.map(({ tasks, passedFirst }) => ({ tasks, passedFirst }));

test("a record with no local run gives no row", () => {
  expect(localResults(setUp().s)).toEqual([]);
});

test("a first pass counts for its build, named with its model and server", () => {
  const { s, q4, passFirst } = setUp();
  passFirst();
  expect(localResults(s)).toEqual([
    { modelId: MODEL, family: "GPT", model: "OSS", version: null, buildId: q4, digest: "sha-q4", quantization: "Q4_K_M", server: "Ollama", tasks: 1, passedFirst: 1 },
  ]);
});

test("a task whose first check run failed did not pass the first time", () => {
  const { s, start, check, close } = setUp();
  const { taskId } = start();
  check(taskId, "failed");
  close(taskId);
  expect(counts(localResults(s))).toEqual([{ tasks: 1, passedFirst: 0 }]);
});

test("a done task with no check run did not pass the first time", () => {
  const { s, start } = setUp();
  s.updateTask(WORKER, start().taskId, { state: "done", move: { cause: "folded", causeRef: null } });
  expect(counts(localResults(s))).toEqual([{ tasks: 1, passedFirst: 0 }]);
});

test.each(["done", "failed"])("a task reopened after it was %s did not pass the first time", (ended) => {
  const { s, start, work, close } = setUp();
  const { taskId } = start();
  if (ended === "done") close(taskId);
  else s.updateTask(WORKER, taskId, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "no disk" } });
  s.updateTask(PLANNER, taskId, { state: "in_progress", move: { cause: "reopened", causeRef: null, note: "more to do" } });
  expect(localResults(s)).toEqual([]);
  work(taskId);
  close(taskId);
  expect(counts(localResults(s))).toEqual([{ tasks: 1, passedFirst: 0 }]);
});

test("a failed review of the task itself counts against it", () => {
  const { s, passFirst } = setUp();
  const { taskId, commit } = passFirst();
  s.appendReview(REVIEWER, { taskId, commitSha: commit, verdict: "fail" });
  expect(counts(localResults(s))).toEqual([{ tasks: 1, passedFirst: 0 }]);
});

test("a failed branch review counts against the one of two tasks that a blocking finding names", () => {
  const { s, passFirst, review } = setUp();
  const named = passFirst();
  const other = passFirst({ server: "vLLM" });
  review(other.commit, "fail", { text: `src/a.ts:1 breaks, task ${named.taskId}.`, blocking: true }, { text: `A nit in ${other.taskId}`, blocking: false });
  expect(localResults(s).map(({ server, passedFirst }) => ({ server, passedFirst }))).toEqual([
    { server: "Ollama", passedFirst: 0 },
    { server: "vLLM", passedFirst: 1 },
  ]);
});

test("a failed branch review that names no task counts against each task closed since the branch's last pass", () => {
  const { s, passFirst, review } = setUp();
  review(passFirst({ server: "before the pass" }).commit, "pass");
  passFirst({ server: "since the pass" });
  review(passFirst({ server: "since the pass" }).commit, "fail", { text: "src/a.ts:1 breaks", blocking: true });
  passFirst({ server: "after the fail" });
  expect(localResults(s).map(({ server, tasks, passedFirst }) => ({ server, tasks, passedFirst }))).toEqual([
    { server: "after the fail", tasks: 1, passedFirst: 1 },
    { server: "before the pass", tasks: 1, passedFirst: 1 },
    { server: "since the pass", tasks: 2, passedFirst: 0 },
  ]);
});

test("a failed branch review of a commit older than the task's close does not count against it", () => {
  const { s, passFirst, review } = setUp();
  const { commit } = passFirst({ server: "reviewed" });
  passFirst({ server: "closed meanwhile" });
  review(commit, "fail", { text: "src/a.ts:1 breaks", blocking: true });
  expect(localResults(s).map(({ server, passedFirst }) => ({ server, passedFirst }))).toEqual([
    { server: "closed meanwhile", passedFirst: 1 },
    { server: "reviewed", passedFirst: 0 },
  ]);
});

test("an abandoned task counts as not passed", () => {
  const { s, start } = setUp();
  s.updateTask(PLANNER, start().taskId, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
  expect(counts(localResults(s))).toEqual([{ tasks: 1, passedFirst: 0 }]);
});

test("a task in progress or in review is not counted", () => {
  const { s, start } = setUp();
  start();
  s.updateTask(WORKER, start().taskId, { state: "in_review", move: { cause: "checks_passed", causeRef: null } });
  expect(localResults(s)).toEqual([]);
});

test("a resumed run before the close is the same attempt", () => {
  const { s, start, work, close } = setUp();
  const { taskId, run } = start();
  work(taskId, { resumedFrom: run });
  close(taskId);
  expect(counts(localResults(s))).toEqual([{ tasks: 1, passedFirst: 1 }]);
});

test("a task whose first worker run was a cloud model's is not counted when a local run takes it over", () => {
  const { s, start, work, close } = setUp();
  const { taskId } = start(CLOUD);
  work(taskId);
  close(taskId);
  expect(localResults(s)).toEqual([]);
});

test("a task a cloud model did after a local start that never ran is not counted", () => {
  const { s, start, work, close } = setUp();
  const { taskId } = start({ neverStarted: true });
  work(taskId, CLOUD);
  close(taskId);
  expect(localResults(s)).toEqual([]);
});

test("a task a local model did after a cloud start that never ran counts for the local build", () => {
  const { s, q4, start, work, close } = setUp();
  const { taskId } = start({ ...CLOUD, neverStarted: true });
  work(taskId);
  close(taskId);
  expect(localResults(s).map(({ buildId, tasks, passedFirst }) => ({ buildId, tasks, passedFirst }))).toEqual([{ buildId: q4, tasks: 1, passedFirst: 1 }]);
});

test("a task with only starts that never ran is not counted", () => {
  const { s, start, work, close } = setUp();
  const { taskId } = start({ neverStarted: true });
  work(taskId, { neverStarted: true });
  close(taskId);
  expect(localResults(s)).toEqual([]);
});

test("two builds of one name are two rows", () => {
  const { s, q4, passFirst, start, check, close } = setUp();
  const q8 = s.models.findOrAddBuild({ modelId: MODEL, digest: "sha-q8", quantization: "Q8_0" });
  passFirst();
  passFirst({ buildId: q8 });
  const { taskId } = start({ buildId: q8 });
  check(taskId, "failed");
  close(taskId);
  const rows = localResults(s).map(({ buildId, quantization, tasks, passedFirst }) => ({ buildId, quantization, tasks, passedFirst }));
  expect(rows).toHaveLength(2);
  expect(rows).toContainEqual({ buildId: q4, quantization: "Q4_K_M", tasks: 1, passedFirst: 1 });
  expect(rows).toContainEqual({ buildId: q8, quantization: "Q8_0", tasks: 2, passedFirst: 1 });
});

test("one build on two servers is two rows", () => {
  const { s, q4, passFirst } = setUp();
  passFirst();
  passFirst({ server: "LM Studio" });
  expect(localResults(s).map(({ buildId, server, tasks }) => ({ buildId, server, tasks }))).toEqual([
    { buildId: q4, server: "LM Studio", tasks: 1 },
    { buildId: q4, server: "Ollama", tasks: 1 },
  ]);
});

test("runs with no known build are a row of their own, never added to a known build", () => {
  const { s, q4, passFirst } = setUp();
  passFirst();
  passFirst({}, false);
  passFirst({}, false);
  expect(localResults(s)).toEqual([
    { modelId: MODEL, family: "GPT", model: "OSS", version: null, buildId: null, digest: null, quantization: null, server: null, tasks: 2, passedFirst: 2 },
    { modelId: MODEL, family: "GPT", model: "OSS", version: null, buildId: q4, digest: "sha-q4", quantization: "Q4_K_M", server: "Ollama", tasks: 1, passedFirst: 1 },
  ]);
});
