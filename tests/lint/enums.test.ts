// docs/contributing/ENUMS.md lists every set of allowed values in the record and the code graph
// (trustmybot/tmb#440). This lint compares each of its value tables with the one list in code it
// documents, in both directions: a value the code has must be documented, and a documented value
// must be in the code. The record's lists come from values.ts, actor.ts and projections.ts; the code
// graph's from the CHECK lists of a fresh graph database. Each section maps to its source in SOURCES.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openGraphDb } from "../../src/engine/graph/index.ts";
import { CONCEPT_KINDS } from "../../src/engine/graph/index.ts";
import { NODE_LABELS } from "../../src/engine/graph/index.ts";
import { TMB_EVENT_TYPES } from "../../src/engine/hooks/decide.ts";
import { CHANNELS } from "../../src/engine/platform/program.ts";
import { ACTOR_KINDS, ROLES } from "../../src/engine/record/actor.ts";
import { DECIDED_BY } from "../../src/engine/record/attribution.ts";
import { RECORD_KINDS } from "../../src/engine/record/projections.ts";
import {
  ACCOUNT_ROLES,
  AMOUNT_SOURCES,
  BILLINGS,
  COMMENT_KINDS,
  DELIVERY_RULES,
  DOC_STATES,
  ANSWERED_BY,
  EXTENSION_KINDS,
  EXTENSION_STATES,
  FAILED_CHECK_ENDINGS,
  FAILED_CHECK_PLACES,
  FEATURE_STATES,
  GATE_DECISIONS,
  DECISION_LINK_KINDS,
  DECISION_LINK_TARGETS,
  DECISION_STATUSES,
  ISSUE_LINK_KINDS,
  ISSUE_LINK_STAGES,
  ISSUE_PRIORITIES,
  ISSUE_STATES,
  ISSUE_STATUSES,
  ISSUE_STATUS_CATEGORIES,
  MARK_KINDS,
  MARK_STATES,
  MESSAGE_KINDS,
  BOTOB_DELIVERY_STATES,
  BOTOB_ENQUEUE_STATES,
  MESSAGE_ROUTE_OUTCOMES,
  MESSAGE_STATES,
  MESSAGE_TRANSPORTS,
  MILESTONE_STATES,
  PENDING_CHANGE_STATES,
  PENDING_POST_STATES,
  REMOTE_EDIT_STATES,
  PULL_REQUEST_LINK_SOURCES,
  PULL_REQUEST_STATES,
  PULL_REQUEST_TASK_LINK_SOURCES,
  ROLE_CHANGE_KINDS,
  ROLE_STATES,
  SESSION_NAME_SOURCES,
  STOP_CAUSES,
  TASK_MOVE_CAUSES,
  USAGE_SOURCES,
  EFFORT_SOURCES,
} from "../../src/engine/record/values.ts";
import { FAILED_CONCLUSIONS, PASSED_CONCLUSIONS } from "../../src/syncer/github.ts";
import { STALL_JUDGMENTS } from "../../src/engine/session/index.ts";
import { WITHOUT_EVIDENCE } from "../../src/engine/tools/handlers/code-graph-passthrough.ts";
import { PUSH_RESULTS } from "../../src/engine/tools/handlers/fold.ts";
import { GRAPH_LOOKUPS } from "../../src/engine/tools/handlers/graph.ts";
import { PANEL_REPORT, VERDICTS } from "../../src/engine/tools/handlers/review-inputs.ts";
import { REVIEW_STRATEGIES } from "../../src/engine/tools/handlers/common.ts";
import { TASK_KINDS, TASK_LIST_STATES } from "../../src/engine/tools/handlers/task-inputs.ts";
import { REVIEW_MODES } from "../../src/engine/record/tasks.ts";

setDefaultTimeout(30_000);

const ROOT = path.resolve(import.meta.dir, "../..");
const DOC = "docs/contributing/ENUMS.md";

/** A graph column's CHECK list, read from the fresh graph database once it is open. */
type GraphCheck = { graphCheck: string };
/** What a section, or one Column of a section's table, is compared with: a list in code, a CHECK in the graph, or nothing, with why. */
type Source = readonly string[] | GraphCheck | { skip: string };

/** Every kind of edge the installed code graph package defines, read from its `EdgeType` union: the package exports no list of them. */
function edgeKinds(): string[] {
  const contract = readFileSync(path.join(ROOT, "node_modules/@trustmybot/code-graph/src/languages/contract.ts"), "utf8");
  const union = /export type EdgeType =([^;]*);/.exec(contract.replace(/\/\/.*$/gm, ""))?.[1] ?? "";
  return [...union.matchAll(/'(\w+)'/g)].map((match) => match[1]!);
}

/**
 * Each section of ENUMS.md, by the text after "### ", and the source of its values. A section whose
 * table has a Column column, or the "Owned by the code" and "Outside the databases" tables, maps each
 * row's column by its name. A section or a row with no single exported list in code is skipped, and says why.
 */
const SOURCES: ReadonlyArray<{ section: string; column?: string; source: Source }> = [
  { section: "`events.record_kind` — what an event is about", source: RECORD_KINDS },
  { section: "`events.type` — event type", source: { skip: "EventType in projections.ts is a type; no list is exported" } },
  { section: "`events.actor_kind` and `actor_role` — who wrote", column: "actor_kind", source: ACTOR_KINDS },
  // The row "a created role's name" names no value in backticks, so only the shipped roles are compared.
  { section: "`events.actor_kind` and `actor_role` — who wrote", column: "actor_role", source: ROLES },
  { section: "`issues.state` — issue lifecycle", source: ISSUE_STATES },
  { section: "`issues.priority` — how pressing an issue is", source: ISSUE_PRIORITIES },
  { section: "`issues.status` — an issue's status, not a task's state", source: ISSUE_STATUSES },
  { section: "`issues.status_category` — the category of an issue's status", source: ISSUE_STATUS_CATEGORIES },
  { section: "`issues.decided_by` — whose decision a post carries", source: DECIDED_BY },
  { section: "`issue_links.kind` — how one issue links to another", source: ISSUE_LINK_KINDS },
  { section: "`issue_links.stage` — what a blocked_by link blocks", source: ISSUE_LINK_STAGES },
  { section: "`decision_links.kind` — how a decision links to what it concerns", source: DECISION_LINK_KINDS },
  { section: "`decision_links.target_kind` — what a decision link points at", source: DECISION_LINK_TARGETS },
  { section: "A decision's status", source: DECISION_STATUSES },
  { section: "`comments.kind` — narrative kind in issue comments", source: COMMENT_KINDS },
  { section: "`milestones.state` — milestone lifecycle", source: MILESTONE_STATES },
  { section: "`pending_changes.state` — a change that waits for the remote", source: PENDING_CHANGE_STATES },
  { section: "`pending_posts.state` — a local issue or comment to be posted", source: PENDING_POST_STATES },
  { section: "`remote_edits.state` — an edit on the remote of a text of the user's", source: REMOTE_EDIT_STATES },
  { section: "`pull_requests.state` — a pull request on the remote", source: PULL_REQUEST_STATES },
  { section: "`pull_requests.link_source` — how a pull request was linked to its work", source: PULL_REQUEST_LINK_SOURCES },
  { section: "`pull_request_tasks.link_source` — how a pull request was linked to a task", source: PULL_REQUEST_TASK_LINK_SOURCES },
  { section: "`pull_requests.mergeable` — whether a pull request can merge", source: { skip: "GitHub's own enum, kept as it comes in lowercase; no list in code" } },
  { section: "`pull_requests.merge_state` — how a pull request stands for its merge", source: { skip: "GitHub's own enum, kept as it comes in lowercase; no list in code" } },
  { section: "`pull_request_reviews.state` — a review's verdict on the remote", source: { skip: "GitHub's own enum, kept as it comes in lowercase; no list in code" } },
  { section: "`accounts.role` — an account's role in a repo", source: ACCOUNT_ROLES },
  { section: "`failed_checks.ran_on` — where a failed check ran", source: FAILED_CHECK_PLACES },
  { section: "`failed_checks.conclusion` — how a failed check ended", source: FAILED_CONCLUSIONS },
  { section: "`passed_checks.conclusion` — how a passed check ended", source: PASSED_CONCLUSIONS },
  { section: "A failed check's ending", source: FAILED_CHECK_ENDINGS },
  // task_list's filter is the states and `all`, which the section says is not a state.
  { section: "`tasks.state` — task lifecycle", source: TASK_LIST_STATES.filter((state) => state !== "all") },
  { section: "Task move causes", source: TASK_MOVE_CAUSES },
  { section: "`tasks.kind` — who writes the task", source: TASK_KINDS },
  { section: "`tasks.spec` `review.value` — how the change is reviewed", source: REVIEW_STRATEGIES },
  { section: "`tasks.review_mode` — the mode a task follows", source: REVIEW_MODES },
  { section: "`tasks.push_result` — the backup push at close", source: PUSH_RESULTS },
  { section: "`features.state` — feature branch lifecycle", source: FEATURE_STATES },
  { section: "`features.opened_review` — the review the planner last opened", source: REVIEW_STRATEGIES },
  { section: "`reviews.verdict` — reviewer verdict", source: [...VERDICTS, PANEL_REPORT] },
  { section: "`runs.outcome` — how a run ended", source: { skip: "FINISHED and STOPPED are separate constants in host-runs.ts; no list is exported" } },
  { section: "`runs.stop_cause` — why a stopped run stopped", source: STOP_CAUSES },
  { section: "`questions.answered_by` — who gave an answer", source: ANSWERED_BY },
  { section: "`runs.usage_source` — where a run's tokens came from", source: USAGE_SOURCES },
  { section: "`runs.billing` and `sessions.billing` — how the host was billed", source: BILLINGS },
  { section: "`conversations.name_source` — where a conversation's name came from", source: SESSION_NAME_SOURCES },
  { section: "`messages.kind` — what a message between sessions is", source: MESSAGE_KINDS },
  { section: "`messages.state` — how a notice or a request stands", source: MESSAGE_STATES },
  { section: "`deliveries.rule` — why news was delivered to a session", source: DELIVERY_RULES },
  { section: "`message_routes.transport` — what a request's wake goes through", source: MESSAGE_TRANSPORTS },
  { section: "`message_routes.outcome` — how the send of a request's wake stands", source: MESSAGE_ROUTE_OUTCOMES },
  { section: "`botob_wake_routes.enqueue` — submission evidence", source: BOTOB_ENQUEUE_STATES },
  { section: "`botob_wake_routes.delivery` — delivery evidence", source: BOTOB_DELIVERY_STATES },
  { section: "An amount's source — whose figure an amount of money is", source: AMOUNT_SOURCES },
  { section: "`runs.effort_source` — where a run's effort came from", source: EFFORT_SOURCES },
  { section: "`check_runs.result` — result of a task's checks", source: { skip: "CheckStatus in gates/checks.ts is a type; no list is exported" } },
  { section: "`gate_decisions.decision` — the gate's answer", source: GATE_DECISIONS },
  { section: "`gate_decisions.event` — host events", source: TMB_EVENT_TYPES },
  { section: "`review_marks.kind` and `review_marks.state` — review marks", column: "kind", source: MARK_KINDS },
  { section: "`review_marks.kind` and `review_marks.state` — review marks", column: "state", source: MARK_STATES },
  { section: "`role_changes.change` — a grant or a revoke", source: ROLE_CHANGE_KINDS },
  { section: "`roles.state` — a created role's life", source: ROLE_STATES },
  { section: "`docs.state` — a design document's life", source: DOC_STATES },
  { section: "`extensions.kind` — what a project adds to its team", source: EXTENSION_KINDS },
  { section: "`extensions.state` — an extension's life", source: EXTENSION_STATES },
  { section: "`edges.resolution`", source: { graphCheck: "edges.resolution" } },
  { section: "`edges.kind`", source: edgeKinds() },
  { section: "`concepts.kind` and `concepts.status`", column: "kind", source: { graphCheck: "concepts.kind" } },
  { section: "`concepts.kind` and `concepts.status`", column: "kind", source: CONCEPT_KINDS },
  { section: "`concepts.kind` and `concepts.status`", column: "status", source: { graphCheck: "concepts.status" } },
  { section: "`areas.status`", source: { graphCheck: "areas.status" } },
  { section: "Owned by the code", column: "layers.layer", source: { skip: "a pattern with a task's or feature's id, not a list" } },
  { section: "Owned by the code", column: "files.lane", source: { skip: "written as literals in graph/build.ts; no list is exported" } },
  { section: "Owned by the code", column: "dirs.summary_source", source: { skip: "written as literals by the graph's summaries; no list is exported" } },
  { section: "Owned by the code", column: "files.summary_source", source: { skip: "written as literals by the graph's summaries; no list is exported" } },
  { section: "Owned by the code", column: "files.language_type", source: { skip: "Linguist's types, written by the @trustmybot/code-graph package; tmb carries no Linguist and no list is exported" } },
  { section: "Owned by the code", column: "symbols.kind", source: Object.values(NODE_LABELS) },
  { section: "Owned by the code", column: "misses.lookup", source: GRAPH_LOOKUPS },
  { section: "Outside the databases", column: "Channel", source: CHANNELS },
  { section: "Outside the databases", column: "Operation refusal code", source: { skip: "HandlerErrorCode in platform is a type; no list is exported" } },
  { section: "Outside the databases", column: "Why the record did not open", source: { skip: "StoreOpenFailure in record/open.ts is a type; no list is exported" } },
  { section: "Outside the databases", column: "`tmb doctor` check status", source: { skip: "Status in doctor/types.ts is a type; no list is exported" } },
  { section: "Outside the databases", column: "Feedback program setting", source: { skip: "FeedbackSetting in feedback/setting.ts is a type; no list is exported" } },
  { section: "Outside the databases", column: "Why `code_graph_diff` gives a changed file no symbols", source: Object.keys(WITHOUT_EVIDENCE) },
  { section: "Outside the databases", column: "Stall judgment", source: STALL_JUDGMENTS },
];

/**
 * Graph CHECK lists ENUMS.md names in prose, not in a value table: each value must appear in backticks
 * in the named section.
 */
const GRAPH_CHECKS_IN_PROSE: ReadonlyArray<{ graphCheck: string; section: string }> = [
  { graphCheck: "edges.call_state", section: "`edges.resolution`" },
  { graphCheck: "edges.strategy", section: "`edges.resolution`" },
  { graphCheck: "edges.reason", section: "`edges.resolution`" },
];

type DocSection = { heading: string; text: string };

/** Every "## " and "### " section of the page, by its heading's text, with its text up to the next heading. */
function sections(markdown: string): DocSection[] {
  const found: DocSection[] = [];
  let current: DocSection | null = null;
  for (const line of markdown.split("\n")) {
    const heading = /^(#{1,3}) (.*)$/.exec(line);
    if (heading !== null) {
      current = heading[1] === "#" ? null : { heading: heading[2] as string, text: "" };
      if (current !== null) found.push(current);
    } else if (current !== null) current.text += `${line}\n`;
  }
  return found;
}

/** The rows of a section's first table, as maps from header to cell. */
function rowsOf(text: string): Array<Record<string, string>> {
  const lines = text.split("\n").filter((line) => line.startsWith("|"));
  const split = (line: string): string[] => line.slice(1, -1).split("|").map((cell) => cell.trim());
  const header = lines[0] === undefined ? [] : split(lines[0]);
  return lines.slice(2).map((line) => Object.fromEntries(split(line).map((cell, i) => [header[i] ?? String(i), cell])));
}

const backticked = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string);

/** The values a section documents: its Value column, or its Values column, for the rows whose Column (or Vocabulary) cell is `column`. */
function documentedValues(section: DocSection, column: string | undefined): string[] {
  const rows = rowsOf(section.text);
  const values: string[] = [];
  for (const row of rows) {
    const key = row.Column ?? row.Vocabulary;
    if (column !== undefined && key !== undefined && key !== column && backticked(key)[0] !== column) continue;
    values.push(...backticked(row.Value ?? row.Values ?? ""));
  }
  return values;
}

/** Each column with a `CHECK (column IN (...))` in a database's tables, and the values it allows. */
function graphChecks(db: Database): Map<string, string[]> {
  const checks = new Map<string, string[]>();
  const tables = db.query("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL").all() as { name: string; sql: string }[];
  for (const { name, sql } of tables) {
    for (const match of sql.matchAll(/CHECK \((\w+) IN \(([^)]*)\)\)/g)) {
      checks.set(`${name}.${match[1]}`, backticked((match[2] as string).replaceAll("'", "`")));
    }
  }
  return checks;
}

/** What one comparison finds: the values the code has and the docs do not, and the other way round. */
function missing(where: string, documented: readonly string[], code: readonly string[]): string[] {
  const drifts: string[] = [];
  for (const value of code) if (!documented.includes(value)) drifts.push(`${where}: the code has \`${value}\`, ENUMS.md does not list it`);
  for (const value of documented) if (!code.includes(value)) drifts.push(`${where}: ENUMS.md lists \`${value}\`, the code does not have it`);
  return drifts;
}

describe("ENUMS.md matches the lists in code", () => {
  const markdown = readFileSync(path.join(ROOT, DOC), "utf8");
  const docSections = sections(markdown);
  const byHeading = new Map(docSections.map((s) => [s.heading, s]));
  let dir: string;
  let checks: Map<string, string[]>;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "tmb-enums-"));
    const db = openGraphDb(dir);
    try {
      checks = graphChecks(db);
    } finally {
      db.close();
    }
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("every section with a value table is mapped to a source or skipped with a reason, and every mapped section exists", () => {
    const mapped = new Set(SOURCES.map((s) => s.section));
    const valueSections = docSections.filter((s) => rowsOf(s.text).some((row) => "Value" in row || "Values" in row));
    expect(valueSections.filter((s) => !mapped.has(s.heading)).map((s) => s.heading)).toEqual([]);
    expect([...mapped].filter((heading) => !byHeading.has(heading))).toEqual([]);
  });

  test("every row of a table keyed by column is mapped or skipped", () => {
    const unmapped: string[] = [];
    for (const heading of new Set(SOURCES.filter((s) => s.column !== undefined).map((s) => s.section))) {
      const columns = new Set(SOURCES.filter((s) => s.section === heading).map((s) => s.column));
      for (const row of rowsOf(byHeading.get(heading)?.text ?? "")) {
        const key = row.Column ?? row.Vocabulary ?? "";
        if (!columns.has(key) && !columns.has(backticked(key)[0])) unmapped.push(`${heading}: ${key}`);
      }
    }
    expect(unmapped).toEqual([]);
  });

  test("each mapped table lists exactly the values of its source", () => {
    const drifts: string[] = [];
    for (const { section, column, source } of SOURCES) {
      if ("skip" in source) continue;
      const doc = byHeading.get(section);
      if (doc === undefined) continue;
      const where = column === undefined ? section : `${section} (${column})`;
      const code = "graphCheck" in source ? checks.get(source.graphCheck) : source;
      if (code === undefined) {
        drifts.push(`${where}: the code graph has no CHECK list on ${(source as GraphCheck).graphCheck}`);
        continue;
      }
      const documented = documentedValues(doc, column);
      if (documented.length === 0) drifts.push(`${where}: ENUMS.md lists no value in backticks`);
      drifts.push(...missing(where, documented, code));
    }
    expect(drifts).toEqual([]);
  });

  test("every CHECK list of the code graph is documented, in a table or in the prose of its section", () => {
    const covered = new Set([...SOURCES.flatMap((s) => ("graphCheck" in s.source ? [s.source.graphCheck] : [])), ...GRAPH_CHECKS_IN_PROSE.map((s) => s.graphCheck)]);
    expect([...checks.keys()].filter((column) => !covered.has(column))).toEqual([]);
    const drifts: string[] = [];
    for (const { graphCheck, section } of GRAPH_CHECKS_IN_PROSE) {
      const text = byHeading.get(section)?.text ?? "";
      for (const value of checks.get(graphCheck) ?? []) if (!text.includes(`\`${value}\``)) drifts.push(`${graphCheck}: the code has \`${value}\`, ${section} does not name it`);
    }
    expect(drifts).toEqual([]);
  });
});

describe("the enums comparison names each missing value", () => {
  test("a value on one side only is named, with the side it is on", () => {
    expect(missing("`things.state`", ["open", "shut"], ["open", "closed"])).toEqual([
      "`things.state`: the code has `closed`, ENUMS.md does not list it",
      "`things.state`: ENUMS.md lists `shut`, the code does not have it",
    ]);
  });

  test("a table keyed by column gives each column its own values", () => {
    const section = { heading: "x", text: "| Column | Value | Meaning |\n|---|---|---|\n| `kind` | `flow` | a |\n| `kind` | `rule` | b |\n| `status` | `ok` | c |\n| `kind` | any name | d |\n" };
    expect(documentedValues(section, "kind")).toEqual(["flow", "rule"]);
    expect(documentedValues(section, "status")).toEqual(["ok"]);
  });
});
