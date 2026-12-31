// Onboard's questions on the model and effort each subagent role tmb ships runs on, as the host's
// adapter offers them, and on which of the local models found on this machine.
import type { Question, QuestionOption } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder, MAX_OPTIONS } from "./onboard-options.ts";
import { type FoundLocalServer, isSessionModel, type ModelAdvice, SESSION_MODEL, sameLocalServer, sameRoleModel, SUBAGENT_ROLES, withoutBilling } from "../team/index.ts";
import { hostNameOf, hostTakesServer, LOCAL_MODEL_FORM, type RoleModel, roleModelText, type RoleModels, sameRoleModelPair } from "../workspace/index.ts";

/** The card's topic for each subagent role tmb ships; a role not here is named alone. */
const ROLE_TOPIC: Readonly<Record<string, string>> = { worker: "Worker model", reviewer: "Review model" };

/** The answer that a role has no model of its own on a host without hosted model advice: it removes the role's stored pair. */
export const HOST_DEFAULT_MODEL = "host-default";

/** The answer that the role is to run on a local model: it stores nothing, and the role's local_model question asks which. */
export const LOCAL_MODEL_CHOICE = "local-model";

/** Maximum number of overflow options listed by name in `found` before summarizing the rest. */
const MAX_OVERFLOW_NAMED = 5;

/** Maximum number of local models left out that `found` lists by name with the reason, before counting the rest. */
export const MAX_EXCLUDED_NAMED = 5;

/** What an option says of a stored pair that nothing else offers. */
const STORED_DETAIL = "The model set now";

/** What a typed answer to a model question is, and what it is on a host that also takes a local server. */
const TYPED_MODEL = "a model, or model:effort";
const TYPED_MODEL_OR_LOCAL = `${TYPED_MODEL}; for a local model, ${LOCAL_MODEL_FORM} (effort optional)`;

type UsableLocal = { readonly pair: RoleModel; readonly detail: string };

/** The local models a role can use, in the order the search gives them, and a line for each left out, with why. */
type PreparedLocal = { readonly usable: readonly UsableLocal[]; readonly leftOut: readonly string[] };

function prepareLocalModels(servers: readonly FoundLocalServer[]): PreparedLocal {
  const usable = servers.flatMap((server) =>
    server.models.map(({ model, toolsKnown }) => ({
      pair: { model, server: server.url },
      detail: toolsKnown ? `On this machine, through ${server.name}; free, slower` : `On this machine, through ${server.name}; tools not reported`,
    })),
  );
  const excludedCounts = new Map<string, number>();
  for (const { model } of servers.flatMap((server) => server.excluded)) excludedCounts.set(model, (excludedCounts.get(model) ?? 0) + 1);
  const excluded = servers.flatMap((server) =>
    server.excluded.map((entry) => {
      const name = (excludedCounts.get(entry.model) ?? 0) > 1 ? `${entry.model} on ${server.name}` : entry.model;
      return `${name} (${entry.reason})`;
    }),
  );
  const leftOut = excluded.slice(0, MAX_EXCLUDED_NAMED);
  const unnamed = excluded.length - leftOut.length;
  if (unnamed > 0) leftOut.push(`${unnamed} more local model${unnamed === 1 ? "" : "s"} left out`);
  return { usable, leftOut };
}

/** The line that names extra choices as text to type. */
function overflowLines(overflow: readonly QuestionOption[], description = "local models"): string[] {
  if (overflow.length === 0) return [];
  const named = overflow.slice(0, MAX_OVERFLOW_NAMED).map(({ value }) => value).join(", ");
  const rest = overflow.length > MAX_OVERFLOW_NAMED ? ` and ${overflow.length - MAX_OVERFLOW_NAMED} more` : "";
  return [`more ${description} available as typed answers: ${named}${rest}`];
}

/** Whether an offered local model is the stored pair, whichever loopback name each gives their server. */
function isStoredLocal(offered: RoleModel, stored: RoleModel): boolean {
  return offered.server !== undefined && stored.server !== undefined && sameLocalServer(offered.server, stored.server) && sameRoleModel({ ...offered, server: stored.server }, stored);
}

/** A local pair's option: its label is its value, which holds the model and its server, so either is read back without the search that found it. */
function localOption(pair: RoleModel, detail: string, stored: boolean): QuestionOption {
  return { value: roleModelText(pair), label: roleModelText(pair), detail, whole: true, ...(stored ? { stored: true as const } : {}) };
}

const roleTopic = (role: string): string => ROLE_TOPIC[role] ?? `${role} model`;

/** What each role's questions are built from; `answering` builds them to read an answer, when nothing was searched. */
type RoleInputs = { advice: ModelAdvice | undefined; host: string | undefined; takesServer: boolean; local: PreparedLocal; answering: boolean };

/**
 * The model and effort a subagent role runs on: its stored pair, the pairs the host's adapter offers,
 * its recommended one first, the session's own, and last a local model, which one being the next
 * question. A host without hosted model advice has its own default, which is no stored pair, in place
 * of the pairs, and is asked about only when local models are found.
 */
function roleModelQuestion(role: string, stored: RoleModel | undefined, { advice, host, takesServer, local, answering }: RoleInputs): Question | null {
  const choices = advice?.choices(role) ?? [];
  const allowed = stored?.choices;
  const offersLocal = allowed === undefined && (local.usable.length > 0 || answering);
  if (choices.length === 0 && !offersLocal && allowed === undefined) return null;

  const plain = (pair: RoleModel) => advice?.plainPair?.(pair) ?? pair;
  const runsAsStored = (choice: RoleModel) => stored !== undefined && sameRoleModel(plain(choice), plain(stored));

  const options: QuestionOption[] = [];
  if (stored !== undefined && allowed !== undefined) {
    for (const pair of allowed) {
      const current = sameRoleModelPair(pair, stored);
      const detail = current ? STORED_DETAIL : "A pair allowed by the role's settings";
      if (stored.server !== undefined) {
        options.push(localOption({ ...pair, server: stored.server }, detail, current));
        continue;
      }
      const offer = choices.find((choice) => sameRoleModel(pair, choice));
      options.push({
        value: roleModelText(pair),
        label: offer?.label ?? (pair.effort === undefined ? pair.model : `${pair.model}, ${pair.effort} effort`),
        detail: offer?.detail ?? detail,
        ...(current ? { stored: true as const } : {}),
      });
    }
  } else if (choices.length > 0) {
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
  // A stored pair the host does not offer is offered too, so the Human can keep it.
  if (allowed === undefined && stored !== undefined && !onSession && !choices.some(runsAsStored)) {
    options.push(
      stored.server === undefined
        ? { value: roleModelText(stored), label: stored.effort === undefined ? stored.model : `${stored.model}, ${stored.effort} effort`, detail: STORED_DETAIL, stored: true }
        : localOption(stored, STORED_DETAIL, true),
    );
  }

  if (allowed === undefined && choices.length > 0) {
    options.push({
      value: SESSION_MODEL,
      label: "Same as this session",
      detail: "The starting session's model, maybe the dearest",
      ...(onSession ? { stored: true as const } : {}),
    });
  }
  if (offersLocal) options.push({ value: LOCAL_MODEL_CHOICE, label: "A local model", detail: "On this machine, free, you pick which one next" });

  const ordered = inOrder(options);
  return {
    id: onboardQuestionId("role_model", role),
    topic: roleTopic(role),
    leadIn: "",
    question: `Model and effort for the ${role}?`,
    kind: "pick_one",
    options: allowed === undefined ? ordered : ordered.slice(0, MAX_OPTIONS),
    found: allowed === undefined ? (offersLocal ? [] : [...local.leftOut]) : overflowLines(ordered.slice(MAX_OPTIONS), "allowed pairs"),
    other: allowed === undefined ? (takesServer ? TYPED_MODEL_OR_LOCAL : TYPED_MODEL) : "a model and effort from the role's allowed choices",
    humanOnly: true,
    asked: "everywhere",
  };
}

/** Which local model a role runs on, asked once the user picked LOCAL_MODEL_CHOICE for it: the stored one, then those found, as many as one question holds. */
function localModelQuestion(role: string, stored: RoleModel | undefined, { local, answering }: RoleInputs): Question | null {
  if (stored?.choices !== undefined || (local.usable.length === 0 && !answering)) return null;
  const isStored = ({ pair }: UsableLocal) => stored !== undefined && isStoredLocal(pair, stored);
  const options = local.usable.map((entry) => (isStored(entry) ? localOption(stored!, entry.detail, true) : localOption(entry.pair, entry.detail, false)));
  if (stored?.server !== undefined && !local.usable.some(isStored)) options.push(localOption(stored, STORED_DETAIL, true));
  const ordered = inOrder(options);
  return {
    id: onboardQuestionId("local_model", role),
    topic: roleTopic(role),
    leadIn: "",
    question: `Which local model for the ${role}?`,
    kind: "pick_one",
    options: ordered.slice(0, MAX_OPTIONS),
    found: [...local.leftOut, ...overflowLines(ordered.slice(MAX_OPTIONS))],
    other: `${LOCAL_MODEL_FORM} (effort optional)`,
    humanOnly: true,
    asked: "everywhere",
  };
}

/**
 * The questions on the models of the subagent roles tmb ships: each role's model, as the host's
 * adapter offers them, then which local model, on a host that can run on a local server when some
 * are found. With `answering`, such a host's questions are there with nothing searched, so an answer
 * is read whichever session asked.
 */
export function roleModelQuestions(
  advice: ModelAdvice | undefined,
  stored: RoleModels | null,
  options: { host?: string; localModels?: readonly FoundLocalServer[]; answering?: boolean } = {},
): Question[] {
  const takesServer = options.host !== undefined && hostTakesServer(options.host);
  const inputs: RoleInputs = { advice, host: options.host, takesServer, local: prepareLocalModels(takesServer ? (options.localModels ?? []) : []), answering: takesServer && options.answering === true };
  const unbilled = (role: string) => (stored?.[role] === undefined ? undefined : withoutBilling(stored[role]));
  return [roleModelQuestion, localModelQuestion].flatMap((ask) => SUBAGENT_ROLES.flatMap(({ name }) => ask(name, unbilled(name), inputs) ?? []));
}
