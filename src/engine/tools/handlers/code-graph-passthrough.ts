// code-graph's read tools, served from tmb's tool server: tools/list and tools/call pass through to
// code-graph's GraphSession in process, so a tool code-graph adds reaches tmb's agents on a version
// bump. tmb adds what only it knows: the task, feature and repo a read is for, the role's permission,
// the graph brought forward first, its freshness, the issues on each symbol card, and the misses.
import { type Permission, requirePermission } from "../../gates/index.ts";
import { BASE_LAYER, GraphSession, graphDbPath, type JsonValue, PROGRAM_NAME, type Tool, type ToolName, TOOLS, UNTRUSTED_NOTE } from "../../graph/index.ts";
import { type Actor, DONE, IN_PROGRESS, isConsultant, type Store } from "../../record/index.ts";
import { type GraphView, resolveRepo } from "../../workspace/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, validateInput } from "../input.ts";
import type { OperationContext } from "./common.ts";
import { issuesOfFiles } from "./file-issues.ts";
import { mergeBaseOf } from "./review-brief.ts";
import { FEATURE, type GraphAnswer, type Miss, REPO, TASK_ID, withViewAsync } from "./graph-view.ts";
import { changesInForce } from "./roles.ts";

/**
 * code-graph's tools tmb does not serve, each with why. A read-only tool of GraphSession.listTools(), or one of WRITING_CODE_GRAPH_TOOLS,
 * is served unless it is named here (tests/unit/engine/tools/code-graph-passthrough.test.ts holds the contract).
 */
export const EXCLUDED_CODE_GRAPH_TOOLS: Readonly<Record<string, string>> = {
  code_graph_area_list: "tmb serves its own, which adds the files in no area and marks the symbols no longer in the code.",
  code_graph_concept_list: "tmb serves its own, beside code_graph_concept_set, which writes the concepts it lists.",
};

/**
 * A short, human-readable title for each code-graph tool tmb may serve, for tools/list: code-graph
 * sends none, and MCP clients show a tool's title in place of its name. code-graph's own title wins.
 */
export const CODE_GRAPH_TITLES: Readonly<Record<string, string>> = {
  code_graph_map: "Map the repo",
  code_graph_find: "Find code",
  code_graph_symbol: "Look up a symbol",
  code_graph_scope: "Draft a change's scope",
  code_graph_stats: "Show the code graph's stats",
  code_graph_unresolved: "List unresolved calls",
  code_graph_duplicates: "List duplicate symbols",
  code_graph_dead: "List dead code",
  code_graph_impact: "List a change's impact",
  code_graph_tests_for: "List the tests for a change",
  code_graph_path: "List call paths",
  code_graph_edges: "List calls between areas",
  code_graph_diff: "Diff two versions by symbol",
};

/**
 * code-graph's tools tmb serves although their readOnlyHint is false, each with why. Their annotations
 * stay code-graph's; a call needs code_graph.read as every other code-graph tool's does.
 */
export const WRITING_CODE_GRAPH_TOOLS: Readonly<Record<string, string>> = {
  // It writes each side as a diff layer to a graph database, a cache, never the project's files, its index
  // or its refs; tmb fills both sides with commits, so it never reads the main folder's working tree.
  code_graph_diff: "it writes diff layers only to a graph database, a cache, so the reviewer may call it under code_graph.read",
};

/** The permission a call of a served code-graph tool needs, as tmb's own graph reads do. */
const READ_PERMISSION: Permission = "code_graph.read";

/** tmb's fields on every served tool: which code the read is for. The role field is the server's. */
const VIEW_FIELDS = { task_id: TASK_ID, feature: FEATURE, repo: REPO } as const;
const VIEW_SCHEMA: InputSchema = { type: "object", properties: VIEW_FIELDS, required: [], additionalProperties: false };

/**
 * A schema as the JSON value code-graph's tool listing types it: tmb's schemas hold read-only
 * arrays, which JsonValue's mutable arrays do not accept. A key whose value is undefined is left out,
 * as JSON leaves it out.
 */
function asJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(asJsonValue);
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, asJsonValue(item)]));
  throw new TypeError(`a tool's input schema holds only JSON values, got a ${typeof value}`);
}

/** VIEW_FIELDS as the JSON each served tool's input schema carries. */
const VIEW_FIELDS_JSON: Record<string, JsonValue> = Object.fromEntries(Object.entries(VIEW_FIELDS).map(([key, field]) => [key, asJsonValue(field)]));

/** The sentence code_graph_symbol's description gains: tmb joins each card's issues from the record. */
const SYMBOL_ISSUES_NOTE = "Each card also lists the issues whose tasks changed its file.";

/** A code-graph tool tmb serves, read-only or one of WRITING_CODE_GRAPH_TOOLS; its own listing decides which are listed now. */
export function isServedCodeGraphTool(name: string): boolean {
  if (!Object.hasOwn(TOOLS, name) || Object.hasOwn(EXCLUDED_CODE_GRAPH_TOOLS, name)) return false;
  // TOOLS gives annotations only where code-graph overrides its read-only set.
  return TOOLS[name as ToolName].annotations?.readOnlyHint !== false || Object.hasOwn(WRITING_CODE_GRAPH_TOOLS, name);
}

/** Every code-graph tool tmb may serve, by name, whether or not a graph lists it now: for the tools a role may never call. */
export function servedCodeGraphToolNames(): string[] {
  return Object.keys(TOOLS).filter(isServedCodeGraphTool);
}

/** A served tool's input field names, code-graph's and tmb's, without the role. */
export function codeGraphInputFields(name: string): string[] {
  if (!isServedCodeGraphTool(name)) return [];
  return [...Object.keys(TOOLS[name as ToolName].inputSchema.properties), ...Object.keys(VIEW_FIELDS)];
}

/** Where the listing reads which tools a graph holds: the repo's folder and its graph database in tmb's data folder. */
export type CodeGraphListing = { repoDir: string; db: string };

/** The name of a tool code-graph has. */
export type CodeGraphToolName = ToolName;

/** A listing that reads no graph, so lists the tools for every graph: its database file is never there. */
export const NO_GRAPH_LISTING: CodeGraphListing = { repoDir: "", db: "\0no graph" };

/** The listing's source for a project whose repo is unknown, such as one with no record yet: its own folder and graph. */
export function projectListing(projectDir: string): CodeGraphListing {
  return { repoDir: projectDir, db: graphDbPath(projectDir) };
}

/** The listing's source for a project: its default repo's graph, or projectListing with no record or no such repo. */
export function codeGraphListingOf(store: Store | null, projectDir: string): CodeGraphListing {
  if (store === null) return projectListing(projectDir);
  try {
    const repo = resolveRepo(store, projectDir, undefined);
    return { repoDir: repo.dir, db: graphDbPath(projectDir, repo.name) };
  } catch {
    return projectListing(projectDir);
  }
}

/**
 * The code-graph tools tmb lists: each read-only tool GraphSession lists for the repo's graph, and
 * each of WRITING_CODE_GRAPH_TOOLS, except those tmb excludes, with code-graph's name, description, annotations and _meta, tmb's title when code-graph gives none, and tmb's fields
 * added to its input schema. `roleField` is the server's role field, which every tool carries.
 */
export function codeGraphTools(listing: CodeGraphListing, roleField: object): Tool[] {
  return new GraphSession(listing.repoDir, { db: listing.db, layer: BASE_LAYER })
    .listTools()
    .filter((tool) => (tool.annotations?.readOnlyHint === true || Object.hasOwn(WRITING_CODE_GRAPH_TOOLS, tool.name)) && !Object.hasOwn(EXCLUDED_CODE_GRAPH_TOOLS, tool.name))
    .map((tool) => ({
      ...tool,
      ...(tool.title === undefined && Object.hasOwn(CODE_GRAPH_TITLES, tool.name) ? { title: CODE_GRAPH_TITLES[tool.name] } : {}),
      ...(tool.name === "code_graph_symbol" ? { description: `${tool.description ?? ""} ${SYMBOL_ISSUES_NOTE}`.trim() } : {}),
      inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties, ...VIEW_FIELDS_JSON, role: asJsonValue(roleField) } },
    }));
}

/**
 * Calls a served code-graph tool for `actor`: refused without code_graph.read; else the graph is
 * brought forward and read at the base, the feature branch's tip or the task's commit, and code-graph's
 * answer comes back with tmb's freshness, the issues on each symbol card, and any miss recorded.
 * code-graph's refusal is tmb's, its text unchanged.
 */
export async function callCodeGraphTool(store: Store, actor: Actor, name: string, input: Record<string, unknown>, context: OperationContext): Promise<GraphAnswer<object>> {
  if (!isServedCodeGraphTool(name)) throw new HandlerError("not_found", `${name} is not a code-graph tool tmb serves; tools/list names those it serves`);
  requirePermission(actor, READ_PERMISSION, changesInForce(store), actor.kind === "agent" && isConsultant(store, actor.role));
  const { task_id, feature, repo, ...rest } = input;
  const target = validateInput<{ task_id?: string; feature?: string; repo?: string }>(name, VIEW_SCHEMA, { task_id, feature, repo });
  // A task's scope is drafted where it will be cut: with no task or feature named, scope reads the one open feature branch.
  const viewTarget = { taskId: target.task_id, feature: target.feature, repo: target.repo, defaultToFeature: name === "code_graph_scope" };
  return withViewAsync(store, actor, context, viewTarget, async (view, miss) => {
    const args = name === DIFF_TOOL ? diffSides(store, view, target, rest) : rest;
    const result = await new GraphSession(view.repo.dir, { db: view.db, layer: view.layer }).call(name, args);
    const texts = result.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    if (result.isError === true) throw new HandlerError("invalid_input", texts.join("\n"));
    return withTmbFields(store, view, name, rest, texts, miss);
  });
}

const DIFF_TOOL = "code_graph_diff";

/**
 * code_graph_diff's input with both sides filled from the view, so an agent never types a commit id:
 * with `feature`, where the branch leaves its base branch (the merge-base feature_brief reviews from)
 * against its tip; with `task_id`, the task's integrated range or its working range while open. A base or candidate the
 * caller gives wins. Both sides are always commits, so the diff never reads the main folder's working
 * tree or index: `cached`, and a side left open, are refused.
 */
function diffSides(store: Store, view: GraphView, target: { task_id?: string; feature?: string }, input: Record<string, unknown>): Record<string, unknown> {
  if (input.cached !== undefined) throw new HandlerError("refused", `${DIFF_TOOL} compares two commits as tmb holds them, never the main folder's index; leave cached out and name feature, task_id, or base and candidate`);
  const suppliedRange = typeof input.base === "string" && input.base.includes("..");
  const sides = input.base !== undefined && (input.candidate !== undefined || suppliedRange) ? null : viewSides(store, view, target);
  const base = input.base ?? sides?.base;
  // "A..B" or "A...B" alone names both sides, as git diff reads it.
  const range = typeof base === "string" && base.includes("..");
  const candidate = input.candidate ?? (range ? undefined : sides?.candidate);
  if (base === undefined || (candidate === undefined && !range)) {
    throw new HandlerError("invalid_input", `${DIFF_TOOL} compares two commits, never the main folder's working tree: name feature or task_id, or give both base and candidate`);
  }
  return { ...input, base, ...(candidate === undefined ? {} : { candidate }) };
}

/** The two commits the view names: a feature branch's merge-base with its base branch and its tip, or a task's integrated or working range; null with neither named. */
function viewSides(store: Store, view: GraphView, target: { task_id?: string; feature?: string }): { base: string; candidate: string } | null {
  if (target.feature !== undefined) {
    const feature = store.findFeature(target.feature);
    if (feature === null || view.freshness.feature === null) throw new HandlerError("not_found", `no feature branch ${target.feature} in the record; feature_list shows them`);
    const tip = view.freshness.feature.commit;
    return { base: mergeBaseOf(store, view.repo.dir, feature, tip), candidate: tip };
  }
  if (target.task_id === undefined) return null;
  const task = store.getTask(target.task_id);
  if (task === null) throw new HandlerError("not_found", `no task ${target.task_id}`);
  // An open task's commit is its worktree's HEAD, as the view read it; one folded into a feature branch keeps the commit it closed on.
  const candidate = task.state === DONE ? task.commitSha : view.freshness.task?.commit ?? task.commitSha;
  const fold = task.state === IN_PROGRESS || task.commitSha === null
    ? undefined
    : store.history(task.id).findLast(({ data }) => data.state === DONE && data.commit_sha === task.commitSha);
  const base = typeof fold?.data.from === "string" ? fold.data.from : task.baseCommit;
  if (base === null || candidate === null) throw new HandlerError("refused", `task ${task.id} has no ${base === null ? "base commit" : "commit"} in the record; give base and candidate`);
  return { base, candidate };
}

/**
 * code-graph's answer as tmb gives it: its JSON without code-graph's freshness, which tmb's replaces,
 * and without the lines that follow it, which judge the graph against the repo's HEAD rather than the
 * commit tmb read; a text answer as `text`, without code-graph's freshness lines for the same reason.
 */
function withTmbFields(store: Store, view: GraphView, name: string, input: Record<string, unknown>, texts: string[], miss: Miss): object {
  let parsed: unknown;
  try {
    parsed = JSON.parse(texts[0] ?? "");
  } catch {
    return { text: withoutTheirFreshness(texts.join("\n")) };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { text: withoutTheirFreshness(texts.join("\n")) };
  const { freshness: _theirs, untrusted: _note, ...answer } = parsed as Record<string, unknown>;
  noteMisses(name, input, answer, miss);
  if (name === "code_graph_symbol" && Array.isArray(answer.cards) && answer.cards.length > 0) return { ...answer, cards: withIssues(store, view, answer.cards as SymbolCardJson[]) };
  return answer;
}

// How code-graph's freshnessLines opens a text answer: what it was read from, then whether the graph is
// behind HEAD and whether another version of its reader built it. The package does not export the function.
const THEIR_OPENING_LINE = "Code graph of ";
const THEIR_FRESHNESS_FOLLOWERS = ["The code graph is behind: ", `The code graph was built by another version of ${PROGRAM_NAME}'s reader`];

/** A text answer without the freshness lines code-graph opens it with, which tmb's freshness replaces. */
function withoutTheirFreshness(text: string): string {
  const lines = text.split("\n");
  if (!lines[0]?.startsWith(THEIR_OPENING_LINE)) return text;
  let start = 1;
  while (start < lines.length && THEIR_FRESHNESS_FOLLOWERS.some((opening) => lines[start]?.startsWith(opening))) start += 1;
  return lines.slice(start).join("\n");
}

type SymbolCardJson = { symbol: { path: string } } & Record<string, unknown>;

/** Each card with the issues whose closed tasks changed its file, joined from the record and git. */
function withIssues(store: Store, view: GraphView, cards: SymbolCardJson[]): object[] {
  const issues = issuesOfFiles(store, view.repo, [...new Set(cards.map((card) => card.symbol.path))]);
  return cards.map((card) => ({ ...card, issues: issues.get(card.symbol.path) ?? [] }));
}

const isEmpty = (value: unknown): boolean => Array.isArray(value) && value.length === 0;
const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** The misses a lookup that found nothing records under its tool's name, so the graph's gaps reach its maintainers. */
function noteMisses(name: string, input: Record<string, unknown>, answer: Record<string, unknown>, miss: Miss): void {
  switch (name) {
    case "code_graph_map":
      if (isEmpty(answer.dirs)) miss(name, text(input.path) ?? ".", "no such directory");
      return;
    case "code_graph_find":
      if (isEmpty(answer.hits)) miss(name, text(input.query) ?? "");
      return;
    case "code_graph_symbol": {
      const path = text(input.path);
      const symbol = text(input.name) ?? "";
      if (isEmpty(answer.cards)) miss(name, path === undefined ? symbol : `${path}#${symbol}`);
      return;
    }
    case "code_graph_scope":
      for (const anchor of Array.isArray(answer.unresolvedAnchors) ? answer.unresolvedAnchors : []) miss(name, String(anchor), "anchor not found");
      if (isEmpty(answer.files) && isEmpty(answer.tests)) miss(name, text(input.objective) ?? "", "nothing in scope");
      return;
  }
}
