// Onboard's questions on the model and effort each subagent role tmb ships runs on, as the host's
// adapter offers them, plus any usable local models found on this machine.
import type { Question, QuestionOption } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { recommendedFirst } from "./onboard-options.ts";
import { type FoundLocalServer, isSessionModel, type ModelAdvice, SESSION_MODEL, sameLocalServer, sameRoleModel, SUBAGENT_ROLES, withoutBilling } from "../team/index.ts";
import { hostNameOf, hostTakesServer, LOCAL_MODEL_FORM, type RoleModel, roleModelText, type RoleModels } from "../workspace/index.ts";
import { REVIEWER, WORKER } from "../record/index.ts";

/** The card's topic for each subagent role tmb ships; a role not here is named alone. */
const ROLE_TOPIC: Readonly<Record<string, string>> = { worker: "Worker model", reviewer: "Review model", curator: "Curate model" };

/** The roles whose question offers the local models found: each such list is long, and with a third one a host's answer no longer fits. Any other role takes one typed, or with settings_set. */
const LOCAL_OFFER_ROLES: readonly string[] = [WORKER, REVIEWER];

/** The answer that a role has no model of its own on a host without hosted model advice: it removes the role's stored pair. */
export const HOST_DEFAULT_MODEL = "host-default";

/** Maximum number of local model options shown directly on a role's model question; any beyond this are named as typed answers. */
export const MAX_LOCAL_MODEL_OPTIONS = 8;

/** Maximum number of overflow local models listed by name in `found` before summarizing the rest. */
const MAX_OVERFLOW_NAMED = 5;

/** Maximum number of local models left out that `found` lists by name with the reason, before counting the rest. */
export const MAX_EXCLUDED_NAMED = 5;

/** What a typed answer to a model question is, and what it is on a host that also takes a local server. */
const TYPED_MODEL = "a model, or model:effort";
const TYPED_MODEL_OR_LOCAL = `${TYPED_MODEL}; for a local model, ${LOCAL_MODEL_FORM} (effort optional)`;

type FlatLocalModel = {
  readonly pair: RoleModel;
  readonly toolsKnown: boolean;
  readonly serverName: string;
};

type PreparedLocal = {
  readonly offered: readonly { readonly pair: RoleModel; readonly detail: string }[];
  readonly found: readonly string[];
};

/** Prepares local model options (capped at MAX_LOCAL_MODEL_OPTIONS) and `found` lines for excluded and overflow models. */
function prepareLocalModels(servers: readonly FoundLocalServer[]): PreparedLocal {
  const flat: FlatLocalModel[] = [];
  const excludedCounts = new Map<string, number>();

  for (const server of servers) {
    for (const entry of server.models) {
      flat.push({ pair: { model: entry.model, server: server.url }, toolsKnown: entry.toolsKnown, serverName: server.name });
    }
    for (const entry of server.excluded) {
      excludedCounts.set(entry.model, (excludedCounts.get(entry.model) ?? 0) + 1);
    }
  }

  const shown = flat.slice(0, MAX_LOCAL_MODEL_OPTIONS);
  const overflow = flat.slice(MAX_LOCAL_MODEL_OPTIONS);

  const offered = shown.map((entry) => ({
    pair: entry.pair,
    detail: entry.toolsKnown
      ? `On this machine, through ${entry.serverName}; free, slower`
      : `On this machine, through ${entry.serverName}; tools not reported`,
  }));

  const excluded = servers.flatMap((server) =>
    server.excluded.map((entry) => {
      const name = (excludedCounts.get(entry.model) ?? 0) > 1 ? `${entry.model} on ${server.name}` : entry.model;
      return `${name} (${entry.reason})`;
    }),
  );
  const found = excluded.slice(0, MAX_EXCLUDED_NAMED);
  const unnamed = excluded.length - found.length;
  if (unnamed > 0) found.push(`${unnamed} more local model${unnamed === 1 ? "" : "s"} left out`);
  if (overflow.length > 0) {
    const named = overflow.slice(0, MAX_OVERFLOW_NAMED).map((entry) => roleModelText(entry.pair)).join(", ");
    const rest = overflow.length > MAX_OVERFLOW_NAMED ? ` and ${overflow.length - MAX_OVERFLOW_NAMED} more` : "";
    found.push(`more local models available as typed answers: ${named}${rest}`);
  }

  return { offered, found };
}

/** Whether an offered local model is the stored pair, whichever loopback name each gives their server. */
function isStoredLocal(offered: RoleModel, stored: RoleModel): boolean {
  return offered.server !== undefined && stored.server !== undefined && sameLocalServer(offered.server, stored.server) && sameRoleModel({ ...offered, server: stored.server }, stored);
}

/** A local pair's option: its label is its value, which holds the model and its server, so either is read back without the search that found it. */
function localOption(pair: RoleModel, detail: string, stored: boolean): QuestionOption {
  return { value: roleModelText(pair), label: roleModelText(pair), detail, whole: true, ...(stored ? { stored: true as const } : {}) };
}

/**
 * The model and effort a subagent role runs on: the pairs the host's adapter offers, its recommended
 * one first, then the session's own, then any usable local models found on this machine. On a host
 * without hosted model advice that can run on a local server, the question is asked when local
 * models are found, with the host's own default, which is no stored pair, as the recommended option.
 * `answering` builds the question to read an answer, when nothing was searched.
 */
function roleModelQuestion(
  role: string,
  advice: ModelAdvice | undefined,
  stored: RoleModel | undefined,
  host: string | undefined,
  local: PreparedLocal,
  answering: boolean,
): Question | null {
  const choices = advice?.choices(role) ?? [];
  if (choices.length === 0 && local.offered.length === 0 && !answering) return null;

  const plain = (pair: RoleModel) => advice?.plainPair?.(pair) ?? pair;
  const runsAsStored = (choice: RoleModel) => stored !== undefined && sameRoleModel(plain(choice), plain(stored));

  const options: QuestionOption[] = [];
  if (choices.length > 0) {
    for (const [at, choice] of choices.entries()) {
      const isStored = runsAsStored(choice);
      options.push({
        // The stored pair itself, so picking the option writes nothing.
        value: roleModelText(isStored ? stored! : choice),
        label: choice.label,
        detail: choice.detail,
        ...(at === 0 ? { recommended: true as const, reason: choice.reason ?? "it is the pair your host recommends for this work" } : {}),
        ...(isStored ? { stored: true as const } : {}),
      });
    }
  } else {
    options.push({
      value: HOST_DEFAULT_MODEL,
      label: `Use ${host === undefined ? "the host" : hostNameOf(host)}'s default`,
      detail: "Use the host's own model for this role",
      recommended: true as const,
      reason: "it is the model your host gives this work",
      ...(stored === undefined ? { stored: true as const } : {}),
    });
  }

  const onSession = choices.length > 0 && stored !== undefined && isSessionModel(stored);
  const storedInOffered =
    stored !== undefined &&
    (choices.some(runsAsStored) || local.offered.some((entry) => isStoredLocal(entry.pair, stored)));
  // A stored pair that neither the host nor local discovery offers is offered too, so the Human can keep it.
  if (stored !== undefined && !onSession && !storedInOffered) {
    const detail = "The model set now";
    options.push(
      stored.server === undefined
        ? { value: roleModelText(stored), label: stored.effort === undefined ? stored.model : `${stored.model}, ${stored.effort} effort`, detail, stored: true }
        : localOption(stored, detail, true),
    );
  }

  if (choices.length > 0) {
    options.push({
      value: SESSION_MODEL,
      label: "Same as this session",
      detail: "The starting session's model, maybe the dearest",
      ...(onSession ? { stored: true as const } : {}),
    });
  }

  for (const entry of local.offered) {
    const isStored = stored !== undefined && isStoredLocal(entry.pair, stored);
    options.push(localOption(isStored ? stored : entry.pair, entry.detail, isStored));
  }

  return {
    id: onboardQuestionId("role_model", role),
    topic: ROLE_TOPIC[role] ?? `${role} model`,
    leadIn: "",
    question: `Model and effort for the ${role}?`,
    kind: "pick_one",
    options: recommendedFirst(options),
    found: [...local.found],
    other: host !== undefined && hostTakesServer(host) ? TYPED_MODEL_OR_LOCAL : TYPED_MODEL,
    humanOnly: true,
    asked: "everywhere",
  };
}

/**
 * The questions on the models of the subagent roles tmb ships, as the host's adapter offers them
 * plus any local models found on this machine when the host can run on a local server. With
 * `answering`, such a host's questions are there with no local model found, so an answer is read
 * whichever session asked.
 */
export function roleModelQuestions(
  advice: ModelAdvice | undefined,
  stored: RoleModels | null,
  options: { host?: string; localModels?: readonly FoundLocalServer[]; answering?: boolean } = {},
): Question[] {
  const takesServer = options.host !== undefined && hostTakesServer(options.host);
  const local = prepareLocalModels(takesServer ? (options.localModels ?? []) : []);
  const answering = takesServer && options.answering === true;
  const unbilled = (pair: RoleModel | undefined) => (pair === undefined ? undefined : withoutBilling(pair));
  const none = prepareLocalModels([]);
  return SUBAGENT_ROLES.map((role) => roleModelQuestion(role.name, advice, unbilled(stored?.[role.name]), options.host, LOCAL_OFFER_ROLES.includes(role.name) ? local : none, answering)).filter((question): question is Question => question !== null);
}
