// Onboard's questions on the model and effort each subagent role tmb ships runs on, as the host's
// adapter offers them.
import type { Question, QuestionOption } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder } from "./onboard-options.ts";
import { isSessionModel, type ModelAdvice, SESSION_MODEL, sameRoleModel } from "../team/index.ts";
import { SUBAGENT_ROLES } from "../team/index.ts";
import { type RoleModel, roleModelText, type RoleModels } from "../workspace/index.ts";

/** The card's topic for each subagent role tmb ships; a role not here is named alone. */
const ROLE_TOPIC: Readonly<Record<string, string>> = { worker: "Worker model", reviewer: "Review model" };

/**
 * The model and effort a subagent role runs on: the pairs the host's adapter offers, its recommended
 * one first, then the session's own. `stored` is the role's pair, the session's included, or
 * undefined while the role has none stored, so it runs on its header's or the host's counterpart
 * of it.
 */
function roleModelQuestion(role: string, advice: ModelAdvice, stored: RoleModel | undefined): Question | null {
  const choices = advice.choices(role);
  if (choices.length === 0) return null;
  const options: QuestionOption[] = choices.map((choice, at) => ({
    value: roleModelText(choice),
    label: choice.label,
    detail: choice.detail,
    ...(at === 0 ? { recommended: true as const, reason: choice.reason ?? "it is the pair your host recommends for this work" } : {}),
    ...(stored !== undefined && sameRoleModel(choice, stored) ? { stored: true as const } : {}),
  }));
  const onSession = stored !== undefined && isSessionModel(stored);
  // A pair the Human typed, which the host does not offer, is offered too, so Enter keeps it.
  if (stored !== undefined && !onSession && !choices.some((choice) => sameRoleModel(choice, stored))) {
    options.push({ value: roleModelText(stored), label: stored.effort === undefined ? stored.model : `${stored.model}, ${stored.effort} effort`, detail: "The model you typed earlier", stored: true });
  }
  options.push({
    value: SESSION_MODEL,
    label: "Same as this session",
    detail: "The starting session's model, maybe the dearest",
    ...(onSession ? { stored: true as const } : {}),
  });
  return {
    id: onboardQuestionId("role_model", role),
    topic: ROLE_TOPIC[role] ?? `${role} model`,
    leadIn: "",
    question: `Model and effort for the ${role}?`,
    kind: "pick_one",
    options: inOrder(options),
    found: [],
    other: "a model, or model:effort",
    humanOnly: true,
    asked: "everywhere",
  };
}

/** The questions on the models of the subagent roles tmb ships, as the host's adapter offers them; none without its advice. */
export function roleModelQuestions(advice: ModelAdvice | undefined, stored: RoleModels | null): Question[] {
  if (advice === undefined) return [];
  return SUBAGENT_ROLES.map((role) => roleModelQuestion(role.name, advice, stored?.[role.name])).filter((question): question is Question => question !== null);
}
