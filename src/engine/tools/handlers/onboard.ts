// Onboard's questionnaire through the record's tools: the planner reads the Human's questions,
// picks those worth asking, shows them laid out for its host's question UI, and passes every answer back in one call.
import { type AddedGate, addGateLine, type Permission } from "../../gates/index.ts";
import { runningName } from "../../platform/index.ts";
import {
  accountBelongs,
  AnswerError,
  answersTaken,
  type Answers,
  type AskedGroup,
  checkOnboardAnswer,
  hooksAnswered,
  isModelQuestion,
  type ListsGiven,
  LOCAL_MODEL_CHOICE,
  listsGiven,
  listsReads,
  type MayAsk,
  mayAsk,
  ONBOARD,
  type OnboardAnswers,
  onboardAnswers,
  onboardQuestionnaire,
  onboardQuestionId,
  onboardQuestionOf,
  type OnboardRecommended,
  onboardRecommended,
  pickedGroups,
  PUSH_GATE_TOPIC,
  type Question,
  type Questionnaire,
  recommendedLists,
  refusedAnswer,
  remoteDefaults,
  SETUP_LIMITS,
  type SetupGroup,
  type SetupGroupName,
  setupGroups,
  signedInLogins,
} from "../../session/index.ts";
import { type FoundLocalServer, isSessionModel, mergedRoleModels, sameRoleModel, withStoredBilling } from "../../team/index.ts";
import {
  ACCOUNT_PATTERN,
  changedSync,
  type HostRoleModels,
  hostNameOf,
  hostTakesServer,
  keepRemoteLists,
  KEY_BELONGS,
  keyShapeRefusal,
  keptListsOf,
  knownModelsOf,
  listRepos,
  listsSource,
  NOT_REPEATED,
  type RemoteListsReader,
  readSettings,
  repoDirOf,
  reposWithNoLabels,
  roleModelText,
  SettingError,
  type Settings,
  settingsOf,
  syncAnswered,
  type SyncPreset,
  writeSetting,
} from "../../workspace/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { answersById, AS_TEXT_FIELD, asShown, byQuestion, lastAsText, withQuestions } from "./asked-questions.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, validateInput } from "../input.ts";
import { type ProjectSetting, emptySettings, refusingWithoutKeys } from "./settings.ts";

// --- settings_questions --------------------------------------------------------------------

export const onboardQuestionsSchema: InputSchema = {
  type: "object",
  properties: {
    ask: { type: "array", items: { type: "string" }, description: `The ids to ask, picked from may_ask, at most ${SETUP_LIMITS.questions} of each group; left out, nothing is laid out. When the user wants another model: role_model:worker, role_model:reviewer.` },
    as_text: AS_TEXT_FIELD,
  },
  required: [],
  additionalProperties: false,
};

export type OnboardQuestionsResult = {
  questionnaire: string;
  /** What the Human may be asked, by group and in rank order; only on a call that picks nothing. */
  may_ask?: { group: SetupGroupName; questions: MayAsk[] }[];
  /**
   * The questions picked, `{ group, show }` for each group: `show` is laid out for the host's question UI, or numbered text
   * when the host has none or the call asks for it. Where a form was not answered, its one group's text.
   */
  ask?: unknown;
  /** What the user answered in a form, by question id, as settings_answer takes it; only where a form asked. */
  answers?: Answers;
  /** What to do next: with may_ask, or with the answers. */
  then: string;
  /** tmb's values for the unset settings, as settings_set takes them. */
  recommended: OnboardRecommended;
  /** What to do with `recommended`; left out when nothing is left to apply. */
  no_question?: string;
  /** Why no lists are recommended for these repos yet, to pass on to the Human; left out when none is. */
  unread_lists?: string;
};

/**
 * The logins to propose as the account, as the setting takes them: those `gh` is signed in as on the repos with none of their
 * own. A first onboarding comes before any poll, so the login the read of a repo's lists kept counts where no poll learnt one.
 */
function proposedLogins(store: Store, projectDir: string, settings: Settings): string[] {
  const polled = new Map(signedInLogins(store, projectDir, settings).map(({ repo, login }) => [repo, login]));
  const known = listRepos(settings)
    .filter((repo) => settingsOf(settings, repo).account === null)
    .map((repo) => polled.get(repo) ?? keptListsOf(store, projectDir, settings, repo)?.lists.viewer?.login);
  return [...new Set(known)].filter((login) => login !== undefined).filter((login) => new RegExp(ACCOUNT_PATTERN).test(login));
}

/** The Human's questions as `settings` holds them, with the host's advice on models, any local models found and the lists kept for the repos with none. */
function wholeQuestionnaire(store: Store, settings: Settings, context: OperationContext, more: { answering?: boolean; answered?: readonly string[]; localModels?: readonly FoundLocalServer[] } = {}): Questionnaire {
  return onboardQuestionnaire(context.projectDir, settings, {
    models: context.modelAdvice,
    host: context.host,
    lists: listsReads(store, context.projectDir, settings),
    accountBelongs: accountBelongs(store, context.projectDir, settings),
    logins: proposedLogins(store, context.projectDir, settings),
    ...more,
  });
}

/** The most one settings_questions waits for every repo's lists together. */
export const LISTS_READ_TIMEOUT_MS = 8_000;

/**
 * Reads the lists of every repo with no label list, all at once under one time limit, and keeps
 * each. Returns, by repo, why one has no kept list to recommend from.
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

/** The lists setup recommends, as settings_set takes them. */
function listsValues(settings: Settings, given: readonly ListsGiven[]): Pick<OnboardRecommended, "labels" | "types" | "fields" | "repos"> {
  if (given.length === 0) return {};
  if (settings.repos === null) {
    const { repo: _, ...lists } = given[0]!;
    return lists;
  }
  // A repo's entry replaces its own, so it carries the rest of it.
  return { repos: Object.fromEntries(given.map(({ repo, ...lists }) => [repo!, { ...settings.repos![repo!]!, ...lists }])) };
}

/** What the planner does with `recommended`: `defaults` names its values that are tmb's own, `empty` the project settings the planner may judge otherwise. */
function noQuestionText(empty: readonly ProjectSetting[], defaults: readonly string[], mentionsReason: string | undefined): string {
  const lines: string[] = [];
  if (defaults.length > 0) lines.push(`Set ${defaults.map((name) => `\`${name}\``).join(", ")} as given: tmb's defaults, which need no word of the user's.`);
  if (mentionsReason !== undefined) lines.push(`Its mentions_from is so because ${mentionsReason}.`);
  if (empty.length > 0) {
    lines.push(
      "Change the base branch and the checks where what you read of the project says otherwise, " +
        "and add the shared folders you name from the repo's own toolchain: the folders its install step fills, such as node_modules or .venv, as paths inside the repo. " +
        "Then install the dependencies in the main folder.",
    );
  }
  return `Apply \`recommended\` with settings_set, without what you ask the user. ${lines.join(" ")} Tell the user what you applied and why, and that you change any of it when they ask.`;
}

export async function onboardQuestions(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<OnboardQuestionsResult> {
  const { ask, as_text } = validateInput<{ ask?: string[]; as_text?: boolean }>("settings_questions", onboardQuestionsSchema, input);
  const settings = readSettings(store);
  // With no one to ask, nothing is read from the remote and no default the user may want otherwise is offered.
  const attended = context.unattended !== true;
  const unread = attended && context.remoteLists !== undefined ? await readLists(store, actor, settings, context, context.remoteLists) : [];
  // Only a question about models needs the search, so a plain call makes none.
  const searches = attended && ask?.some(isModelQuestion) === true && context.host !== undefined && hostTakesServer(context.host);
  const localModels = searches ? await context.localModels?.(settings.role_models) : undefined;
  const whole = wholeQuestionnaire(store, settings, context, { localModels });
  const empty = emptySettings(settings);
  const remote = attended ? remoteDefaults(whole, settings) : { values: {} };
  const defaults = attended ? { ...remote.values, ...listsValues(settings, recommendedLists(settings, listsReads(store, context.projectDir, settings))) } : {};
  const recommended = { ...onboardRecommended(whole, settings), ...defaults };
  const noQuestion = {
    ...(empty.length === 0 && Object.keys(defaults).length === 0 ? {} : { no_question: noQuestionText(empty, Object.keys(defaults), remote.mentionsReason) }),
    ...(unread.length === 0
      ? {}
      : { unread_lists: `Which issue lists to use is not settled for ${unread.map(({ repo, why }) => `${repo ?? "this repo"} (${why})`).join("; ")}. A later settings_questions recommends them once they can be read.` }),
  };
  // With no one to answer, no question is asked: each one here is the Human's alone.
  if (!attended) {
    return {
      questionnaire: ONBOARD,
      may_ask: [],
      then: "No one can answer in this run, so ask nothing and store no answer: what is stored stays. The user settles the rest in a session they attend, or sets the values in .tmb/config.toml.",
      recommended,
      ...noQuestion,
    };
  }
  const groups = setupGroups(whole, context.projectDir, settings);
  if (ask === undefined || ask.length === 0) {
    return {
      questionnaire: ONBOARD,
      may_ask: groups.map(({ group, questions }) => ({ group, questions: questions.map(mayAsk) })),
      then: groups.length === 0 ? "There is nothing to ask the user, so ask nothing." : HOW_TO_JUDGE,
      recommended,
      ...noQuestion,
    };
  }
  return askPicked(picked(groups, ask, whole.questions.filter(({ id }) => isModelQuestion(id))), { questionnaire: ONBOARD, ask: null, then: "", recommended, ...noQuestion }, context, as_text);
}

/** How the planner picks from may_ask. */
const HOW_TO_JUDGE =
  "may_ask is what the user may be asked, by group, the most harmful to get wrong first; sets is what tmb sets, null for no value. " +
  "Ask only where neither tmb nor what you read of the project gives a value, or where what you read makes tmb's value doubtful and a wrong one would do harm, " +
  "such as recent pull requests merging into another branch than the remote's default. Else ask nothing, and never fill a group for its own sake. " +
  `To ask, call settings_questions again with ask, the ids you picked: at most ${SETUP_LIMITS.groups} groups, ${SETUP_LIMITS.questions} questions each.`;

function picked(groups: readonly SetupGroup[], ids: readonly string[], models: readonly Question[]): AskedGroup[] {
  try {
    return pickedGroups(groups, ids, models);
  } catch (error) {
    if (error instanceof AnswerError) throw new HandlerError("invalid_input", `settings_questions: ${error.message}`);
    throw error;
  }
}

/** Lays out the picked groups apart. A form shows one group, as its answers end the call, and `then` says to ask the other next. */
async function askPicked(groups: readonly AskedGroup[], answer: OnboardQuestionsResult, context: OperationContext, asText: boolean | undefined): Promise<OnboardQuestionsResult> {
  const inForm = asText !== true && context.askInForms !== undefined;
  const left = inForm ? groups.slice(1).flatMap(({ questions }) => questions.map(({ id }) => id)) : [];
  const after = left.length === 0 ? "" : ` Then call settings_questions again with ask ${JSON.stringify(left)}, the questions still to ask.`;
  const then = (under: string) =>
    `Show the user every question of ask as it is written, one group after the other, all of them before you store anything, then pass all their answers to settings_answer in one call: ${under}` +
    `. An answer is the user's own: never answer for them, and leave out a question they did not answer.${after}`;
  const laidOut = ({ questions }: AskedGroup) =>
    withQuestions<OnboardQuestionsResult>(
      {
        questionnaire: { name: ONBOARD, questions },
        answer,
        step: {
          field: "then",
          ui: then("each under its question's text, as the question UI gave it, or under its question's id, which still matches when the text changed"),
          text: then("each under its question's id"),
        },
        form: {
          before: "",
          answered:
            "The user answered in a form: answers holds what they picked or typed, by question id. Pass it to settings_answer as it is, in one call; never change an answer. " +
            `A question that is not in it was left as it is, and with none in it there is nothing to store.${after}`,
        },
      },
      context,
      asText,
    );
  if (inForm) return laidOut(groups[0]!);
  const shown = [];
  for (const group of groups) shown.push({ group: group.group, result: await laidOut(group) });
  return { ...shown[0]!.result, ask: shown.map(({ group, result }) => ({ group, show: result.ask })) };
}

// --- settings_answer -----------------------------------------------------------------------

export const onboardAnswerSchema: InputSchema = {
  type: "object",
  properties: {
    answers: {
      type: "object",
      description: "Each answer under its question's text or id: the label(s) picked, number(s) only of the numbered text, or text typed.",
      additionalProperties: {},
    },
  },
  required: ["answers"],
  additionalProperties: false,
};

/** An answer not stored: its question's id, left out for one under no question's text or id, and why, with the answers the question takes. */
export type RefusedAnswer = { id?: string; why: string };
/** `refused`: the answers not stored, left out when there is none. `next`: what to do now, left out when nothing follows. */
export type OnboardAnswerResult = {
  stored: string[];
  unchanged: string[];
  /** After a yes to tmb's line in another tool's pre-push hook: for each repo the question named, whether the push gate is on now, and what was done or why it is off. */
  push_gate?: Pick<AddedGate, "dir" | "on" | "said">[];
  refused?: RefusedAnswer[];
  next?: string;
};

/** Storing an answer is setting what it is for. */
export const ONBOARD_ANSWER_PERMISSIONS: readonly Permission[] = ["settings.set"];

/** The ids of the workflow card and the question before it, neither asked now: `workflow`, `review_mode`, or either with `:<repo>`. */
function isWorkflowAnswer(id: string): boolean {
  const kind = id.includes(":") ? id.slice(0, id.indexOf(":")) : id;
  return kind === "workflow" || kind === "review_mode";
}

/** Writes the project's own base branch, checks and shared folders, or a repo's into its entry of `repos`. Returns the ids of the answers that changed something. */
function writeRepoAnswers(store: Store, actor: Actor, answers: OnboardAnswers): Set<string> {
  const wrote = new Set<string>();
  for (const kind of ["base_branch", "checks", "shared_folders"] as const) {
    if (answers[kind] !== undefined && forAnswer(kind, () => writeSetting(store, actor, kind, answers[kind]))) wrote.add(kind);
    for (const [repo, given] of Object.entries(answers.repos)) {
      const repos = readSettings(store).repos!;
      const id = onboardQuestionId(kind, repo);
      if (given[kind] !== undefined && forAnswer(id, () => writeSetting(store, actor, "repos", { ...repos, [repo]: { ...repos[repo]!, [kind]: given[kind] } }))) wrote.add(id);
    }
  }
  return wrote;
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
 * Stores how much comes in, as settings_set does. `custom` is offered only while it is in force, so
 * picking it changes no value; it is written only where nothing yet says the question was answered.
 * Any preset turns sync on, by dropping an `enabled` that is false.
 */
function writePreset(store: Store, actor: Actor, preset: SyncPreset): boolean {
  const { sync } = readSettings(store);
  const turnsOn = sync?.enabled === false;
  const { enabled: _, ...others } = sync ?? {};
  const start = turnsOn ? others : sync;
  if (preset === "custom" && syncAnswered(start)) return turnsOn && writeSetting(store, actor, "sync", start);
  return writeSetting(store, actor, "sync", changedSync(start, { preset }));
}

/** The answer to a question that a setting refuses only once it is stored beside the others. */
class UnstorableAnswer extends Error {
  constructor(
    readonly id: string,
    readonly why: string,
  ) {
    super(why);
  }
}

/** A refusal with the answers its question takes, which one of a setting's own does not name. */
function withItsAnswers(why: string, question: Question): string {
  const taken = answersTaken(question);
  return why.includes(taken) ? why : `${why}${why.endsWith(".") ? "" : "."} ${taken}`;
}

/**
 * Stores the Human's answers to onboard's questions: each one its question takes, with those it
 * refuses named beside them. With none to store, the refusal is an error. The record names the caller.
 */
export function onboardAnswer(store: Store, actor: Actor, input: unknown, context: OperationContext): OnboardAnswerResult {
  return refusingWithoutKeys(() => storeAnswers(store, actor, input, context));
}

function storeAnswers(store: Store, actor: Actor, input: unknown, context: OperationContext): OnboardAnswerResult {
  const { answers: given } = validateInput<{ answers: Record<string, unknown> }>("settings_answer", onboardAnswerSchema, input, {
    answers: `answers must be an object, {<question's text or id>: <answer>}; ${NOT_REPEATED}. Nothing was stored.`,
  });
  if (Object.keys(given).length === 0) throw new HandlerError("invalid_input", "settings_answer needs at least one answer; settings_questions gives the questions");
  const settings = readSettings(store);
  const questionnaire = asShown(wholeQuestionnaire(store, settings, context, { answering: true, answered: Object.keys(given) }), context);
  const byId = new Map<string, Question>(questionnaire.questions.map((question) => [question.id, question]));
  const checked: Answers = {};
  const refused: RefusedAnswer[] = [];
  for (const { id: about, given: its } of byQuestion(questionnaire, given, context)) {
    try {
      const workflow = Object.keys(its).find(isWorkflowAnswer);
      if (workflow !== undefined) throw new AnswerError(`${workflow.split(":", 1)[0]} is no question: there is nothing to choose.`);
      for (const [id, answer] of Object.entries(answersById(questionnaire, its, context))) {
        const question = byId.get(id);
        if (question === undefined) {
          throw new AnswerError(`an answer is under an id that is not one of the questions settings_questions gave; they are ${[...byId.keys()].join(", ")}. The id given is not repeated here, as it may be a key pasted by mistake.`);
        }
        checked[id] = checkOnboardAnswer(question, answer);
      }
    } catch (error) {
      if (!(error instanceof AnswerError)) throw error;
      const belongs = keyShapeRefusal(its) === null ? "" : ` Text with the shape of a key was given: ${KEY_BELONGS}.`;
      refused.push({ ...(about === null ? {} : { id: about }), why: `${error.message}${belongs}` });
    }
  }
  if (context.unattended === true) {
    const ids = [...Object.keys(checked), ...refused.flatMap(({ id }) => id ?? [])];
    if (ids.some((id) => onboardQuestionOf(id)!.kind === "host_billing")) {
      throw new HandlerError("refused", "only the user answers host_billing, and no one can answer in this run. Nothing was stored.");
    }
    if (ids.some((id) => onboardQuestionOf(id)!.kind === "push_gate")) {
      throw new HandlerError("refused", "only the user says yes to tmb's line in another tool's pre-push hook, and no one can answer in this run. Nothing was stored.");
    }
    if (ids.includes("account")) {
      throw new HandlerError("refused", "only the user says which GitHub login is theirs, and no one can answer in this run. Nothing was stored.");
    }
  }
  const outcome = storeChecked(store, actor, checked, refused, { settings, byId, context });
  const { answers, stored, unchanged } = outcome;
  if (refused.length > 0 && Object.keys(checked).length === 0) {
    const whys = refused.map(({ why }) => (why.endsWith(".") ? why : `${why}.`));
    throw new HandlerError("invalid_input", `${whys.join(" ")} Nothing was stored.`);
  }
  // A hook is a file, not the record's, so its line is written once every answer the record takes is stored.
  const gates = answers.pushGate ? addPushGates(settings, Object.keys(given), context) : [];
  if (gates.some(({ added }) => added)) stored.push(PUSH_GATE_TOPIC);
  else if (Object.keys(checked).some((id) => onboardQuestionOf(id)!.kind === "push_gate")) unchanged.push(PUSH_GATE_TOPIC);
  const askMentions = context.unattended !== true && answers.issue_sync === "participating" && readSettings(store).sync?.mentions_from === undefined;
  const localIds = answers.localToName.map((role) => onboardQuestionId("local_model", role)).filter((id) => !refused.some((one) => one.id === id));
  const next = [
    ...askAgainLines(store, refused.flatMap(({ id }) => id ?? []), context),
    ...(localIds.length === 0 ? [] : [`Nothing is stored yet for a role to run on a local model: call settings_questions with ask ${JSON.stringify(localIds)}${asTextAgain(context)}, which asks which one.`]),
    ...(askMentions ? ["Call settings_questions again: its `recommended` now holds whose mentions count."] : []),
    ...unservedModelLines(answers, context, (role) => stored.includes(byId.get(onboardQuestionId("role_model", role))!.topic)),
  ];
  return {
    stored,
    unchanged,
    ...(gates.length === 0 ? {} : { push_gate: gates.map(({ dir, on, said }) => ({ dir, on, said })) }),
    ...(refused.length === 0 ? {} : { refused: refused.map(({ id, why }) => (id === undefined ? { why } : { id, why: withItsAnswers(why, byId.get(id)!) })) }),
    ...(next.length === 0 ? {} : { next: next.join(" ") }),
  };
}

/** Adds tmb's line to each hook the user's yes covers, those the question named, as each hook is now. */
function addPushGates(settings: Settings, answered: readonly string[], { projectDir, wiredProgram }: OperationContext): AddedGate[] {
  const program = wiredProgram?.() ?? runningName();
  return hooksAnswered(projectDir, settings.repos, answered).map(({ repo }) => addGateLine(repo === null ? projectDir : repoDirOf(projectDir, repo), program, projectDir));
}

/** Has the same text asked again where the session's question tool did not serve the last questions. */
function asTextAgain(context: OperationContext): string {
  const hasUi = context.questionUi !== undefined || context.askInForms !== undefined;
  return hasUi && lastAsText({ name: ONBOARD, questions: [] }, context) === true ? " and as_text true" : "";
}

/** How to ask the refused questions alone again: by settings_questions, or in a message where it no longer asks one. */
function askAgainLines(store: Store, ids: readonly string[], context: OperationContext): string[] {
  if (ids.length === 0 || context.unattended === true) return [];
  const settings = readSettings(store);
  const open = setupGroups(wholeQuestionnaire(store, settings, context), context.projectDir, settings).flatMap(({ questions }) => questions.map(({ id }) => id));
  const asked = ids.filter((id) => open.includes(id) || isModelQuestion(id));
  const inMessage = ids.filter((id) => !asked.includes(id));
  return [
    ...(asked.length === 0 ? [] : [`Ask the user again only what was refused: call settings_questions with ask ${JSON.stringify(asked)}${asTextAgain(context)}.`]),
    ...(inMessage.length === 0 ? [] : [`Ask the user again in a message, with the answers refused gives, and pass each answer under its id: ${inMessage.join(", ")}.`]),
    "Ask no other question again.",
  ];
}

type Stored = { answers: OnboardAnswers; stored: string[]; unchanged: string[] };
type Storing = { settings: Settings; byId: ReadonlyMap<string, Question>; context: OperationContext };

/** Stores the checked answers together. One a setting refuses moves from `checked` to `refused`, and the rest are stored without it. */
function storeChecked(store: Store, actor: Actor, checked: Answers, refused: RefusedAnswer[], storing: Storing): Stored {
  for (;;) {
    try {
      return storeTogether(store, actor, checked, storing);
    } catch (error) {
      if (error instanceof SettingError) throw new HandlerError("invalid_input", `${error.message}. Nothing was stored.`);
      if (!(error instanceof UnstorableAnswer)) throw error;
      delete checked[error.id];
      refused.push({ id: error.id, why: error.why });
    }
  }
}

/** Runs a write of one answer; a setting's refusal of it is the answer's. */
function forAnswer<T>(id: string, write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (error instanceof SettingError) throw new UnstorableAnswer(id, error.message);
    throw error;
  }
}

/** Writes the answered roles' models. A model the host does not know is what the Human typed, so the refusal is the question's own. */
function writeRoleModels(store: Store, actor: Actor, next: HostRoleModels | null, checked: Answers, byId: ReadonlyMap<string, Question>): void {
  try {
    writeSetting(store, actor, "role_models", next);
  } catch (error) {
    const [setting, host, role] = error instanceof SettingError ? (error.keyPath ?? []) : [];
    const id = setting !== "role_models" || role === undefined ? undefined : (["local_model", "role_model"] as const).map((kind) => onboardQuestionId(kind, role)).find((each) => each in checked);
    if (id === undefined) throw error;
    const known = knownModelsOf(host!);
    throw new UnstorableAnswer(id, `${refusedAnswer(byId.get(id)!).message}${known === null ? "" : ` ${host} knows the models ${known.join(", ")}.`}`);
  }
}

function storeTogether(store: Store, actor: Actor, checked: Answers, { settings, byId, context }: Storing): Stored {
  const answers = onboardAnswers(checked);
  const stored: string[] = [];
  const unchanged: string[] = [];
  store.transaction(() => {
    // The roles' models are one setting: each answered role's pair changes in the map of the host that offered it, and the others stay.
    const before: HostRoleModels | null = readSettings(store).role_models;
    const roles = Object.keys(answers.role_models);
    if (roles.length > 0 && context.host === undefined) throw new HandlerError("invalid_input", "a model is recorded under the host that offered it, and this call names no host. Nothing was stored.");
    const host = context.host ?? "";
    // The host's default for a role with no pair changes nothing, so it writes nothing.
    const changes = Object.fromEntries(
      Object.entries(answers.role_models)
        .filter(([role, pair]) => pair !== null || before?.[host]?.[role] !== undefined)
        .map(([role, pair]) => [role, pair === null ? null : withStoredBilling(pair, before?.[host]?.[role])]),
    );
    if (Object.keys(changes).length > 0) writeRoleModels(store, actor, mergedRoleModels(before, host, changes), checked, byId);
    const after = readSettings(store).role_models;
    // Before the preset, which may need it.
    const accountStored = answers.account !== undefined && answers.account.length > 0 && forAnswer("account", () => writeSetting(store, actor, "account", answers.account!));
    // Only a host with no answer is asked about, so each answer here is a new one.
    if (Object.keys(answers.host_billing).length > 0) writeSetting(store, actor, "host_billing", { ...readSettings(store).host_billing, ...answers.host_billing });
    const repoWrites = writeRepoAnswers(store, actor, answers);
    const listsChanged = answers.lists === undefined ? false : writeLists(store, actor, listsGiven(settings, listsReads(store, context.projectDir, settings), answers.lists));
    const roleChanged = (role: string) => {
      const was = before?.[host]?.[role];
      const now = after?.[host]?.[role];
      return was === undefined ? now !== undefined : now === undefined || !sameRoleModel(was, now);
    };
    const wrote = (id: string): boolean => {
      const { kind, about } = onboardQuestionOf(id)!;
      if (id === "account") return accountStored;
      if (id === "issue_sync") return forAnswer(id, () => writePreset(store, actor, answers.issue_sync!));
      if (id === "mentions_from") return forAnswer(id, () => writeSetting(store, actor, "sync", changedSync(readSettings(store).sync, { mentions_from: answers.mentions_from! })));
      if (id === "lists") return listsChanged;
      if (isModelQuestion(id)) return roleChanged(about!);
      return kind === "host_billing" || repoWrites.has(id);
    };
    for (const [id, answer] of Object.entries(checked)) {
      const { kind } = onboardQuestionOf(id)!;
      if (kind === "push_gate" || (kind === "role_model" && answer === LOCAL_MODEL_CHOICE)) continue;
      (wrote(id) ? stored : unchanged).push(byId.get(id)!.topic);
    }
  });
  return { answers, stored, unchanged };
}

/**
 * A line for each model newly stored with no server that nothing shows the host to have, on a host that also takes
 * local ones: it may be a local model's name, which would start on a model the host lacks.
 */
function unservedModelLines(answers: OnboardAnswers, context: OperationContext, isNew: (role: string) => boolean): string[] {
  const { host } = context;
  // A host that lists its models has already refused one it lacks.
  if (host === undefined || !hostTakesServer(host) || knownModelsOf(host) !== null) return [];
  return Object.entries(answers.role_models).flatMap(([role, pair]) => {
    if (pair === null || pair.server !== undefined || isSessionModel(pair) || !isNew(role)) return [];
    if (context.modelAdvice?.choices(role).some((choice) => choice.model === pair.model)) return [];
    return [`The ${role}'s model is stored as ${roleModelText(pair)} with no server, so ${hostNameOf(host)} itself must have it. Tell the user; if it is a model of a local server, answer again with <model> at <server>, such as qwen3:8b at http://127.0.0.1:11434.`];
  });
}
