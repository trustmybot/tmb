// The papers and claim registries the paper tests review.
import { reviewStructure, type StructuralReview } from "../../../../src/engine/paper/index.ts";

/** The review of a paper and registry that parse. */
export function reviewed(markdown: string, registry: unknown): Extract<StructuralReview, { ok: true }> {
  const review = reviewStructure(markdown, registry);
  if (!review.ok) throw new Error(`parse failed: ${review.error.reason}`);
  return review;
}

/** A claim of a registry, empty but for `fields`. */
export const claim = (id: string, fields: Record<string, unknown> = {}) => ({ id, kind: "finding", scope: "at high effort", parents: [], evidence: [], ...fields });
