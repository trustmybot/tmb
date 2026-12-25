// Onboard's questions on the model and effort each subagent role tmb ships runs on, as the host's
// adapter offers them, plus any usable local models found on this machine.
import type { Question, QuestionOption } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder } from "./onboard-options.ts";
import { type FoundLocalServer, isSessionModel, type ModelAdvice, SESSION_MODEL, sameRoleModel, SUBAGENT_ROLES } from "../team/index.ts";
import { hostNameOf, hostTakesServer, type RoleModel, roleModelText, type RoleModels } from "../workspace/index.ts";

/** The card's topic for each subagent role tmb ships; a role not here is named alone. */
const ROLE_TOPIC: Readonly<Record<string, string>> = { worker: "Worker model", reviewer: "Review model" };

/** Sentinel answer value for keeping the host's own default on a host without hosted model advice; stores nothing. */
export const HOST_DEFAULT_MODEL = "host-default";

/** Maximum number of local model options shown directly on a role's model question; any beyond this are named as typed answers. */
export const MAX_LOCAL_MODEL_OPTIONS = 8;

/** Maximum number of overflow local models listed by name in `found` before summarizing the rest. */
const MAX_OVERFLOW_NAMED = 5;

type FlatLocalModel = {
  readonly pair: RoleModel;
  readonly model: string;
  readonly toolsKnown: boolean;
  readonly serverName: string;
};

type PreparedLocal = {
  readonly offered: readonly (FlatLocalModel & { readonly label: string; readonly detail: string })[];
  readonly found: readonly string[];
};

/** Prepares local model options (capped at MAX_LOCAL_MODEL_OPTIONS) and `found` lines for excluded and overflow models. */
function prepareLocalModels(servers: readonly FoundLocalServer[]): PreparedLocal {
  const flat: FlatLocalModel[] = [];
  const modelCounts = new Map<string, number>();
  const excludedCounts = new Map<string, number>();

  for (const server of servers) {
    for (const entry of server.models) {
      flat.push({ pair: { model: entry.model, server: server.url }, model: entry.model, toolsKnown: entry.toolsKnown, serverName: server.name });
      modelCounts.set(entry.model, (modelCounts.get(entry.model) ?? 0) + 1);
    }
    for (const entry of server.excluded) {
      excludedCounts.set(entry.model, (excludedCounts.get(entry.model) ?? 0) + 1);
    }
  }

  const shown = flat.slice(0, MAX_LOCAL_MODEL_OPTIONS);
  const overflow = flat.slice(MAX_LOCAL_MODEL_OPTIONS);

  const offered = shown.map((entry) => ({
    ...entry,
    label: (modelCounts.get(entry.model) ?? 0) > 1 ? `${entry.model} (${entry.serverName})` : entry.model,
    detail: entry.toolsKnown
      ? `On this machine, through ${entry.serverName}; free, slower`
      : `On this machine, through ${entry.serverName}; tools not reported`,
  }));

  const found: string[] = [];
  for (const server of servers) {
    for (const entry of server.excluded) {
      const name = (excludedCounts.get(entry.model) ?? 0) > 1 ? `${entry.model} on ${server.name}` : entry.model;
      found.push(`${name} (${entry.reason})`);
    }
  }
  if (overflow.length > 0) {
    const named = overflow.slice(0, MAX_OVERFLOW_NAMED).map((entry) => roleModelText(entry.pair)).join(", ");
    const rest = overflow.length > MAX_OVERFLOW_NAMED ? ` and ${overflow.length - MAX_OVERFLOW_NAMED} more` : "";
    found.push(`more local models available as typed answers: ${named}${rest}`);
  }

  return { offered, found };
}

/**
 * The model and effort a subagent role runs on: the pairs the host's adapter offers, its recommended
 * one first, then the session's own, then any usable local models found on this machine. On a host
 * without hosted model advice that can run on a local server, the question is asked when local
 * models are found, with keeping the host's own default as the first and recommended option.
 */
function roleModelQuestion(
  role: string,
  advice: ModelAdvice | undefined,
  stored: RoleModel | undefined,
  host: string | undefined,
  local: PreparedLocal,
): Question | null {
  const choices = advice?.choices(role) ?? [];
  if (choices.length === 0 && local.offered.length === 0) return null;

  const options: QuestionOption[] = [];
  if (choices.length > 0) {
    for (const [at, choice] of choices.entries()) {
      options.push({
        value: roleModelText(choice),
        label: choice.label,
        detail: choice.detail,
        ...(at === 0 ? { recommended: true as const, reason: choice.reason ?? "it is the pair your host recommends for this work" } : {}),
        ...(stored !== undefined && sameRoleModel(choice, stored) ? { stored: true as const } : {}),
      });
    }
  } else {
    options.push({
      value: HOST_DEFAULT_MODEL,
      label: `Keep ${host === undefined ? "the host" : hostNameOf(host)}'s default`,
      detail: "Use the host's own model for this role",
      recommended: true as const,
      reason: "it keeps your host's own default for this work",
    });
  }

  const onSession = choices.length > 0 && stored !== undefined && isSessionModel(stored);
  const storedInOffered =
    stored !== undefined &&
    (choices.some((choice) => sameRoleModel(choice, stored)) || local.offered.some((entry) => sameRoleModel(entry.pair, stored)));
  // A pair the Human typed, which neither the host nor local discovery offers, is offered too, so Enter keeps it.
  if (stored !== undefined && !onSession && !storedInOffered) {
    options.push({
      value: roleModelText(stored),
      label: stored.effort === undefined ? stored.model : `${stored.model}, ${stored.effort} effort`,
      detail: "The model you typed earlier",
      stored: true,
    });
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
    options.push({
      value: roleModelText(entry.pair),
      label: entry.label,
      detail: entry.detail,
      ...(stored !== undefined && sameRoleModel(entry.pair, stored) ? { stored: true as const } : {}),
    });
  }

  return {
    id: onboardQuestionId("role_model", role),
    topic: ROLE_TOPIC[role] ?? `${role} model`,
    leadIn: "",
    question: `Model and effort for the ${role}?`,
    kind: "pick_one",
    options: inOrder(options),
    found: [...local.found],
    other: "a model, or model:effort",
    humanOnly: true,
    asked: "everywhere",
  };
}

/**
 * The questions on the models of the subagent roles tmb ships, as the host's adapter offers them
 * plus any local models found on this machine when the host can run on a local server.
 */
export function roleModelQuestions(
  advice: ModelAdvice | undefined,
  stored: RoleModels | null,
  options: { host?: string; localModels?: readonly FoundLocalServer[] } = {},
): Question[] {
  const usableServers = options.host !== undefined && hostTakesServer(options.host) ? (options.localModels ?? []) : [];
  const local = prepareLocalModels(usableServers);
  if (advice === undefined && local.offered.length === 0) return [];
  return SUBAGENT_ROLES.map((role) => roleModelQuestion(role.name, advice, stored?.[role.name], options.host, local)).filter((question): question is Question => question !== null);
}
