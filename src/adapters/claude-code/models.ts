// "Recommend models" on Claude Code: the model-and-effort pairs onboarding offers for each role,
// and how one Agent start names another. The names and the offers live in host.ts.
import type { ModelAdvice, ModelChoice } from "../../engine/index.ts";
import { MODEL_OFFER_ROLES, MODEL_OFFERS, MODELS } from "./host.ts";

function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/** The line the planner's role ends with: how a start on Claude Code names another model or effort. */
export const START_ON_ANOTHER_MODEL =
  `To start one subagent on another model or effort, pass \`${MODELS.startModel}\` (an alias: ${listed(MODELS.aliases)}) and \`${MODELS.startEffort}\` ` +
  `(${listed(MODELS.efforts)}) on its ${MODELS.startTool} tool call. They hold for that start alone and win over the role's own.`;

export const claudeCodeModels: ModelAdvice = {
  choices(role: string): readonly ModelChoice[] {
    return MODEL_OFFER_ROLES.includes(role) ? MODEL_OFFERS.map((offer) => ({ ...offer })) : [];
  },
  startOn: START_ON_ANOTHER_MODEL,
};
