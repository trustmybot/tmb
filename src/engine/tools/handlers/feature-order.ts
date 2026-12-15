// feature_list with order: the integration order of the open feature branches per repo and base branch,
// read from the record and each branch's tip in git (IP-14, IP-15). It reads only: no pull request state
// is refreshed, nothing is queued or merged, and the record is not written.
import { type Actor, type IntegrationGroup, integrationOrder, type Store, type TipOf } from "../../record/index.ts";
import { validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { featureDir, featureTip } from "./feature-branches.ts";
import { featureListSchema, type FeatureSummary } from "./feature-inputs.ts";
import { featureList } from "./features.ts";

/** feature_list's run: the integration order when `order` is true, the feature branches otherwise. */
export function featureListOrOrder(store: Store, actor: Actor, input: unknown, context?: OperationContext): FeatureSummary[] | IntegrationGroup[] {
  const given = validateInput<{ order?: boolean }>("feature_list", featureListSchema, input);
  if (given.order !== true) return featureList(store, actor, input, context);
  return integrationOrder(store, context === undefined ? undefined : tipsIn(store, context.projectDir));
}

function tipsIn(store: Store, projectDir: string): TipOf {
  return (feature) => {
    try {
      return featureTip(featureDir(store, projectDir, feature), feature);
    } catch {
      return null;
    }
  };
}
