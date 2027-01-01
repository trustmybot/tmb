// "Recommend models" on Claude Code: the model-and-effort pairs onboarding offers for each role,
// and how one Agent start names another. The names and the offers live in host.ts.
import type { ModelAdvice } from "../../engine/index.ts";
import { modelAdviceOf } from "../common/index.ts";
import { claudeModelFamily, MODEL_OFFERS, MODELS } from "./host.ts";

function listed(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

/** The line the planner's role ends with: how a start on Claude Code names another model or effort. */
export const START_ON_ANOTHER_MODEL =
  `To start one subagent on another model or effort, pass \`${MODELS.startModel}\` (an alias: ${listed(MODELS.aliases)}) and \`${MODELS.startEffort}\` ` +
  `(${listed(MODELS.efforts)}) on its ${MODELS.startTool} tool call. They hold for that start alone and win over the role's own, and a role's range still bounds them.`;

export const claudeCodeModels: ModelAdvice = modelAdviceOf(MODEL_OFFERS.map((offer) => ({ ...offer, model: claudeModelFamily(offer.model) ?? offer.model })), START_ON_ANOTHER_MODEL);
