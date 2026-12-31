import type { CallerFile } from "../../graph/index.ts";
import type { Task } from "../../record/index.ts";
import { type InputSchema, validateInput } from "../input.ts";
import { type CriterionMark, storedSpec } from "./task-checklist.ts";

export type ScopeEvidence = { base: string; source: string; anchors: string[]; gaps?: string[] };

const FULL_COMMIT = "^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\\s\\S])";
const EVIDENCE_ITEM = { type: "string", pattern: "^(?=.*\\S)[^\\r\\n\\u2028\\u2029]{1,160}(?![\\s\\S])" } as const;
export const scopeEvidenceSchema: InputSchema = {
  type: "object",
  properties: {
    base: { type: "string", description: "Full Git commit ID the observations came from.", pattern: FULL_COMMIT },
    source: { type: "string", description: "The graph tool or other source of the observations.", pattern: "^(?=.*\\S)[^\\r\\n\\u2028\\u2029]{1,80}(?![\\s\\S])" },
    anchors: { type: "array", description: "Up to eight scoped file or symbol pointers.", items: EVIDENCE_ITEM, maxItems: 8 },
    gaps: { type: "array", description: "Up to eight known gaps that call for targeted reads.", items: EVIDENCE_ITEM, maxItems: 8 },
  },
  required: ["base", "source", "anchors"],
  additionalProperties: false,
};

export function parseScopeEvidence(value: unknown): ScopeEvidence | undefined {
  if (value === undefined) return undefined;
  return validateInput<ScopeEvidence>("scope_evidence", scopeEvidenceSchema, value, {
    base: "scope_evidence.base must be a full Git commit ID",
    source: "scope_evidence.source must be one nonblank line of at most 80 characters",
    anchors: "scope_evidence.anchors takes up to eight nonblank lines of at most 160 characters each",
    gaps: "scope_evidence.gaps takes up to eight nonblank lines of at most 160 characters each",
  });
}

/** A symbol the commit changed or removed, and the files the commit did not change that call or import it. */
export type SymbolCallers = {
  /** Its qualified name, and its file relative to the repo's top. */
  symbol: string;
  kind: string;
  path: string;
  /** True when the commit removed it: its file at the base had it and at the commit does not. */
  removed: boolean;
  /** The first few caller files, by path, each with the tests that cover it. */
  callers: CallerFile[];
  moreCallers: number;
};

export type StoredImpactEvidence = {
  from: string;
  to: string;
  status: "available" | "incomplete" | "unavailable";
  callers?: SymbolCallers[];
  gaps?: string[];
};

export type ReviewImpactEvidence = StoredImpactEvidence | { from: string; to: string; status: "stale"; gaps: string[] };

const IMPACT_BYTE_LIMIT = 4096;

export function specWithImpact(task: Task, marks: CriterionMark[], evidence: StoredImpactEvidence): string {
  const fields = storedSpec(task);
  if (typeof fields.intent !== "string" && marks.length === 0 && fields.checklist === undefined && fields.scopeEvidence === undefined && fields.impactEvidence === undefined) {
    return task.spec;
  }
  return JSON.stringify({
    ...(typeof fields.intent === "string" ? {} : { intent: task.spec }),
    ...fields,
    ...(marks.length === 0 ? {} : { checklist: marks }),
    impactEvidence: boundedImpact(evidence),
  });
}

function boundedImpact(evidence: StoredImpactEvidence): StoredImpactEvidence {
  const fits = (impact: StoredImpactEvidence) => Buffer.byteLength(JSON.stringify(impact)) <= IMPACT_BYTE_LIMIT;
  if (fits(evidence)) return evidence;
  const gaps = ["The impact summary exceeded its size limit. Read the affected files or query the graph for more detail."];
  const callers: SymbolCallers[] = [];
  const bounded: StoredImpactEvidence = {
    from: evidence.from,
    to: evidence.to,
    status: evidence.status === "unavailable" ? "unavailable" : "incomplete",
    gaps,
    ...(evidence.status === "unavailable" ? {} : { callers }),
  };
  for (const gap of evidence.gaps ?? []) {
    gaps.push(gap);
    if (fits(bounded)) continue;
    gaps.pop();
    break;
  }
  if (bounded.status === "unavailable") return bounded;
  for (const caller of evidence.callers ?? []) {
    callers.push(caller);
    if (fits(bounded)) continue;
    callers.pop();
    break;
  }
  return bounded;
}

export function impactForRange(task: Task, from: string, to: string): ReviewImpactEvidence {
  const stored = storedSpec(task).impactEvidence;
  if (!isStoredImpact(stored)) {
    return { from, to, status: "unavailable", gaps: ["No integrated impact was recorded for this task."] };
  }
  if (stored.from !== from || stored.to !== to) {
    return { from: stored.from, to: stored.to, status: "stale", gaps: ["The recorded impact covers a different commit range."] };
  }
  return stored;
}

function isStoredImpact(value: unknown): value is StoredImpactEvidence {
  if (value === null || typeof value !== "object") return false;
  const { from, to, status, callers, gaps } = value as Record<string, unknown>;
  const validGaps = Array.isArray(gaps) && gaps.length > 0 && gaps.every((gap) => typeof gap === "string" && gap.trim() !== "");
  if (typeof from !== "string" || typeof to !== "string") return false;
  if (status === "available") return Array.isArray(callers) && (gaps === undefined || (Array.isArray(gaps) && gaps.length === 0));
  if (status === "incomplete") return Array.isArray(callers) && validGaps;
  return status === "unavailable" && validGaps;
}
