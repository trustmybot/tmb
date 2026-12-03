// The one case where a feature branch's push replaces what origin holds: a reopen that moved the
// branch to the base tip after a squash merge, so its new tip does not descend from the old one.
import type { Store } from "../../record/index.ts";

/**
 * The old tip a feature branch's newest reopen moved away from without a merge (how moved_to_base),
 * which origin may still hold; undefined when its newest reopen merged or fast-forwarded, or it has none.
 * pushFeature replaces origin's copy only while origin is still at this commit.
 */
export function replacedTip(store: Store, featureName: string): string | undefined {
  const feature = store.findFeature(featureName);
  if (feature === null) return undefined;
  const reopen = store.history(feature.id).findLast((event) => event.type === "updated" && event.data.reopened === true);
  return reopen?.data.how === "moved_to_base" && typeof reopen.data.from === "string" ? reopen.data.from : undefined;
}
