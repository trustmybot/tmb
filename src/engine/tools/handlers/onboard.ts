// Onboard's questionnaire through the record's tools: the planner reads the Human's questions,
// laid out for its host's question UI, shows them, and passes every answer back in one call.
import type { Permission } from "../../gates/index.ts";
import {
  accountBelongs,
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
  onboardQuestionId,
  onboardQuestionOf,
  type OnboardRecommended,
  onboardRecommended,
  type Question,
  type Questionnaire,
  refusedAnswer,
  remoteListsOf,
  sessionQuestions,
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
import { answersById, AS_TEXT_FIELD, withQuestions } from "./asked-questions.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, validateInput } from "../input.ts";
import { type ProjectSetting, emptySettings, refusingWithoutKeys } from "./settings.ts";

// --- settings_questions --------------------------------------------------------------------

export const onboardQuestionsSchema: InputSchema = { type: "object", properties: { as_text: AS_TEXT_FIELD }, required: [], additionalProperties: false };

export type OnboardQuestionsResult = {
  questionnaire: string;
  /** The questions for the Human, laid out for the host's question UI, or as numbered text when the host has none or the call asks for it. */
  ask?: unknown;
  /** What the user answered in a form, by question id, as settings_answer takes it; only where a form asked. */
  answers?: Answers;
  /** What to do with the answers. */
  then: string;
  /** tmb's values for the empty settings that have no question here, as settings_set takes them. */
  recommended: OnboardRecommended;
  /** What to do with `recommended`; left out when nothing without a question is left to apply. */
  no_question?: string;
  /** Why the lists of these repos are not asked about yet, to pass on to the Human; left out when none is. */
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

/** The Human's questions as `settings` holds them, with the host's advice on models, local models found and the lists kept for the repos with none. */
function wholeQuestionnaire(store: Store, settings: Settings, context: OperationContext, more: { localModels?: readonly FoundLocalServer[]; answering?: boolean }): Questionnaire {
  return onboardQuestionnaire(context.projectDir, settings, {
    models: context.modelAdvice,
    host: context.host,
    lists: listsReads(store, context.projectDir, settings),
    accountBelongs: accountBelongs(store, context.projectDir, settings),
    logins: proposedLogins(store, context.projectDir, settings),
    ...more,
  });
}

/** What the sync questions need beside their cards: the login `participating` rests on, and why tmb recommends whose mentions count, and that `ignore` is not sync off, which the cards do not say. */
function syncText(settings: Settings, questions: readonly Question[]): string {
  const lines: string[] = [
    "ignore brings in the least, not nothing: the pull requests the user or tmb opened, and the issues tmb is asked to work on with their open parents and blockers. sync.enabled = false brings in nothing: set it with settings_set when the user wants that.",
  ];
  if (settings.account === null && questions.some((question) => question.id === "account")) {
    lines.push("participating needs the account: pass the account card's answer in the same settings_answer call, and set it no other way.");
  } else if (settings.account === null) {
    lines.push(
      "If the user picks participating, settle their GitHub login first: settings_get gives the one `gh` is signed in as under detected.account, null when not known yet; " +
        "offer it, or ask for theirs, set account with settings_set on their word, then store the answers.",
    );
  }
  const mentions = questions.find((question) => question.id === "mentions_from")?.options.find((option) => option.recommended);
  if (mentions !== undefined) lines.push(`tmb recommends ${mentions.value} for whose mentions count, because ${mentions.reason}.`);
  return lines.map((line) => ` ${line}`).join("");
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
  // A repo's entry replaces its own, so it carries the rest of it.
  return { repos: Object.fromEntries(given.map(({ repo, ...lists }) => [repo!, { ...settings.repos![repo!]!, ...lists }])) };
}

/** What the planner does with the empty settings no question covers: apply its own values. */
function noQuestionText(empty: readonly ProjectSetting[], lists: boolean): string {
  const lines: string[] = [];
  if (lists) lines.push("Apply the lists in `recommended` with settings_set as they are: they are tmb's own on the remote, so they follow it.");
  if (empty.length > 0) {
    lines.push(
      "Apply `recommended` with settings_set, changed where what you read of the project says otherwise, " +
        "with the shared folders you name from the repo's own toolchain: the folders its install step fills, such as node_modules or .venv, as paths inside the repo. " +
        "Then install the dependencies in the main folder.",
    );
  }
  return `The user gets no question for these. ${lines.join(" ")} Tell the user what you applied and why.`;
}

export async function onboardQuestions(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<OnboardQuestionsResult> {
  const { as_text } = validateInput<{ as_text?: boolean }>("settings_questions", onboardQuestionsSchema, input);
  const settings = readSettings(store);
  // With no one to ask, nothing is read from the remote or local model servers and no list is offered.
  const attended = context.unattended !== true;
  const takesServer = context.host !== undefined && hostTakesServer(context.host);
  const [unread, localModels] = await Promise.all([
    attended && context.remoteLists !== undefined ? readLists(store, actor, settings, context, context.remoteLists) : Promise.resolve([]),
    attended && takesServer && context.localModels !== undefined ? context.localModels(settings.role_models) : Promise.resolve([]),
  ]);
  const reads = attended ? listsReads(store, context.projectDir, settings) : [];
  const whole = wholeQuestionnaire(store, settings, context, { localModels });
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
      then: "No one can answer in this run, so ask nothing and store no answer: what is stored stays. The user answers these questions in a session they attend, or sets the values in .tmb/config.toml.",
      recommended,
      ...noQuestion,
    };
  }
  const then = (under: string) =>
    `Show the user every question as it is written, all of them before you store anything, then pass all their answers to settings_answer in one call: ${under}` +
    ". An answer is the user's own: never answer for them, and leave out a question they did not answer." +
    syncText(settings, session.questions);
  return withQuestions<OnboardQuestionsResult>(
    {
      questionnaire: session,
      answer: { questionnaire: ONBOARD, ask: null, then: "", recommended, ...noQuestion },
      step: {
        field: "then",
        ui: then("each under its question's text, as the question UI gave it, or under its question's id, which still matches when the text changed"),
        text: then("each under its question's id"),
      },
      form: {
        before: "",
        answered:
          "The user answered in a form: answers holds what they picked or typed, by question id. Pass it to settings_answer as it is, in one call; never change an answer. " +
          "A question that is not in it was left as it is, and with none in it there is nothing to store." +
          syncText(settings, session.questions),
      },
    },
    context,
    as_text,
  );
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

/** `next`: what to do now, left out when nothing follows. */
export type OnboardAnswerResult = { stored: string[]; unchanged: string[]; next?: string };

/** Storing an answer is setting what it is for. */
export const ONBOARD_ANSWER_PERMISSIONS: readonly Permission[] = ["settings.set"];

/** The ids of the workflow card and the question before it, neither asked now: `workflow`, `review_mode`, or either with `:<repo>`. */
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

/**
 * Stores the Human's answers to onboard's questions: all of them, or none when one is not an
 * answer its question takes. The record names the caller.
 */
export function onboardAnswer(store: Store, actor: Actor, input: unknown, context: OperationContext): OnboardAnswerResult {
  return refusingWithoutKeys(() => storeAnswers(store, actor, input, context));
}

function storeAnswers(store: Store, actor: Actor, input: unknown, context: OperationContext): OnboardAnswerResult {
  const { answers: given } = validateInput<{ answers: Record<string, unknown> }>("settings_answer", onboardAnswerSchema, input, {
    answers: `answers must be an object, {<question's text or id>: <answer>}; ${NOT_REPEATED}. Nothing was stored.`,
  });
  if (Object.keys(given).length === 0) throw new HandlerError("invalid_input", "settings_answer needs at least one answer; settings_questions gives the questions");
  const workflow = Object.keys(given).find(isWorkflowAnswer);
  if (workflow !== undefined) {
    throw new HandlerError(
      "invalid_input",
      `${workflow.split(":", 1)[0]} is no question: there is nothing to choose. Nothing was stored.`,
    );
  }
  const settings = readSettings(store);
  const questionnaire = sessionQuestions(wholeQuestionnaire(store, settings, context, { answering: true }));
  const reads = listsReads(store, context.projectDir, settings);
  const byId = new Map<string, Question>(questionnaire.questions.map((question) => [question.id, question]));
  const checked: Answers = {};
  let answers: OnboardAnswers;
  try {
    for (const [id, answer] of Object.entries(answersById(questionnaire, given, context))) {
      const question = byId.get(id);
      if (question === undefined) {
        throw new AnswerError(`an answer is under an id that is not one of the questions settings_questions gave; they are ${[...byId.keys()].join(", ")}. The id given is not repeated here, as it may be a key pasted by mistake.`);
      }
      checked[id] = checkOnboardAnswer(question, answer);
    }
    answers = onboardAnswers(checked);
  } catch (error) {
    if (error instanceof AnswerError) {
      const belongs = keyShapeRefusal(given) === null ? "" : ` Text with the shape of a key was given: ${KEY_BELONGS}.`;
      throw new HandlerError("invalid_input", `${error.message}${belongs} Nothing was stored.`);
    }
    throw error;
  }
  if (context.unattended === true && Object.keys(answers.host_billing).length > 0) {
    throw new HandlerError("refused", "only the user says how a host is billed, and no one can answer in this run. Nothing was stored.");
  }
  if (context.unattended === true && answers.account !== undefined) {
    throw new HandlerError("refused", "only the user says which GitHub login is theirs, and no one can answer in this run. Nothing was stored.");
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
      // The host's default for a role with no pair changes nothing, so it writes nothing.
      const changes = Object.fromEntries(
        Object.entries(answers.role_models)
          .filter(([role, pair]) => pair !== null || before?.[host]?.[role] !== undefined)
          .map(([role, pair]) => [role, pair === null ? null : withStoredBilling(pair, before?.[host]?.[role])]),
      );
      if (Object.keys(changes).length > 0) writeSetting(store, actor, "role_models", mergedRoleModels(before, host, changes));
      const after = readSettings(store).role_models;
      // Before the preset, which may need it.
      const accountStored = answers.account !== undefined && answers.account.length > 0 && writeSetting(store, actor, "account", answers.account);
      // Only a host with no answer is asked about, so each answer here is a new one.
      if (Object.keys(answers.host_billing).length > 0) writeSetting(store, actor, "host_billing", { ...readSettings(store).host_billing, ...answers.host_billing });
      const listsChanged = answers.lists === undefined ? false : writeLists(store, actor, listsGiven(settings, reads, answers.lists));
      const roleChanged = (role: string) => {
        if (!(role in answers.role_models)) return false;
        const was = before?.[host]?.[role];
        const now = after?.[host]?.[role];
        return was === undefined ? now !== undefined : now === undefined || !sameRoleModel(was, now);
      };
      for (const id of Object.keys(checked)) {
        const question = onboardQuestionOf(id)!;
        const wrote =
          id === "account" ? accountStored : id === "issue_sync" ? writePreset(store, actor, answers.issue_sync!) : id === "mentions_from" ? writeSetting(store, actor, "sync", changedSync(readSettings(store).sync, { mentions_from: answers.mentions_from! })) : id === "lists" ? listsChanged : question.kind === "role_model" ? roleChanged(question.about!) : question.kind === "host_billing";
        (wrote ? stored : unchanged).push(byId.get(id)!.topic);
      }
    });
  } catch (error) {
    if (error instanceof SettingError) {
      // A model the host does not know is what the Human typed, so the refusal is the question's own.
      const [setting, host, role] = error.keyPath ?? [];
      const question = setting === "role_models" && role !== undefined ? byId.get(onboardQuestionId("role_model", role)) : undefined;
      if (question === undefined) throw new HandlerError("invalid_input", `${error.message}. Nothing was stored.`);
      const known = knownModelsOf(host!);
      throw new HandlerError("invalid_input", `${refusedAnswer(question).message}${known === null ? "" : ` ${host} knows the models ${known.join(", ")}.`} Nothing was stored.`);
    }
    throw error;
  }
  const askMentions = context.unattended !== true && answers.issue_sync === "participating" && readSettings(store).sync?.mentions_from === undefined;
  const next = [
    ...(askMentions ? ["Call settings_questions again: it now also asks whose mentions count."] : []),
    ...unservedModelLines(answers, context, (role) => stored.includes(byId.get(onboardQuestionId("role_model", role))!.topic)),
  ];
  return { stored, unchanged, ...(next.length === 0 ? {} : { next: next.join(" ") }) };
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
