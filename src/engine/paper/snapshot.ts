// The review snapshot (PAPER_REVIEW.md section 7, Edge case 6): the argument graph and each claim's
// verdicts at one commit, with the git blob hash of every input the review read, so a project may
// commit it beside the paper and a pull request's diff shows how an edit changed the argument. It is
// a pure function of those inputs: no commit id, time or out path, and one node, edge, claim and
// input per line, so a line diff reads as one change each.
import { compareText } from "./findings.ts";
import { canonical, EDGE_KINDS, type ArgumentGraph, type GraphEdge, NODE_KINDS, type NodeKind } from "./graph.ts";
import type { ClaimVerdict, Verdict } from "./propagation.ts";
import type { RegistryEntry } from "./registry.ts";
import type { ClaimReview } from "./review-model.ts";

export const SNAPSHOT_VERSION = 1;

export type SnapshotNode = { id: string; kind: NodeKind; entry: RegistryEntry };
/** `verdict` is the claim's own, from its predicate and evidence; `finalVerdict` the one propagation gives. */
export type SnapshotClaim = { id: string; verdict: Verdict; finalVerdict: Verdict; accepted: boolean; fingerprint: string | null };
export type ReviewSnapshot = {
  version: typeof SNAPSHOT_VERSION;
  paper: string;
  registry: string;
  /** The git blob hash of the paper, the registry and each data file read, by repo path. */
  inputs: Record<string, string>;
  nodes: SnapshotNode[];
  edges: GraphEdge[];
  claims: SnapshotClaim[];
};

export type SnapshotInput = {
  paper: string;
  registry: string;
  inputs: Readonly<Record<string, string>>;
  graph: ArgumentGraph;
  verdicts: readonly ClaimVerdict[];
  claims: readonly ClaimReview[];
};

/** Where a paper's committed snapshot sits: beside it, as `<paper without extension>.review.json`. */
export function snapshotPathOf(paper: string): string {
  const extension = /\.[^./]*$/.exec(paper)?.[0] ?? "";
  return `${paper.slice(0, paper.length - extension.length)}.review.json`;
}

export function buildSnapshot(input: SnapshotInput): ReviewSnapshot {
  const ownVerdicts = new Map(input.verdicts.map((verdict) => [verdict.id, verdict.verdict]));
  return {
    version: SNAPSHOT_VERSION,
    paper: input.paper,
    registry: input.registry,
    inputs: Object.fromEntries(Object.entries(input.inputs).sort(([a], [b]) => compareText(a, b))),
    nodes: input.graph.nodes.map(({ id, kind, entry }) => ({ id, kind, entry })).sort((a, b) => NODE_KINDS.indexOf(a.kind) - NODE_KINDS.indexOf(b.kind) || compareText(a.id, b.id)),
    edges: input.graph.edges.map(({ from, to, kind }) => ({ from, to, kind })).sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to) || EDGE_KINDS.indexOf(a.kind) - EDGE_KINDS.indexOf(b.kind)),
    claims: input.claims
      .map((claim) => ({ id: claim.id, verdict: ownVerdicts.get(claim.id) ?? "untested", finalVerdict: claim.verdict, accepted: claim.accepted, fingerprint: claim.fingerprint }))
      .sort((a, b) => compareText(a.id, b.id)),
  };
}

const line = (value: unknown) => JSON.stringify(canonical(value));

/** Canonical JSON: keys in code-point order, and each element of a list or of `inputs` on its own line. */
export function serializeSnapshot(snapshot: ReviewSnapshot): string {
  const fields = Object.keys(snapshot).sort(compareText) as (keyof ReviewSnapshot)[];
  const written = fields.map((field) => {
    const value = snapshot[field];
    const name = JSON.stringify(field);
    if (Array.isArray(value)) return value.length === 0 ? `  ${name}: []` : `  ${name}: [\n${value.map((item) => `    ${line(item)}`).join(",\n")}\n  ]`;
    if (typeof value === "object" && value !== null) {
      const entries = Object.entries(value).sort(([a], [b]) => compareText(a, b));
      return entries.length === 0 ? `  ${name}: {}` : `  ${name}: {\n${entries.map(([key, item]) => `    ${JSON.stringify(key)}: ${line(item)}`).join(",\n")}\n  }`;
    }
    return `  ${name}: ${line(value)}`;
  });
  return `{\n${written.join(",\n")}\n}\n`;
}

export type SnapshotRead = { ok: true; snapshot: ReviewSnapshot } | { ok: false; reason: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A committed snapshot's text read back; refused with why when it is not JSON, of another version or not a snapshot's shape. */
export function readSnapshot(text: string): SnapshotRead {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, reason: `it is not valid JSON: ${(error as Error).message}` };
  }
  if (!isRecord(parsed)) return { ok: false, reason: "it is not a JSON object" };
  if (parsed.version !== SNAPSHOT_VERSION) return { ok: false, reason: `its version ${JSON.stringify(parsed.version ?? null)} is unknown; the tools read version ${SNAPSHOT_VERSION}` };
  const { paper, registry, inputs, nodes, edges, claims } = parsed;
  if (typeof paper !== "string" || typeof registry !== "string") return { ok: false, reason: "it names no paper or registry" };
  if (!isRecord(inputs) || !Object.values(inputs).every((hash) => typeof hash === "string")) return { ok: false, reason: "its inputs are not a map of repo paths to blob hashes" };
  if (!Array.isArray(nodes) || !Array.isArray(edges) || !Array.isArray(claims)) return { ok: false, reason: "its nodes, edges or claims are not lists" };
  return { ok: true, snapshot: { version: SNAPSHOT_VERSION, paper, registry, inputs: inputs as Record<string, string>, nodes, edges, claims } };
}

/** The repo paths whose blob hash differs between two input maps, or that only one holds, in code-point order. */
export function changedInputs(recorded: Readonly<Record<string, string>>, current: Readonly<Record<string, string>>): string[] {
  return [...new Set([...Object.keys(recorded), ...Object.keys(current)])].filter((file) => recorded[file] !== current[file]).sort(compareText);
}
