// feature_list with order: the integration order of the open feature branches per repo and base branch,
// read from the record, each branch's tip in git and whether that tip holds its base's head (IP-14, IP-15).
// It reads only: no pull request state, remote check or branch protection is read, nothing is fetched,
// queued or merged, and the record is not written.
import { type Actor, type IntegrationGroup, integrationOrder, type Store } from "../../record/index.ts";
import { validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { baseHeldReader, featureTipReader } from "./feature-branches.ts";
import { featureListSchema, type FeatureSummary } from "./feature-inputs.ts";
import { featureList } from "./features.ts";
import { namedRepoOf } from "./operations.ts";

/** feature_list's run: the integration order when `order` is true, the feature branches otherwise. */
export function featureListOrOrder(store: Store, actor: Actor, input: unknown, context?: OperationContext): FeatureSummary[] | IntegrationGroup[] {
  const given = validateInput<{ order?: boolean; repo?: string }>("feature_list", featureListSchema, input);
  if (given.order !== true) return featureList(store, actor, input, context);
  const repoName = given.repo === undefined ? undefined : namedRepoOf(store, context?.projectDir, "feature_list", given.repo);
  const groups = context === undefined ? integrationOrder(store) : integrationOrder(store, featureTipReader(store, context.projectDir), baseHeldReader(store, context.projectDir));
  return repoName === undefined ? groups : groups.filter((group) => group.repo === repoName);
}

