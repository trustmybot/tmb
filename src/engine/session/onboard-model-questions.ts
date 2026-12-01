// Onboard's questions on the model and effort each subagent role tmb ships runs on, as the host's
// adapter offers them.
import type { Question, QuestionOption } from "./questionnaire.ts";
import { onboardQuestionId } from "./onboard-question-ids.ts";
import { inOrder, tradeOff } from "./onboard-options.ts";
import { isSessionModel, type ModelAdvice, SESSION_MODEL, sameRoleModel } from "../team/index.ts";
import { SUBAGENT_ROLES } from "../team/index.ts";
import { type RoleModel, roleModelText, type RoleModels } from "../workspace/index.ts";

/** What each subagent role tmb ships does, for the question on its model; a role not here is named alone. */
const ROLE_WORK: Readonly<Record<string, { topic: string; does: string }>> = {
  worker: { topic: "Worker model", does: "tmb hands each task to the worker, a separate agent that writes the task's code." },
  reviewer: { topic: "Review model", does: "tmb has the reviewer, a separate agent, check the code your agents wrote before it can merge." },
};

/**
 * The model and effort a subagent role runs on: the pairs the host's adapter offers, its recommended
 * one first, then the session's own. `stored` is the role's pair, the session's included, or
 * undefined while the role has none stored, so it runs on its header's.
 */
function roleModelQuestion(role: string, advice: ModelAdvice, stored: RoleModel | undefined): Question | null {
  const choices = advice.choices(role);
  if (choices.length === 0) return null;
  const work = ROLE_WORK[role] ?? { topic: `${role} model`, does: `tmb starts the ${role}, a separate agent, for the work the project created it for.` };
  const options: QuestionOption[] = choices.map((choice, at) => ({
    value: roleModelText(choice),
    label: choice.label,
    ...(choice.benefit !== undefined && choice.cost !== undefined ? tradeOff(choice.benefit, choice.cost) : { detail: choice.detail }),
    ...(at === 0 ? { recommended: true as const, reason: choice.reason ?? "it is the pair your host recommends for this work" } : {}),
    ...(stored !== undefined && sameRoleModel(choice, stored) ? { stored: true as const } : {}),
  }));
  const onSession = stored !== undefined && isSessionModel(stored);
  // A pair the Human typed, which the host does not offer, is offered too, so Enter keeps it.
  if (stored !== undefined && !onSession && !choices.some((choice) => sameRoleModel(choice, stored))) {
    options.push({ value: roleModelText(stored), label: stored.effort === undefined ? stored.model : `${stored.model}, ${stored.effort} effort`, ...tradeOff("The model you typed earlier stays.", "tmb offers no word on what it does or costs."), stored: true });
  }
  options.push({
    value: SESSION_MODEL,
    label: "Same as this session",
    ...tradeOff("No model of its own: it runs on whatever the session that starts it runs on.", "That may be the dearest model, so it may use the most tokens."),
    ...(onSession ? { stored: true as const } : {}),
  });
  return {
    id: onboardQuestionId("role_model", role),
    topic: work.topic,
    leadIn: `${work.does} It can run on a model and effort of its own: a stronger one does harder work and uses more tokens.`,
    question: `Which model and effort should the ${role} run on?`,
    kind: "pick_one",
    options: inOrder(options),
    found: [],
    other: "a model's name as your host knows it, or a model's name, a colon and an effort",
    humanOnly: true,
    asked: "everywhere",
  };
}

/** The questions on the models of the subagent roles tmb ships, as the host's adapter offers them; none without its advice. */
export function roleModelQuestions(advice: ModelAdvice | undefined, stored: RoleModels | null): Question[] {
  if (advice === undefined) return [];
  return SUBAGENT_ROLES.map((role) => roleModelQuestion(role.name, advice, stored?.[role.name])).filter((question): question is Question => question !== null);
}
