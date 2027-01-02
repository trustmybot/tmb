// The question a role asks the planner in the middle of its run, and its answer (ADAPTERS.md, "A role that asks a question").
// Asking ends the run, and the answer starts a new one in the same conversation: continue-start.ts says how.
import path from "node:path";
import { resumeOf, shellWord } from "../../team/index.ts";
import { type Actor, ANSWERED_BY, type AnsweredBy, type Question, type QuestionOver, type Run, type StartOptions, type Store } from "../../record/index.ts";
import { openProjectStore } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, RECORD_ID, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { continueArgv } from "./start-on.ts";

const refused = (why: string): HandlerError => new HandlerError("refused", why);

/** What `tmb role start` needs to go on with a run's conversation: the host and its session, the folder it ran in and how it was started. */
export type Conversation = { host: string; hostSessionId: string; folder: string; options: StartOptions };

/** The conversation of a run `tmb role start` started on a host that can go on with it; null for any other run, as a subagent's. */
export function conversationOf(store: Store, projectDir: string, run: Run): Conversation | null {
  const options = store.runs.startOptions(run.id);
  const session = run.sessionId === null ? null : store.sessions.getFacts(run.sessionId);
  if (options === null || session === null || session.launchFolder === null || resumeOf(session.host) === null) return null;
  return { host: session.host, hostSessionId: session.hostSessionId, folder: path.join(projectDir, session.launchFolder), options };
}

/** The most of a question's and of its answer's text a view or a task's history shows, in characters of JSON, so neither pushes the rest of a tool's answer out. */
const SHOWN_MAX = 2_000;
/** The same for the answered questions of a feature branch's tasks in its brief: all their texts share BRIEF_TEXTS_MAX, each at least BRIEF_TEXT_MIN and at most BRIEF_TEXT_MAX. */
const BRIEF_TEXTS_MAX = 6_000;
const BRIEF_TEXT_MIN = 60;
const BRIEF_TEXT_MAX = 600;
/** The most of a question's whole text one read gives, which leaves room for the rest of the answer within the tool's cap. */
const TEXT_PAGE_MAX = 15_000;

/** The start of `text` that takes at most `max` characters of JSON, never ending inside a surrogate pair. */
function startOf(text: string, max: number): string {
  let end = Math.min(text.length, max);
  for (let size = JSON.stringify(text.slice(0, end)).length - 2; size > max; size = JSON.stringify(text.slice(0, end)).length - 2) end = Math.floor((end * max) / size);
  return /[\uD800-\uDBFF]$/u.test(text.slice(0, end)) ? text.slice(0, end - 1) : text.slice(0, end);
}

/** A question and its answer, each cut to `max`, with `cut`, how to read them whole, when one was. */
export function shownTexts<Answer extends string | null>({ id, question, answer }: { id: string; question: string; answer: Answer }, max = SHOWN_MAX): { question: string; answer: Answer; cut?: string } {
  const short = (text: string) => (startOf(text, max) === text ? text : `${startOf(text, max)}…`);
  const shown = { question: short(question), answer: (answer === null ? null : short(answer)) as Answer };
  return shown.question === question && shown.answer === answer ? shown : { ...shown, cut: `task_history with id ${id} gives this question and its answer whole` };
}

/** A part of a question's text, with its options and its answer: from `offset` on, `total` characters in all. */
export type QuestionText = { id: string; runId: string; text: string; offset: number; total: number; more?: string; nextOffset?: number };

/** A question's texts, whole or, when they are too long for one answer, the part from `offset` on. */
export function questionText({ id, runId, question, options, recommended, answer, answeredBy }: Question, offset: number): QuestionText {
  const listed = (options ?? (recommended === null ? [] : [recommended])).map((option) => `\n- ${option}${option === recommended ? " (recommended)" : ""}`).join("");
  const whole = [`Question:\n${question}`, ...(listed === "" ? [] : [`Options:${listed}`]), answer === null ? "It has no answer yet." : `Answer by the ${answeredBy}:\n${answer}`].join("\n\n");
  const text = startOf(whole.slice(offset), TEXT_PAGE_MAX);
  const next = offset + text.length;
  const part = { id, runId, text, offset, total: whole.length };
  return next >= whole.length ? part : { ...part, more: `${whole.length - next} more characters are not shown; ask again with offset ${next} for the next ones.`, nextOffset: next };
}

/** A question as a brief, a list of runs and the tools show it; `cut` says how to read a long one whole, and `next` is what it waits for, or why it waits no more. */
export type QuestionView = {
  id: string;
  runId: string;
  question: string;
  options?: string[];
  recommended?: string;
  askedAt: string;
  answer?: string;
  answeredBy?: AnsweredBy;
  cut?: string;
  next: string;
};

/** Why a question waits for nothing any more, and what to do about its answer now. */
export function overText(over: QuestionOver): string {
  switch (over.reason) {
    case "continued":
      return `run ${over.runId} went on with its answer already; wait for that run, or read what it did in run_list`;
    case "task_closed":
      return `its task ${over.taskId} is ${over.state}, so nothing waits for an answer; when the answer changes that work, reopen the task or start a new one with it in the spec, by task_start`;
    case "feature_closed":
      return `its feature branch ${over.feature} is ${over.state}, so nothing waits for an answer; start new work with task_start when the answer calls for it`;
    case "reviewed":
      return `its feature branch ${over.feature} was judged after it was asked, so nothing waits for an answer; read the verdict in feature_brief, and open a new review there when the answer changes it`;
    case "replaced":
      // The newer run reads this in its own brief too, so it must hold for that reader: never an order to wait.
      return `the newer run ${over.runId} took its work over and goes on with that work, and with this question's answer when it has one; only others wait for run ${over.runId}`;
  }
}

const continueCommand = (store: Store, { id, runId }: Question, tmbCommand?: readonly string[]): string =>
  continueArgv(store.getRun(runId)!.role, id, tmbCommand).map(shellWord).join(" ");

export function questionView(store: Store, question: Question, tmbCommand?: readonly string[]): QuestionView {
  const { id, runId, options, recommended, askedAt, answeredBy } = question;
  const { answer, cut, question: asked } = shownTexts(question);
  const over = store.questions.over(question);
  const next =
    over !== null
      ? overText(over)
      : answer === null
        ? "it waits for the planner's question_answer; its run ended, and nothing starts it again before that"
        : `it is answered; continue its role with \`${continueCommand(store, question, tmbCommand)}\``;
  return {
    id,
    runId,
    question: asked,
    ...(options === null ? {} : { options }),
    ...(recommended === null ? {} : { recommended }),
    askedAt,
    ...(answer === null ? {} : { answer, answeredBy: answeredBy! }),
    ...(cut === undefined ? {} : { cut }),
    next,
  };
}

/** The question a task's or a feature branch's brief shows, as its `question` field; none when there is none. */
export function briefQuestion(store: Store, target: { taskId: string } | { featureId: string }, tmbCommand?: readonly string[], host?: string): { question?: QuestionView } {
  const shown = store.questions.shownOn(target, host);
  return shown === null ? {} : { question: questionView(store, shown, tmbCommand) };
}

/** The answered questions of a task's runs, oldest first, as the review brief shows them on the task's group; `means` says what an answer is, and `cut` how to read a long one whole. */
export type TaskAnswers = { means: string; answered: { question: string; answer: string; answeredBy: AnsweredBy; cut?: string }[] };

const ANSWERS_MEAN = "Each answer is part of what the task was asked to do, as its spec is: one by user is the user's own decision, one by planner the planner's.";

/** The answered questions of each of `taskIds`, as the `questions` field of its group, cut so that they never push a group out of the brief; a task none of whose questions was answered has none. */
export function answersOf(store: Store, taskIds: readonly string[]): Map<string, { questions: TaskAnswers }> {
  const answered = taskIds.flatMap((taskId) => {
    const own = store.questions.ofTask(taskId).flatMap(({ id, question, answer, answeredBy }) => (answer === null || answeredBy === null ? [] : [{ id, question, answer, answeredBy }]));
    return own.length === 0 ? [] : [{ taskId, own }];
  });
  const count = 2 * answered.reduce((sum, { own }) => sum + own.length, 0);
  const max = Math.max(BRIEF_TEXT_MIN, Math.min(BRIEF_TEXT_MAX, Math.floor(BRIEF_TEXTS_MAX / count)));
  return new Map(answered.map(({ taskId, own }) => [taskId, { questions: { means: ANSWERS_MEAN, answered: own.map(({ answeredBy, ...texts }) => ({ ...shownTexts(texts, max), answeredBy })) } }]));
}

// --- question_ask -------------------------------------------------------------------------

export const questionAskSchema: InputSchema = {
  type: "object",
  properties: {
    question: { type: "string", description: "The question, with what the planner needs to answer it: what you found, and what each answer changes.", pattern: NOT_BLANK },
    options: { type: "array", description: "The answers you see, when there are some to choose from.", items: { type: "string", pattern: NOT_BLANK }, minItems: 2 },
    recommended: { type: "string", description: "The answer you recommend; one of options when you give them.", pattern: NOT_BLANK },
  },
  required: ["question"],
  additionalProperties: false,
};

export type QuestionAskResult = { id: string; next: string };

const IN_THE_REPORT = "finish what you can without the answer, then end with the question in your report";

export function questionAsk(store: Store, actor: Actor, input: unknown, context: OperationContext): QuestionAskResult {
  const { question, options, recommended } = validateInput<{ question: string; options?: string[]; recommended?: string }>("question_ask", questionAskSchema, input);
  if (options !== undefined && recommended !== undefined && !options.includes(recommended)) {
    throw new HandlerError("invalid_input", `recommended must be one of options, got ${JSON.stringify(recommended)}`);
  }
  const run = actor.kind === "agent" && actor.session !== undefined ? store.claimedRun(actor.session) : null;
  if (run === null || actor.kind !== "agent" || run.role !== actor.role || conversationOf(store, context.projectDir, run) === null) {
    throw refused(`this run cannot be continued with an answer: only a role \`tmb role start\` started, on a host tmb can resume, can ask midway. Do not wait; ${IN_THE_REPORT}`);
  }
  const earlier = store.questions.ofRun(run.id);
  if (earlier !== null) throw refused(`this run asked already (${JSON.stringify(earlier.question)}), and a run asks one question; end your turn now, and the answer comes as your next prompt`);
  if (run.endedAt !== null) throw refused(`run ${run.id} of the ${run.role} is not running any more, so no answer would reach it; ${IN_THE_REPORT}`);
  const over = store.questions.over({ runId: run.id, askedAt: new Date().toISOString() });
  if (over !== null) throw refused(`nothing would wait for the answer: ${overText(over)}; ${IN_THE_REPORT}`);
  const { id } = store.questions.ask(actor, { runId: run.id, question, options, recommended });
  return { id, next: "The question is saved. End your turn now, with nothing half done that you can finish and no further tool call for the work it holds up. The answer comes as your next prompt in this conversation." };
}

// --- question_answer ----------------------------------------------------------------------

export const questionAnswerSchema: InputSchema = {
  type: "object",
  properties: {
    id: { type: "string", description: "The question's id, as the role's start printed it, or as its brief shows it.", pattern: RECORD_ID },
    answer: { type: "string", description: "The answer, whole: the role reads it as its next prompt.", pattern: NOT_BLANK },
    answered_by: { type: "string", description: "Whose answer it is: user only when the user gave it, planner for your own, a recommendation taken included.", enum: ANSWERED_BY },
  },
  required: ["id", "answer", "answered_by"],
  additionalProperties: false,
};

/** The answer as saved, with `command`, the shell command that continues the role, `argv` its words, and `folder` where it runs. */
export type QuestionAnswerResult = { id: string; question: string; answer: string; answeredBy: AnsweredBy; host: string; folder: string; command: string; argv: string[]; next: string };

export function questionAnswer(store: Store, actor: Actor, input: unknown, context: OperationContext): QuestionAnswerResult {
  const { id: given, answer, answered_by } = validateInput<{ id: string; answer: string; answered_by: AnsweredBy }>("question_answer", questionAnswerSchema, input);
  const { question, run } = askedQuestion(store, given);
  const over = store.questions.over(question);
  if (over !== null) throw refused(`question ${question.id} takes no answer: ${overText(over)}`);
  if (question.answer !== null) {
    throw refused(`question ${question.id} was answered by the ${question.answeredBy} already: ${JSON.stringify(question.answer)}; continue the ${run.role} with \`${continueCommand(store, question, context.tmbCommand)}\``);
  }
  const conversation = conversationOf(store, context.projectDir, run);
  if (conversation === null) throw refused(`this tmb cannot go on with the conversation of run ${run.id}; start the ${run.role} again with the answer in its instructions`);
  const { host, folder } = conversation;
  store.questions.answer(actor, question.id, answer, answered_by);
  const argv = continueArgv(run.role, question.id, context.tmbCommand);
  return {
    id: question.id,
    question: question.question,
    answer,
    answeredBy: answered_by,
    host,
    folder,
    command: argv.map(shellWord).join(" "),
    argv,
    next: `Run command in folder, in the background: the ${run.role} goes on in the same conversation with this answer. For a start on the API, --max-usd <amount> sets another limit than the last start's.`,
  };
}

/** A question in the record with the run that asked it; refused when the id names none. */
export function askedQuestion(store: Store, id: string): { question: Question; run: Run } {
  const question = store.questions.get(id.toUpperCase());
  if (question === null) throw new HandlerError("not_found", `no question ${id} is in this project's record; a task's or a feature branch's brief shows the one that waits`);
  return { question, run: store.getRun(question.runId)! };
}

// --- What `tmb role start` prints ---------------------------------------------------------

/** What a start prints in place of its host's last answer when its run ended to wait for an answer: the question, its options and what to do next; null when it did not. */
export function waitingQuestionText(projectDir: string, runId: string): string | null {
  const opened = openProjectStore(projectDir, { create: false });
  if (!opened.ok) return null;
  const { store } = opened;
  try {
    const run = store.getRun(runId);
    const question = run?.stopCause === "input_required" ? store.questions.ofRun(runId) : null;
    if (run === null || question === null || store.questions.over(question) !== null) return null;
    const { options, recommended } = question;
    const listed = (options ?? (recommended === null ? [] : [recommended])).map((option) => `- ${option}${option === recommended ? " (recommended)" : ""}`);
    const next =
      question.answer !== null
        ? `It is answered. Continue the ${run.role} with \`${continueCommand(store, question)}\`.`
        : `Next: answer it with the question_answer tool, with id ${question.id}, your answer, and answered_by planner or user. The tool gives the command that continues the ${run.role} in the same conversation. Answer from the spec and the record when they settle it, and ask the user when the decision is theirs.`;
    return [`The ${run.role} asks a question and waits for the answer:`, question.question, ...(listed.length === 0 ? [] : [`Options:\n${listed.join("\n")}`]), next].join("\n\n");
  } finally {
    store.close();
  }
}
