import { onTestFinished } from "bun:test";
import { type HostModelRules, modelRulesOf, registerHostModels } from "../../src/engine/workspace/index.ts";

export function setHostModelRulesForTest(id: string, rules: HostModelRules): void {
  const previousRules = modelRulesOf(id);
  onTestFinished(() => registerHostModels(id, previousRules));
  registerHostModels(id, rules);
}
