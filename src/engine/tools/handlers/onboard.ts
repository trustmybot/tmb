// Onboard's questionnaire through the record's tools: the planner reads the Human's questions,
// laid out for its host's question UI, shows them, and passes every answer back in one call. The
// workflow is no question: the planner applies the one branching_strategy_scan recommends.
import type { Permission } from "../../gates/index.ts";
import {
  AnswerError,
  type Answers,
  askedReads,
  checkOnboardAnswer,
  type ListsGiven,
  listsGiven,
  type ListsRead,
  listsReads,
  ONBOARD,
  type OnboardAnswers,
  onboardAnswers,
  onboardQuestionnaire,
  onboardQuestionOf,
  type OnboardRecommended,
  onboardRecommended,
  type Question,
  type Questionnaire,
  remoteListsOf,
  sessionQuestions,
} from "../../session/index.ts";
import { mergedRoleModels, sameRoleModel } from "../../team/index.ts";
import {
  type HostRoleModels,
  keepRemoteLists,
  keptListsOf,
  listsSource,
  markTaken,
  type RemoteListsReader,
  readSettings,
  reposWithNoLabels,
  SettingError,
  type Settings,
  writeSetting,
} from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, validateInput } from "../input.ts";
import { type ProjectSetting, emptySettings } from "./settings.ts";

// --- settings_questions --------------------------------------------------------------------

export const onboardQuestionsSchema: InputSchema = { type: "object", properties: {}, required: [], additionalProperties: false };

export type OnboardQuestionsResult = {
  questionnaire: string;
  /** The questions for the Human, laid out for the host's question UI; as tmb words them when the host has none. */
  ask: unknown;
  /** What to do with the answers. */
  then: string;
  /** tmb's values for the empty settings that have no question here, as settings_set takes them. */
  recommended: OnboardRecommended;
  /** What to do with `recommended` and the workflow; left out when nothing without a question is left to apply. */
  no_question?: string;
  /** Why the lists of these repos are not asked about yet, to pass on to the Human; left out when none is. */
  unread_lists?: string;
};

/** The Human's questions as `settings` holds them, with the host's advice on models and the lists kept for the repos with none. */
function wholeQuestionnaire(store: Store, settings: Settings, context: OperationContext): Questionnaire {
  return onboardQuestionnaire(context.projectDir, settings, { models: context.modelAdvice, host: context.host, lists: listsReads(store, context.projectDir, settings) });
}

/** The most one settings_questions waits for every repo's lists together. */
export const LISTS_READ_TIMEOUT_MS = 8_000;

/**
 * Reads the lists of every repo with no label list, all at once under one time limit, and keeps
 * each. Returns, by repo, why one has no kept list to ask about.
 */
async function readLists(store: Store, actor: Actor, settings: Settings, context: OperationContext, reader: RemoteListsReader): Promise<{ repo: string | null; why: string }[]> {
  const stop = new AbortController();
  const limit = context.remoteListsTimeoutMs ?? LISTS_READ_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ ok: false; why: string }>((resolve) => {
    timer = setTimeout(() => {
      stop.abort();
      resolve({ ok: false, why: `the remote did not answer within ${limit / 1000} s` });
    }, limit);
  });
  try {
    const unread = await Promise.all(
      reposWithNoLabels(settings).map(async (repo) => {
        const { dir, issueRemote, remote } = listsSource(context.projectDir, settings, repo);
        if (remote === null) return { repo, why: "it has no GitHub remote" };
        const answer = await Promise.race([reader(dir, issueRemote, stop.signal).catch((error) => ({ ok: false as const, why: error instanceof Error ? error.message : String(error) })), late]);
        if (!answer.ok) return keptListsOf(store, context.projectDir, settings, repo) === null ? { repo, why: answer.why } : null;
        store.mirror.remoteOf(actor, remote, repo ?? ".");
        keepRemoteLists(store, remote, answer.lists);
        return null;
      }),
    );
    return unread.filter((one) => one !== null);
  } finally {
    clearTimeout(timer);
  }
}

/** A repo with tmb's own labels takes them with no question: its lists, as settings_set takes them. */
function recommendedLists(settings: Settings, reads: readonly ListsRead[]): Pick<OnboardRecommended, "labels" | "types" | "fields" | "repos"> {
  const asked = askedReads(reads);
  const given: ListsGiven[] = reads.filter((read) => !asked.includes(read)).map((read) => remoteListsOf(settings, read));
  if (given.length === 0) return {};
  if (settings.repos === null) {
    const { repo: _, ...lists } = given[0]!;
    return lists;
  }
  // A repo's entry replaces its own, so it carries the rest of it; settings_set keeps its branching strategy by itself.
  return { repos: Object.fromEntries(given.map(({ repo, ...lists }) => { const { branching_strategy: _, ...policy } = settings.repos![repo!]!; return [repo!, { ...policy, ...lists }]; })) };
}

/** What the planner does with the empty settings no question covers: apply its own values, the workflow among them. */
function noQuestionText(empty: readonly ProjectSetting[], lists: boolean): string {
  const lines: string[] = [];
  if (lists) lines.push("Apply the lists in `recommended` with settings_set as they are: they are tmb's own, as the remote holds them.");
  if (empty.some((name) => name !== "branching_strategy")) {
    lines.push(
      "Apply `recommended` with settings_set, changed where what you read of the project says otherwise, " +
        "with the shared folders you name from the repo's own toolchain: the folders its install step fills, such as node_modules or .venv, as paths inside the repo. " +
        "Then install the dependencies in the main folder.",
    );
  }
  if (empty.includes("branching_strategy")) {
    lines.push("Run branching_strategy_scan, judge its preset, and set it as branching_strategy with settings_set.");
  }
  return `The Human gets no question for these. ${lines.join(" ")} Tell the Human what you applied and why.`;
}

export async function onboardQuestions(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<OnboardQuestionsResult> {
  validateInput("settings_questions", onboardQuestionsSchema, input);
  const settings = readSettings(store);
  // With no one to ask, nothing is read from the remote and no list is offered.
  const attended = context.unattended !== true;
  const unread = attended && context.remoteLists !== undefined ? await readLists(store, actor, settings, context, context.remoteLists) : [];
  const reads = attended ? listsReads(store, context.projectDir, settings) : [];
  const whole = onboardQuestionnaire(context.projectDir, settings, { models: context.modelAdvice, host: context.host, lists: reads });
  const session = sessionQuestions(whole);
  const empty = emptySettings(settings);
  const lists = recommendedLists(settings, reads);
  const recommended = { ...onboardRecommended(whole, settings), ...lists };
  const hasLists = Object.keys(lists).length > 0;
  const noQuestion = {
    ...(empty.length === 0 && !hasLists ? {} : { no_question: noQuestionText(empty, hasLists) }),
    ...(unread.length === 0
      ? {}
      : { unread_lists: `The lists on the remote are not asked about for ${unread.map(({ repo, why }) => `${repo ?? "this repo"} (${why})`).join("; ")}. A later settings_questions asks once they can be read.` }),
  };
  // With no one to answer, no question is asked: each one here is the Human's alone.
  if (context.unattended === true) {
    return {
      questionnaire: ONBOARD,
      ask: [],
      then: "No one can answer in this run, so ask nothing and store no answer: what is stored stays. The Human answers these questions in a session they attend, or sets the values in .tmb/config.toml.",
      recommended,
      ...noQuestion,
    };
  }
  return {
    questionnaire: ONBOARD,
    ask: context.questionUi === undefined ? session.questions : context.questionUi.layOut(session),
    then:
      "Show the Human every question as it is written, all of them before you store anything, then pass all their answers to settings_answer in one call: " +
      (context.questionUi === undefined ? "each under its question's id" : "each under its question's text, as the question UI gave it, or under its question's id, which still matches when the text changed") +
      ". An answer is the Human's own: never answer for them, and leave out a question they did not answer.",
    recommended,
    ...noQuestion,
  };
}

// --- settings_answer -----------------------------------------------------------------------

export const onboardAnswerSchema: InputSchema = {
  type: "object",
  properties: {
    answers: {
      type: "object",
      description: "Each answer under its question's text or id: the label(s) picked or text typed.",
      additionalProperties: {},
    },
  },
  required: ["answers"],
  additionalProperties: false,
};

export type OnboardAnswerResult = { stored: string[]; unchanged: string[] };

/** Storing an answer is setting what it is for; no answer sets the branching strategy. */
export const ONBOARD_ANSWER_PERMISSIONS: readonly Permission[] = ["settings.set"];

/** The ids of the workflow card and the question that set the branching strategy before it, neither asked now: `workflow`, `review_mode`, or either with `:<repo>`. */
function isWorkflowAnswer(id: string): boolean {
  const kind = id.includes(":") ? id.slice(0, id.indexOf(":")) : id;
  return kind === "workflow" || kind === "review_mode";
}

/** Writes each repo's lists: under repos in a workspace, else the project's. Returns whether anything changed. */
function writeLists(store: Store, actor: Actor, given: readonly ListsGiven[]): boolean {
  const { repos } = readSettings(store);
  if (repos === null) {
    const writes = given.flatMap(({ repo: _, ...lists }) => Object.entries(lists).map(([name, value]) => writeSetting(store, actor, name as keyof typeof lists, value)));
    return writes.includes(true);
  }
  const next = { ...repos };
  for (const { repo, ...lists } of given) next[repo!] = { ...next[repo!]!, ...lists };
  return writeSetting(store, actor, "repos", next);
}

/**
 * Stores the Human's answers to onboard's questions: all of them, or none when one is not an
 * answer its question takes. The record names the caller.
 */
export function onboardAnswer(store: Store, actor: Actor, input: unknown, context: OperationContext): OnboardAnswerResult {
  const { answers: given } = validateInput<{ answers: Record<string, unknown> }>("settings_answer", onboardAnswerSchema, input);
  if (Object.keys(given).length === 0) throw new HandlerError("invalid_input", "settings_answer needs at least one answer; settings_questions gives the questions");
  const workflow = Object.keys(given).find(isWorkflowAnswer);
  if (workflow !== undefined) {
    throw new HandlerError(
      "invalid_input",
      `${JSON.stringify(workflow)} is no question: the planner applies the preset branching_strategy_scan recommends with settings_set, as branching_strategy or repos.<repo>.branching_strategy. Nothing was stored.`,
    );
  }
  const settings = readSettings(store);
  const questionnaire = sessionQuestions(wholeQuestionnaire(store, settings, context));
  const reads = listsReads(store, context.projectDir, settings);
  const byId = new Map<string, Question>(questionnaire.questions.map((question) => [question.id, question]));
  const checked: Answers = {};
  let answers: OnboardAnswers;
  try {
    const read: Record<string, unknown> = context.questionUi === undefined ? given : context.questionUi.readAnswers(questionnaire, given);
    for (const [id, answer] of Object.entries(read)) {
      const question = byId.get(id);
      if (question === undefined) {
        throw new AnswerError(`${JSON.stringify(id)} is not one of the questions settings_questions gave; they are ${[...byId.keys()].join(", ")}`);
      }
      checked[id] = checkOnboardAnswer(question, answer);
    }
    answers = onboardAnswers(checked);
  } catch (error) {
    if (error instanceof AnswerError) throw new HandlerError("invalid_input", `${error.message} Nothing was stored.`);
    throw error;
  }
  const stored: string[] = [];
  const unchanged: string[] = [];
  try {
    store.transaction(() => {
      // The roles' models are one setting: each answered role's pair changes in the map of the host that offered it, and the others stay.
      const before: HostRoleModels | null = readSettings(store).role_models;
      const roles = Object.keys(answers.role_models);
      if (roles.length > 0 && context.host === undefined) throw new HandlerError("invalid_input", "a model is recorded under the host that offered it, and this call names no host. Nothing was stored.");
      const host = context.host ?? "";
      if (roles.length > 0) writeSetting(store, actor, "role_models", mergedRoleModels(before, host, answers.role_models));
      const after = readSettings(store).role_models;
      const listsChanged = answers.lists === undefined ? false : writeLists(store, actor, listsGiven(settings, reads, answers.lists));
      if (listsChanged) markTaken(store, actor, context.projectDir);
      const roleChanged = (role: string) => {
        const was = before?.[host]?.[role];
        const now = after?.[host]?.[role];
        return before === null || (was === undefined ? now !== undefined : now === undefined || !sameRoleModel(was, now));
      };
      for (const id of Object.keys(checked)) {
        const question = onboardQuestionOf(id)!;
        const wrote =
          id === "issue_sync" ? writeSetting(store, actor, "issue_sync", answers.issue_sync) : id === "lists" ? listsChanged : question.kind === "role_model" ? roleChanged(question.about!) : false;
        (wrote ? stored : unchanged).push(byId.get(id)!.topic);
      }
    });
  } catch (error) {
    if (error instanceof SettingError) throw new HandlerError("invalid_input", `${error.message} Nothing was stored.`);
    throw error;
  }
  return { stored, unchanged };
}
