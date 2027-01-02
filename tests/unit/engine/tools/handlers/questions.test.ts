// The tools a role asks the planner with and is answered by, what `--resume` runs from the record, and where a question
// that waits shows. What the whole path does with a host is in tests/integration/adapters/role-question.test.ts.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";
import { needsAttention, stalledRuns } from "../../../../../src/engine/session/index.ts";
import { processMarkOf, recordHostRun, registerFamilyOrder, registerHostModels, registerResume, registerRoleCommand, type RoleStart, writeSetting } from "../../../../../src/engine/index.ts";
import { mainAgentTurn, ownSessionStart } from "../../../../../src/engine/hooks/main-session.ts";
import { startableSpawns } from "../../../../../src/engine/hooks/spawn-candidates.ts";
import type { Actor, StartOptions } from "../../../../../src/engine/record/index.ts";
import { continueStartPlan, hostStartPlan, OPERATIONS, type QuestionAnswerResult, questionAnswer, questionAsk, reserveContinuation, runList, taskBrief, taskClose, taskStart } from "../../../../../src/engine/tools/handlers/index.ts";
import type { FeatureBrief } from "../../../../../src/engine/tools/handlers/review-inputs.ts";
import type { QuestionText } from "../../../../../src/engine/tools/handlers/questions.ts";
import { type TaskHistory, taskHistory, taskOrQuestionHistory } from "../../../../../src/engine/tools/handlers/trail.ts";
import { capAnswer, TOOL_ANSWER_CAP } from "../../../../../src/engine/tools/answer-cap.ts";
import { setHostModelRulesForTest } from "../../../../lib/host-model-rules.ts";
import { allDone } from "../../../../lib/checklist.ts";
import { commitWork, context, FEATURE, HUMAN, PLANNER, project, refusal, REVIEWER, spec, store, useTaskProject, WORKER } from "../../../../lib/tasks-fixtures.ts";

setDefaultTimeout(30_000);
registerFamilyOrder(["q1", "q2"]);
registerFamilyOrder(["m1"]);
useTaskProject();

const HOST = "host-resumes";
const PLAIN = "host-plain";
const PAID: StartOptions = { model: "m1", effort: "low", billing: "api", maxUsd: 2 };
const TMB = ["/opt/my tmb"];
/** What a question says once the run `newer` took its work over, to that run and to anyone else. */
const TAKEN_OVER = (newer: string) => `the newer run ${newer} took its work over and goes on with that work, and with this question's answer when it has one; only others wait for run ${newer}`;
let held: Set<string>;
for (const host of [HOST, PLAIN]) registerRoleCommand(host, (role, prompt) => ({ argv: ["run", role.name, prompt] }));
registerResume(HOST, {
  command: (role, session, prompt, folder) => ({ argv: ["go-on", session, role.name, role.model ?? "-", role.effort ?? "-", role.server ?? "-", role.billing ?? "-", String(role.maxUsd ?? "-"), folder, prompt] }),
  holds: (session) => held.has(session),
});
beforeEach(() => {
  held = new Set(["s1"]);
  writeSetting(store, HUMAN, "host_roles", { "host-a": "planner", [HOST]: "planner", [PLAIN]: "planner" });
});

const ctx = () => ({ ...context(), tmbCommand: TMB });
const openTask = () => taskStart(store, PLANNER, spec(), context());
const rows = () => store["log"].db.query("SELECT count(*) AS n FROM events").get();

/** A run as `tmb role start` leaves it once its host's session claimed it. */
function started(target: { taskId?: string; featureId?: string }, { role = "worker", host = HOST, options = PAID as StartOptions | null, folder = "work" as string | null, session: hostSessionId = "s1" } = {}) {
  const session = store.openSession({ host, hostSessionId, role, launchFolder: folder });
  const actor: Actor = { kind: "agent", role, host, session };
  const run = store.appendRun(actor, { role, host, ...target });
  store.bindRunAgent(actor, run, hostSessionId, `start-${run}`, options ?? undefined);
  return { actor, run };
}
const asks = (actor: Actor, more = {}) => questionAsk(store, actor, { question: "A or B?", options: ["A", "B"], recommended: "B", ...more }, ctx());
const answers = (id: string, more = {}) => questionAnswer(store, PLANNER, { id, answer: "A", answered_by: "planner", ...more }, ctx());
const ends = (actor: Actor, run: string) => store.endRun(actor, run, { outcome: "stopped", stopCause: "input_required", stopDetail: "A or B?" });
/** A worker's run on a new task that asked and ended, its folder the task's worktree. */
function waiting(options: StartOptions = PAID) {
  const task = openTask();
  const { actor, run } = started({ taskId: task.id }, { options, folder: path.relative(project, task.worktree) });
  const { id } = asks(actor);
  ends(actor, run);
  return { task, actor, run, id };
}
function unchanged(call: () => unknown, ...why: string[]): void {
  const before = rows();
  const said = refusal(call).message;
  for (const words of why) expect(said).toContain(words);
  expect(rows()).toEqual(before);
}

describe("question_ask", () => {
  test("saves the question and tells the role to end its turn", () => {
    const { actor, run } = started({ taskId: openTask().id });
    const { id, next } = asks(actor);
    expect(store.questions.get(id)).toMatchObject({ runId: run, question: "A or B?", options: ["A", "B"], recommended: "B", answer: null });
    expect(next).toContain("End your turn now");
  });

  test("is refused, with the question to go in the report, for a run no start of tmb's can go on with", () => {
    const { id: taskId } = openTask();
    const report = "end with the question in your report";
    // A subagent's calls carry the session of the planner, which claimed no run.
    const planner = store.openSession({ host: HOST, hostSessionId: "planner", role: "planner" });
    unchanged(() => asks({ kind: "agent", role: "worker", host: HOST, session: planner }), report);
    unchanged(() => asks({ kind: "agent", role: "worker", host: HOST }), report);
    const { actor } = started({ taskId });
    const others = [
      started({ taskId }, { host: PLAIN }).actor,
      started({ taskId }, { options: null, session: "by-hand" }).actor,
      started({ taskId }, { folder: null, session: "nowhere" }).actor,
      // Another agent of the same session, such as a subagent of the started role.
      { ...actor, role: "reviewer" } as Actor,
    ];
    for (const other of others) unchanged(() => asks(other), report);
  });

  test("is refused for a second question of the run, for a run that ended, and for a recommendation that is no option", () => {
    const { id: taskId } = openTask();
    const { actor } = started({ taskId });
    unchanged(() => asks(actor, { recommended: "C" }), "recommended must be one of options");
    asks(actor);
    unchanged(() => asks(actor, { question: "C or D?" }), "asked already", "end your turn now");
    const other = started({ taskId }, { session: "s2" });
    store.endRun(other.actor, other.run, { outcome: "finished" });
    unchanged(() => asks(other.actor), "is not running any more", "end with the question in your report");
  });

  test("is for the worker, the reviewer and created roles, and question_answer for the planner", () => {
    unchanged(() => OPERATIONS.question_ask.run(store, PLANNER, { question: "A?" }, ctx()), "question.ask");
    unchanged(() => OPERATIONS.question_answer.run(store, REVIEWER, { id: "01MA0000000000000000000000", answer: "A", answered_by: "user" }, ctx()), "question.answer");
  });
});

describe("question_answer", () => {
  test("saves the answer with who gave it, and returns the command and the folder that continue the role", () => {
    const { task, id } = waiting();
    expect(answers(id, { answered_by: "user" })).toMatchObject({
      question: "A or B?",
      answer: "A",
      answeredBy: "user",
      host: HOST,
      folder: task.worktree,
      command: `'/opt/my tmb' role start worker --resume ${id}`,
      argv: [...TMB, "role", "start", "worker", "--resume", id],
    } satisfies Partial<QuestionAnswerResult>);
    expect(store.questions.get(id)).toMatchObject({ answer: "A", answeredBy: "user" });
  });

  test("is refused for an answered question, naming the command that continues it", () => {
    const { id } = waiting();
    answers(id);
    unchanged(() => answers(id, { answer: "B" }), "was answered by the planner already", `role start worker --resume ${id}`);
    unchanged(() => answers("01MA0000000000000000000000"), "no question");
  });

  test("is refused once nothing waits for it, saying what to do: a task that ended, a branch that was reviewed, a newer run", async () => {
    const ended = waiting();
    store.updateTask(PLANNER, ended.task.id, { state: "abandoned", move: { cause: "abandoned", causeRef: null, note: "not needed" } });
    unchanged(() => answers(ended.id), "is abandoned", "task_start");

    const replaced = waiting();
    const newer = started({ taskId: replaced.task.id }, { session: "s3" }).run;
    unchanged(() => answers(replaced.id), `question ${replaced.id} takes no answer: ${TAKEN_OVER(newer)}`);

    const featureId = store.findFeature(FEATURE)!.id;
    const review = started({ featureId }, { role: "reviewer", session: "s4" });
    const { id } = asks(review.actor);
    await Bun.sleep(5);
    store.appendReview(review.actor, { verdict: "fail", findings: ["x"], featureId, commitSha: "c".repeat(40) });
    unchanged(() => answers(id), "was judged after it was asked", "feature_brief");
  });
});

describe("a continued start", () => {
  test("is read from the run that asked, but for a limit of its own", () => {
    const { task, id } = waiting();
    answers(id);
    const plan = continueStartPlan(store, project, { role: "worker", resume: id });
    expect(plan).toMatchObject({ host: HOST, folder: task.worktree, line: `task_id=${task.id}`, resumes: id, options: PAID, asked: { model: "m1", effort: "low" }, api: { maxUsd: 2 } });
    expect(plan.argv.slice(0, -1)).toEqual(["go-on", "s1", "worker", "m1", "low", "-", "api", "2", task.worktree]);
    expect(plan.argv.at(-1)).toContain("The planner's answer: A");
    expect(continueStartPlan(store, project, { role: "worker", resume: id, maxUsd: 7 })).toMatchObject({ options: { ...PAID, maxUsd: 7 }, api: { maxUsd: 7 } });
  });

  test("keeps resumed API spending inside the limit of a role with a range", () => {
    registerHostModels(HOST, { takesApiKey: true });
    const pair = { model: "m1", effort: "low" };
    writeSetting(store, HUMAN, "role_models", { [HOST]: { worker: { ...pair, billing: "api", max_usd: 2.5, range: [pair, pair] } } });
    const { id } = waiting({ ...PAID, maxUsd: 2.5 });
    answers(id);
    unchanged(() => continueStartPlan(store, project, { role: "worker", resume: id, maxUsd: 10 }), "cannot raise the role's spending limit");
    expect(continueStartPlan(store, project, { role: "worker", resume: id, maxUsd: 2 })).toMatchObject({ api: { maxUsd: 2 } });
  });

  test("keeps a local server, and takes no --max-usd where no key pays", () => {
    const { id } = waiting({ server: "http://127.0.0.1:9", model: "qwen3" });
    answers(id);
    const plan = continueStartPlan(store, project, { role: "worker", resume: id });
    expect(plan.local).toEqual({ server: "http://127.0.0.1:9", model: "qwen3" });
    expect(plan.api).toBeUndefined();
    unchanged(() => continueStartPlan(store, project, { role: "worker", resume: id, maxUsd: 7 }), "leave it out");
  });

  test("is refused before the run that asked ended, and once its folder or its host's conversation is gone", () => {
    const task = openTask();
    const { actor, run } = started({ taskId: task.id }, { folder: path.relative(project, task.worktree) });
    const { id } = asks(actor);
    answers(id);
    const resumes = () => continueStartPlan(store, project, { role: "worker", resume: id });
    const again = `role start worker task_id=${task.id} --host ${HOST} --model m1 --effort low --billing api --max-usd 2`;
    unchanged(resumes, "has not ended yet", "tmb cannot tell", again, "put the answer in it");
    store.runs.setStartProcesses(actor, run, [{ pid: process.pid, startedAt: null }]);
    unchanged(resumes, "still runs", "wait until", "another program", again);
    store.runs.setStartProcesses(actor, run, [processMarkOf(process.pid)]);
    unchanged(resumes, "still runs", "wait until");
    ends(actor, run);
    held.clear();
    unchanged(resumes, again, "put the answer in it");
    rmSync(task.worktree, { recursive: true });
    unchanged(resumes, "is gone", "reopen its task with task_start");
  });

  test.each([
    ["nothing of its stored pair, under the name it maps to", { model: "team-large", effort: "low" }, ""],
    ["the effort alone, on its stored model", { model: "q1", effort: "medium" }, "--effort medium"],
    ["the family that maps to a name tmb cannot read, at the stored effort", { model: "team-huge", effort: "low" }, "--model q2"],
    ["that family with its effort, which is not the stored one", { model: "team-huge", effort: "medium" }, "--model q2 --effort medium"],
    ["no pair, where the range no longer takes the one that ran", { model: "team-large", effort: "none" }, ""],
    ["no server, where the role ran on a local one before its range", { model: "q1", effort: "low", server: "http://127.0.0.1:9" }, ""],
    ["the limit of the role, where the one kept is above it", { model: "team-large", effort: "low", billing: "api", maxUsd: 9 }, "--billing api --max-usd 2.5"],
  ] as const)("names, for a role with a range whose conversation is gone, %s, which that role accepts", (_what, options, flags) => {
    setHostModelRulesForTest(HOST, { takesApiKey: true, modelAlias: (model) => (model === "q1" ? { model: "team-large" } : model === "q2" ? { model: "team-huge" } : undefined) });
    const pair = { model: "q1", effort: "low" };
    writeSetting(store, HUMAN, "role_models", { [HOST]: { worker: { ...pair, range: [pair, { model: "q2", effort: "medium" }], ...("billing" in options ? { billing: "api", max_usd: 2.5 } : {}) } } });
    const { task, id } = waiting(options);
    answers(id);
    held.clear();
    const start = `role start worker task_id=${task.id} --host ${HOST}${flags === "" ? "" : ` ${flags}`}`;
    unchanged(() => continueStartPlan(store, project, { role: "worker", resume: id }), `${start}\``);
    const given = (flag: string) => new RegExp(`${flag} (\\S+)`).exec(flags)?.[1];
    const limit = given("--max-usd");
    const named = { model: given("--model"), effort: given("--effort"), ...(limit === undefined ? {} : { billing: "api" as const, maxUsd: Number(limit) }) };
    expect(hostStartPlan(store, project, { role: "worker", prompt: `task_id=${task.id}`, host: HOST, ...named }).asked).toMatchObject({ model: options.model === "team-huge" ? "team-huge" : "team-large" });
  });
});

describe("a question another start keeps", () => {
  test("is refused with the ordinary start of the work beside the wait when that start's process may be a stranger", () => {
    const { task, id } = waiting();
    answers(id);
    const keeps = (startId: string, startedAt: number | null) => reserveContinuation(store, project, id, startId, [{ pid: process.pid, startedAt }]);
    keeps("start-1", null);
    unchanged(() => keeps("start-2", null), "another start goes on with it already", "wait for that one", "another program", `role start worker task_id=${task.id} --host ${HOST} --model m1`, "put the answer in it");
    const { startedAt } = processMarkOf(process.pid);
    if (startedAt === null) return;
    keeps("start-1", startedAt);
    expect(refusal(() => keeps("start-2", startedAt)).message).toEndWith("so wait for that one");
  });
});

describe("a question that waits", () => {
  test("shows in the brief, the list of runs and the planner's session start until its role goes on; nothing calls its run stalled or starts it again", () => {
    const { task, run, id } = waiting();
    const brief = () => taskBrief(store, PLANNER, { id: task.id }, ctx()).question;
    const listed = () => runList(store, PLANNER, { task_id: task.id }, ctx()).runs[0]!.question;
    expect(brief()).toEqual({ id, runId: run, question: "A or B?", options: ["A", "B"], recommended: "B", askedAt: expect.any(String), next: expect.stringContaining("waits for the planner's question_answer") });
    expect(listed()).toEqual(brief()!);
    expect(needsAttention(store, 5)).toContain(`- the worker on “${task.brief.title}” ended to wait for an answer to its question "A or B?"; question_answer with id ${id}`);
    expect(startableSpawns(project, 5)).toEqual([]);
    store["log"].db.run("UPDATE runs SET started_at = '2020-01-01T00:00:00.000Z'");
    expect(stalledRuns(store, new Date())).toEqual([]);

    answers(id);
    expect(brief()).toMatchObject({ answer: "A", answeredBy: "planner", next: expect.stringContaining(`'/opt/my tmb' role start worker --resume ${id}`) });
    expect(needsAttention(store, 5)).toContain(`role start worker --resume ${id}`);

    store.appendRun({ kind: "agent", role: "worker", host: HOST, session: store.getRun(run)!.sessionId! }, { role: "worker", taskId: task.id, resumedFrom: run });
    expect(brief()).toBeUndefined();
    expect(needsAttention(store, 5)).toBe("");
  });

  test("past the most a session start lists is counted, beside the work left out", () => {
    for (let n = 0; n < 3; n++) waiting();
    const lines = (max: number) => needsAttention(store, max).split("\n").filter((line) => line.startsWith("- "));
    expect(lines(3)).toHaveLength(3);
    expect(lines(2)).toHaveLength(3);
    expect(lines(2).at(-1)).toBe("- …and 1 more question; run_list shows each with its run.");
    expect(lines(1).at(-1)).toBe("- …and 2 more questions; run_list shows each with its run.");
    const broken = openTask();
    store.updateTask(PLANNER, broken.id, { state: "failed", move: { cause: "environment_broken", causeRef: null, note: "the worktree broke" } });
    expect(lines(2).slice(-2)).toEqual(["- …and 1 more question; run_list shows each with its run.", "- …and 1 more; each stays until its cause is resolved."]);
  });

  test("whose answer never reached its conversation shows in the brief of the run that took the work over", () => {
    const { task, id } = waiting();
    answers(id);
    started({ taskId: task.id }, { session: "s2" });
    expect(taskBrief(store, PLANNER, { id: task.id }, ctx()).question).toMatchObject({ id, answer: "A" });
  });

  for (const role of ["worker", "reviewer"] as const) {
    test(`tells the ${role} that took the work over to go on with the answer, never to wait for its own run, and the planner the same`, async () => {
      const taskId = openTask().id;
      const target = role === "worker" ? { taskId } : { featureId: store.findFeature(FEATURE)!.id };
      const { actor, run } = started(target, { role });
      const { id } = asks(actor);
      ends(actor, run);
      answers(id);
      const newer = started(target, { role, session: "s2" });
      const read = async (reader: Actor) =>
        role === "worker" ? taskBrief(store, reader, { id: taskId }, ctx()).question : ((await OPERATIONS.feature_brief.run(store, reader, { feature: FEATURE }, ctx())) as FeatureBrief).question;
      const own = await read(newer.actor);
      expect(own).toMatchObject({ id, answer: "A", next: TAKEN_OVER(newer.run) });
      expect(await read(PLANNER)).toEqual(own!);
    });
  }

  test("of one host of a panel review is not dropped for another host's run there", () => {
    const featureId = store.findFeature(FEATURE)!.id;
    const { actor } = started({ featureId }, { role: "reviewer" });
    const { id } = asks(actor);
    started({ featureId }, { role: "reviewer", host: PLAIN, session: "s2" });
    expect(store.questions.over(store.questions.get(id)!)).toBeNull();
    expect(store.questions.shownOn({ featureId }, PLAIN)).toBeNull();
  });
});

describe("a question once its role went on", () => {
  type Asked = { question: string; answer?: string; by?: "user" | "planner" };
  /** Runs on the task, one after another, that each asked one question and ended. */
  function askedInTurn(taskId: string, asked: Asked[]): void {
    asked.forEach(({ question, answer, by = "planner" }, index) => {
      const { actor, run } = started({ taskId }, { session: `${taskId}-${index}` });
      const { id } = asks(actor, { question });
      ends(actor, run);
      if (answer !== undefined) answers(id, { answer, answered_by: by });
    });
  }
  async function landed(file: string, asked: Asked[]): Promise<string> {
    const task = openTask();
    askedInTurn(task.id, asked);
    commitWork(task.worktree, file);
    await taskClose(store, WORKER, allDone(store, task.id), context());
    return task.id;
  }
  const reviewed = async () => (await OPERATIONS.feature_brief.run(store, REVIEWER, { feature: FEATURE }, ctx())) as FeatureBrief;

  test("shows in the reviewer's brief on its task when it was answered, oldest first, with whose answer it is", async () => {
    const withAnswers = await landed("src/a/one.ts", [{ question: "Which wording?", answer: "Say 'Saved'.", by: "user" }, { question: "Never answered?" }, { question: "Which file?", answer: "one.ts" }]);
    const unanswered = await landed("src/a/two.ts", [{ question: "Still open?" }]);
    const none = await landed("src/a/three.ts", []);
    const { groups } = await reviewed();
    expect(groups.map((group) => group.task)).toEqual([withAnswers, unanswered, none]);
    expect(groups[0]!.questions).toEqual({
      means: "Each answer is part of what the task was asked to do, as its spec is: one by user is the user's own decision, one by planner the planner's.",
      answered: [
        { question: "Which wording?", answer: "Say 'Saved'.", answeredBy: "user" },
        { question: "Which file?", answer: "one.ts", answeredBy: "planner" },
      ],
    });
    for (const group of groups.slice(1)) expect(group).not.toHaveProperty("questions");
  });

  test("is in the task's history, answered or not, with when it was asked and answered, for every role", () => {
    const { id: taskId } = openTask();
    askedInTurn(taskId, [{ question: "Which wording?", answer: "Say 'Saved'.", by: "user" }, { question: "Never answered?" }]);
    for (const actor of [PLANNER, WORKER, REVIEWER]) {
      const { trail } = taskHistory(store, actor, { id: taskId });
      const runs = trail.filter((entry) => entry.what === "run");
      const shown = trail.filter((entry) => entry.what === "question");
      const common = { at: expect.any(String), by: expect.objectContaining({ role: "worker" }), options: ["A", "B"], recommended: "B" };
      expect(shown).toMatchObject([
        { ...common, run: runs[0]!.id, question: "Which wording?", answer: "Say 'Saved'.", answeredBy: "user", answeredAt: expect.any(String) },
        { ...common, run: runs[1]!.id, question: "Never answered?", answer: null, answeredBy: null, answeredAt: null },
      ]);
    }
  });

  const LONG = `First. ${'Say "this" \\ é.\n'.repeat(3_000)}Last.`;
  type Capped<T> = T & { answer_cut?: string };
  const capped = <T>(whole: T, tool: "feature_brief" | "task_history", input: Record<string, unknown> = {}): Capped<T> => {
    const text = capAnswer(JSON.stringify(whole), Object.keys(OPERATIONS[tool]!.inputSchema.properties), TOOL_ANSWER_CAP, input);
    expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    return JSON.parse(text) as Capped<T>;
  };
  /** A question's texts as an agent reads them, part after part. */
  function readWhole(id: string): string {
    let text = "";
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const part: Capped<QuestionText> = capped(taskOrQuestionHistory(store, REVIEWER, { id, offset }) as QuestionText, "task_history", { id, offset });
      expect(part.answer_cut).toBeUndefined();
      expect(part.offset).toBe(text.length);
      text += part.text;
      offset = part.nextOffset;
      if (offset !== undefined) expect(part.more).toContain(`offset ${offset}`);
    }
    return text;
  }

  test("with a long answer leaves every task's entry in the reviewer's brief, which says that it was cut and where the whole of it is", async () => {
    const id = await landed("src/a/one.ts", [{ question: "Which wording?", answer: LONG, by: "user" }, { question: "Which file?", answer: "one.ts" }]);
    const other = await landed("src/a/two.ts", [{ question: LONG, answer: "Yes." }]);
    const brief = capped(await reviewed(), "feature_brief");
    expect(brief.answer_cut).toBeUndefined();
    expect(brief.groups.map((group) => group.task)).toEqual([id, other]);
    const [long, short] = brief.groups[0]!.questions!.answered;
    const [question] = store.questions.ofTask(id);
    expect(long).toEqual({ question: "Which wording?", answer: expect.stringMatching(/^First\..*…$/su), answeredBy: "user", cut: `task_history with id ${question!.id} gives this question and its answer whole` });
    expect(short).toEqual({ question: "Which file?", answer: "one.ts", answeredBy: "planner" });

    const whole = readWhole(question!.id);
    expect(whole).toBe(`Question:\nWhich wording?\n\nOptions:\n- A\n- B (recommended)\n\nAnswer by the user:\n${LONG}`);
  });

  test("keeps every task's entry in the brief when many questions were answered at length", async () => {
    const ids: string[] = [];
    for (const file of ["one", "two", "three"]) ids.push(await landed(`src/a/${file}.ts`, Array.from({ length: 8 }, () => ({ question: LONG, answer: LONG }))));
    const brief = capped(await reviewed(), "feature_brief");
    expect(brief.answer_cut).toBeUndefined();
    expect(brief.groups.map((group) => [group.task, group.questions!.answered.length])).toEqual(ids.map((id) => [id, 8]));
  });

  test("with a long answer leaves its task's history whole but for that text, and the rest of a long history is read by offset", async () => {
    const id = await landed("src/a/one.ts", [{ question: "Which wording?", answer: LONG }]);
    const history = capped(taskHistory(store, REVIEWER, { id }), "task_history", { id });
    expect(history.answer_cut).toBeUndefined();
    expect(history.trail.find((entry) => entry.what === "question")).toMatchObject({ answer: expect.stringMatching(/…$/u), cut: expect.stringContaining("task_history with id") });

    const { id: busy } = openTask();
    askedInTurn(busy, Array.from({ length: 12 }, () => ({ question: "Which wording?", answer: LONG })));
    const all = taskHistory(store, REVIEWER, { id: busy }).trail;
    const read: unknown[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const page: Capped<TaskHistory> = capped(taskHistory(store, REVIEWER, { id: busy, offset }), "task_history", { id: busy, offset });
      expect(page.trail.length).toBeGreaterThan(0);
      read.push(...page.trail);
      offset = page.nextOffset;
      if (offset !== undefined) expect(page.answer_cut).toContain(`offset ${offset}`);
    }
    expect(read).toEqual(JSON.parse(JSON.stringify(all)));
  });

  test("whose answer waits for a reviewer to go on leaves the brief's tasks in place too", async () => {
    const id = await landed("src/a/one.ts", []);
    const { actor, run } = started({ featureId: store.findFeature(FEATURE)!.id }, { role: "reviewer", session: "s9" });
    const asked = asks(actor);
    ends(actor, run);
    answers(asked.id, { answer: LONG });
    const brief = capped((await OPERATIONS.feature_brief.run(store, PLANNER, { feature: FEATURE }, ctx())) as FeatureBrief, "feature_brief");
    expect(brief.answer_cut).toBeUndefined();
    expect(brief.groups.map((group) => group.task)).toEqual([id]);
    expect(brief.question!.cut).toContain(asked.id);
    expect(readWhole(asked.id)).toEndWith(LONG);
  });

  test("is refused for an id that names neither a task nor a question", () => {
    expect(refusal(() => taskOrQuestionHistory(store, PLANNER, { id: "01MA0000000000000000000000" })).message).toContain("01MA0000000000000000000000");
  });
});

describe("a session that was to go on with an answer", () => {
  const goesOn = (id: string, folder: string) => {
    const start: RoleStart = { line: `task_id=${store.getRun(store.questions.get(id)!.runId)!.taskId}`, id: "second", options: PAID, resumes: id };
    return { projectDir: project, host: HOST, hostSessionId: "s1", folder, start };
  };

  test("claims a second run once, and only once", () => {
    const { task, run, id } = waiting();
    answers(id);
    const session = goesOn(id, task.worktree);
    expect(ownSessionStart(session, { cost: null })).toContain("the prompt is the answer to the question it asked");
    mainAgentTurn(session, { prompt: "The answer.", cost: null });
    const [, next, ...more] = store.listTaskRuns(task.id);
    expect(more).toEqual([]);
    expect(next).toMatchObject({ resumedFrom: run, stopCause: null, endedAt: null });
    expect(store.runs.startOptions(next!.id)).toEqual(PAID);
  });

  test("and whose run was not opened is told that the start failed, and records nothing on the run that asked", () => {
    const { task, run, id } = waiting();
    const session = goesOn(id, task.worktree);
    expect(ownSessionStart(session, { cost: null })).toContain("recorded no run for it");
    const before = store.getRun(run);
    const reading = { report: { hostSessionId: "s1", error: null }, answer: "x", model: null, provider: null } as unknown as Parameters<typeof recordHostRun>[1];
    expect(recordHostRun({ projectDir: project, host: HOST, startId: "second", resumes: true }, reading, { exitCode: 0, signal: null })).toBeNull();
    expect(store.getRun(run)).toEqual(before);
  });
});
