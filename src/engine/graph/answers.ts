// What tmb reads of code-graph's answers: each function tmb asks, a question that a small sample repo gives
// a full answer to, and the fields tmb reads of that answer. A code-graph that renamed one offers the same
// names (names.ts) and breaks each reader, so check-copy.ts asks every question here before a copy is used.
// When a reader in src/engine, src/cli or src/dashboard takes another field, add it here. Left out, as an
// answer, or that of a copy tmb can use, may lack them: a callee's `own`, a card's `callsNote`, a tool's `title` and
// `description`, and what installTool, which downloads, answers. A question that has an answer only while
// code-graph lacks something is marked `mayBeEmpty`, so a later copy that lacks it no more is not refused.
import type { Database } from "bun:sqlite";
import { runningName } from "../platform/index.ts";
import type { CodeGraphModules } from "./copy.ts";
import { readsInNewNames } from "./former-field-names.ts";

/** The sample repo's files, by path: as little as gives each question below an item to answer with. */
export const SAMPLE_FILES: Readonly<Record<string, string>> = {
  "src/greeting.ts": "export function greeting(times: number): string {\n  return times > 1 ? greeting(times - 1) : word();\n}\nfunction word(): string {\n  return \"hello\";\n}\n",
  "src/said.ts": 'import { greeting } from "./greeting.ts";\nexport function said(): string {\n  return greeting(2);\n}\n',
  "src/said.test.ts": 'import { said } from "./said.ts";\nexport function saysHello(): void {\n  said();\n}\n',
  "db/shop.sql": "CREATE TABLE buyer (id INTEGER PRIMARY KEY);\nCREATE TABLE sale (id INTEGER PRIMARY KEY, buyer_id INTEGER REFERENCES buyer (id));\n",
  "db/unread.sql": "CREATE TABLE (((;\n",
  "src/unread.f90": "end\n",
};
const SYMBOL = "greeting";
const SYMBOL_FILE = "src/greeting.ts";
const UNREAD_FILE = "src/unread.f90";
const AREA = "greetings";
const DATABASE = "shop";
const ACTOR = { kind: "program", source: "check" } as const;

/** What the questions are asked of: a code-graph, and the sample repo with its graph, open to write. */
export type Sample = CodeGraphModules & { db: Database; repoDir: string; stateDir: string };

/** Which part of a question's answer may be empty when a code-graph supports more. */
export type MayBeEmpty = {
  /** The answer itself may be null (such as a language code-graph does not know). */
  answer?: true;
  /** Lists that may be empty: `"[]"` for an answer that is itself a list, or `"<path>[]"` for a field's list; a null list is refused, as is a null item in a list whose items' fields are read or that ends in `!`. */
  lists?: readonly string[];
  /** Fields holding sub-fields that may be left out (`undefined`), by path (such as `"unreadFile"` or `"tool"`); `null` is refused when it is `null` on every item that has the field (on one item or all), and passes on some items only. */
  omitted?: readonly string[];
};

export type Question = {
  /** The function asked, or the tool GraphSession serves. */
  name: string;
  ask: (sample: Sample) => unknown;
  /**
   * The fields read of the answer, each by its path: `[]` is each item of a list. A `null` answer
   * (unless `mayBeEmpty.answer` is set), a `null` list, a `null` item in a list whose items' fields are
   * read or that ends in `[]!`, a `null` object field whose sub-fields are read when it is `null` on
   * every item that has it (including `mayBeEmpty.omitted` fields; on some items only, as a call with
   * no target, it passes), and any `!`-marked field that is `null` are refused. A field ending in `?` is
   * there only on some items; an unmarked leaf field may be `null`.
   */
  fields: readonly string[];
  /** Which part of the answer may be empty when a copy supports more. */
  mayBeEmpty?: MayBeEmpty;
};

/** The sample's function, as a concept's anchor is written. */
const ANCHOR = `${SYMBOL_FILE}#${SYMBOL}`;
const placed = [{ path: SYMBOL_FILE, qualifiedName: SYMBOL }];

/** The reads as tmb makes them, so a copy that answers former field names is asked as tmb asks it. */
const named = ({ cg }: Sample) => readsInNewNames(() => cg);

const area = (sample: Sample, include: string[], { cg, db } = sample) =>
  named(sample).upsertArea(db, ACTOR, { name: AREA, purpose: "Says hello.", include, exclude: [], symbols: placed }, cg.layerRow(db, cg.BASE_LAYER)!.commit_sha);

const concept = ({ cg, db, repoDir }: Sample, name: string) =>
  cg.upsertConcept(db, ACTOR, { name, kind: "flow", body: "Says hello.", anchors: [ANCHOR].map(cg.parseAnchor) }, { repoDir, commit: cg.layerRow(db, cg.BASE_LAYER)!.commit_sha });

const database = ({ cg, db }: Sample, purpose: string) => cg.upsertDatabase(db, ACTOR, { name: DATABASE, purpose, include: ["db"], exclude: [] });

/** A tool's answer, as src/engine/tools/handlers/code-graph-passthrough.ts reads it. */
async function toolAnswer({ mcp, cg, db, repoDir }: Sample, name: string, input: Record<string, unknown>): Promise<unknown> {
  const { content, isError } = await new mcp.GraphSession(repoDir, { db, layer: cg.BASE_LAYER }).call(name, input);
  const [first] = content;
  const text = first?.type === "text" ? first.text : "";
  if (isError === true) throw new Error(text);
  return JSON.parse(text);
}
const tool = (name: string, input: Record<string, unknown>, fields: readonly string[]): Question => ({ name, ask: (sample) => toolAnswer(sample, name, input), fields });

/** The copy of a language's tool, unless it is of the other kind: tmb takes a library or a program for any language. */
function toolCopy({ cg }: Sample, language: string, kind: "library" | "program"): unknown {
  const named = cg.languageNamed(language);
  if (named === null) return null;
  if (typeof named !== "object") return named;
  if (named.tool === undefined) return null;
  const copy = named.tool !== null && typeof named.tool === "object" ? named.tool.copy : undefined;
  if (copy === null || typeof copy !== "object") return undefined;
  const otherKind = kind === "library" ? "program" : "library";
  return otherKind in copy ? null : copy;
}

/** No program on the PATH, so each tool is missing and none is started. */
const nowhere = ({ stateDir }: Sample) => ({ searchPath: "", stateDir });

const AREA_FIELDS = ["id", "name!", "purpose!", "parent", "include[]!", "exclude!", "symbols[].path!", "symbols[].qualifiedName!", "symbols[].present", "builtin", "status", "statusReason", "files"];
const CONCEPT_FIELDS = ["id", "name!", "kind!", "body!", "designPage", "status", "statusReason", "anchors[].path!", "anchors[].qualifiedName!", "anchors[].present"];
const DATABASE_FIELDS = ["name!", "purpose!", "include!", "exclude!"];
const CALL_COUNTS = ["resolved", "external", "unresolved"];
const under = (path: string, fields: readonly string[]): string[] => fields.map((field) => `${path}.${field}`);

/** In order: a question may need what one before it wrote, and reads only fields one before it checked. */
export const QUESTIONS: readonly Question[] = [
  { name: "machinePlaces", ask: ({ cg }) => cg.machinePlaces(process.env, runningName()), fields: ["searchPath!", "stateDir"] },
  {
    name: "buildLayer",
    ask: ({ cg, db, repoDir, stateDir }) => cg.buildLayer(db, repoDir, "HEAD", cg.BASE_LAYER, { places: { ...cg.machinePlaces(process.env, runningName()), stateDir } }),
    fields: ["commit!", "files", "symbols", "functions", "notParsed", "notRead!"],
  },
  { name: "NODE_LABELS", ask: ({ cg }) => cg.NODE_LABELS, fields: ["file", "type"] },
  {
    name: "layerRow",
    ask: ({ cg, db }) => cg.layerRow(db, cg.BASE_LAYER),
    fields: ["commit_sha!", "extractor", "built_at", "built_with", "files", "symbols", "strategy", "strategy_note", "actionable_note"],
  },
  { name: "layerNotRead", ask: ({ cg, db }) => cg.layerNotRead(db, cg.BASE_LAYER), fields: ["statements"] },
  { name: "notReadNote", ask: ({ cg, db }) => cg.notReadNote(db, cg.BASE_LAYER, UNREAD_FILE), fields: ["unreadFile.language"], mayBeEmpty: { omitted: ["unreadFile"] } },
  { name: "layerNoteParts", ask: ({ cg }) => cg.layerNoteParts(null), fields: ["[]!"] },
  { name: "languageCounts", ask: ({ cg, db }) => cg.languageCounts(db, cg.BASE_LAYER), fields: ["[].language", "[].files"] },

  { name: "upsertArea", ask: (sample) => area(sample, ["src"]), fields: under("area", AREA_FIELDS) },
  { name: "upsertArea", ask: (sample) => area(sample, ["no-such-folder"]), fields: ["reason!"] },
  { name: "listAreas", ask: (sample) => named(sample).listAreas(sample.db).filter((each) => !each.builtin), fields: under("[]", AREA_FIELDS) },
  { name: "mainAreasOfPaths", ask: ({ cg, db }) => ({ area: cg.mainAreasOfPaths(db, [SYMBOL_FILE])[0] }), fields: ["area"] },
  { name: "removeArea", ask: ({ cg, db }) => cg.removeArea(db, "no such area"), fields: ["reason!"] },
  { name: "unplacedFiles", ask: ({ cg, db }) => cg.unplacedFiles(db, cg.BASE_LAYER, 1), fields: ["count", "files"] },
  { name: "areaFlags", ask: ({ cg, db }) => cg.areaFlags(db, cg.BASE_LAYER), fields: ["unplaced", "broken[]!", "review[]!"] },

  // Its answer goes whole to upsertConcept, so the anchors of the concept below show that it holds what it must.
  { name: "parseAnchor", ask: ({ cg }) => cg.parseAnchor(ANCHOR), fields: [] },
  { name: "upsertConcept", ask: (sample) => concept(sample, "hello"), fields: ["missing!", "pageGone", ...under("concept", CONCEPT_FIELDS)] },
  { name: "upsertConcept", ask: (sample) => concept(sample, "hello again"), fields: ["concept"] },
  { name: "listConcepts", ask: ({ cg, db }) => cg.listConcepts(db), fields: under("[]", CONCEPT_FIELDS) },
  { name: "getConcept", ask: ({ cg, db }) => cg.getConcept(db, "hello"), fields: CONCEPT_FIELDS },
  { name: "conceptPage", ask: ({ cg, db }) => cg.conceptPage(db, cg.BASE_LAYER), fields: under("concepts[]", CONCEPT_FIELDS) },
  { name: "conceptPage", ask: ({ cg, db }) => cg.conceptPage(db, cg.BASE_LAYER, { area: AREA, namesOnly: true, limit: 1 }), fields: ["concepts[].name", "nextOffset!"] },
  // Asked with no limit, as skip_areas asks it, then with one, since only a page before the last has a next.
  { name: "conceptPage", ask: ({ cg, db }) => cg.conceptPage(db, cg.BASE_LAYER, { gaps: "files" }), fields: ["files[]!", "limit!"] },
  { name: "conceptPage", ask: ({ cg, db }) => cg.conceptPage(db, cg.BASE_LAYER, { gaps: "files", limit: 1 }), fields: ["nextOffset!"] },
  { name: "removeConcept", ask: ({ cg, db }) => cg.removeConcept(db, "no such concept"), fields: ["reason!"] },

  { name: "upsertDatabase", ask: (sample) => database(sample, "Holds the sales."), fields: under("database", DATABASE_FIELDS) },
  { name: "upsertDatabase", ask: (sample) => database(sample, "two\nlines"), fields: ["reason"] },
  { name: "listDatabases", ask: ({ cg, db }) => cg.listDatabases(db), fields: under("[]", DATABASE_FIELDS) },
  // tmb asks only whether there is one.
  { name: "getDatabase", ask: ({ cg, db }) => ({ database: cg.getDatabase(db, DATABASE) ?? undefined }), fields: ["database"] },
  { name: "removeDatabase", ask: ({ cg, db }) => cg.removeDatabase(db, "no such database"), fields: ["reason"] },
  {
    name: "databaseOverview",
    ask: ({ cg, db }) => cg.databaseOverview(db, cg.BASE_LAYER),
    fields: ["tablesInNoDatabase", ...under("databases[]", [...DATABASE_FIELDS, "tables", "noCreatingStatement"])],
  },
  {
    name: "databaseDiagram",
    ask: ({ cg, db }) => cg.databaseDiagram(db, cg.BASE_LAYER, DATABASE),
    fields: [
      ...under("tables[]", ["name!", "defined", "marks!", "columns[].name!", "columns[].type", "columns[].notNull", "columns[].primaryKey"]),
      ...under("links[]", ["from", "columns!", "to", "referred!"]),
    ],
  },

  { name: "find", ask: (sample) => named(sample).find(sample.db, sample.cg.BASE_LAYER, SYMBOL), fields: ["[].kind", "[].path!", "[].codeType?", "[].name?!", "[].qualifiedName?!", "[].symbolKind?", "[].line?"] },
  { name: "lookupSymbol", ask: (sample) => named(sample).lookupSymbol(sample.db, sample.cg.BASE_LAYER, SYMBOL), fields: ["cards[].symbol.path"] },
  {
    name: "symbolCard",
    ask: (sample, { cg, db } = sample) => named(sample).symbolCard(db, cg.BASE_LAYER, db.query("SELECT * FROM symbols WHERE layer = ? AND path = ? AND qualified_name = ?").get(cg.BASE_LAYER, SYMBOL_FILE, SYMBOL) as Parameters<typeof cg.symbolCard>[2]),
    fields: [
      ...under("symbol", ["kind", "qualifiedName", "path!", "startLine", "endLine", "signature", "doc"]),
      ...under("callers[]", ["qualifiedName", "kind", "path", "lines!", "moreLines"]),
      ...under("callees[]", ["edge", "resolution", "state", "target.path", "target.qualifiedName", "lines!", "moreLines"]),
      "more.callers",
      "more.callees",
      ...under("calls", CALL_COUNTS),
      "areas",
    ],
  },
  { name: "countsOf", ask: ({ cg }) => cg.countsOf([{ state: "resolved", n: 1 }]), fields: CALL_COUNTS },
  { name: "symbolsInFile", ask: ({ cg, db }) => cg.symbolsInFile(db, cg.BASE_LAYER, SYMBOL_FILE), fields: under("[]", ["id!", "qualifiedName", "kind", "path", "startLine", "endLine"]) },
  {
    name: "callerFilesOf",
    ask: ({ cg, db }) => [...cg.callerFilesOf(db, cg.BASE_LAYER, cg.symbolsInFile(db, cg.BASE_LAYER, SYMBOL_FILE).map(({ id }) => id), new Set()).values()].flat(),
    fields: ["[].path", "[].tests"],
  },

  { name: "languageNamed", ask: ({ cg }) => cg.languageNamed("typescript"), fields: ["name", "tool.name", "tool.copy.what"], mayBeEmpty: { answer: true, omitted: ["tool"] } },
  { name: "languageNamed", ask: (sample) => toolCopy(sample, "typescript", "library"), fields: ["library"], mayBeEmpty: { answer: true } },
  { name: "languageNamed", ask: (sample) => toolCopy(sample, "go", "program"), fields: ["program", "programInstalls"], mayBeEmpty: { answer: true } },
  { name: "toolRows", ask: (sample) => sample.cg.toolRows(["typescript"], nowhere(sample), sample.repoDir), fields: under("[]", ["language!", "tool", "whose", "version", "path"]), mayBeEmpty: { lists: ["[]"] } },
  { name: "missingTools", ask: (sample) => sample.cg.missingTools(["typescript"], nowhere(sample), sample.repoDir), fields: ["notes[]!", ...under("offers[]", ["tool!", "languages!", "copy!", "why!"])], mayBeEmpty: { lists: ["offers[]"] } },

  {
    name: "listTools",
    ask: ({ mcp, cg, db, repoDir }) => new mcp.GraphSession(repoDir, { db, layer: cg.BASE_LAYER }).listTools(),
    fields: ["[].name", "[].inputSchema.properties", "[].annotations.readOnlyHint?"],
  },
  tool("code_graph_map", {}, ["dirs"]),
  tool("code_graph_find", { query: SYMBOL }, ["hits"]),
  tool("code_graph_symbol", { name: SYMBOL }, ["cards[].symbol.path"]),
  tool("code_graph_scope", { objective: SYMBOL, anchors: [SYMBOL] }, ["files", "tests", "unresolvedAnchors"]),
  // The two below tmb hands on whole: these are the parts its roles are told to read, asked with the inputs they are told to give.
  tool("code_graph_impact", { name: SYMBOL }, ["callers[].qualifiedName", "callers[].path", "callers[].depth", "tests[].test"]),
  tool("code_graph_edges", {}, ["edges", "rows[].from", "rows[].to", "rows[].count"]),
];

/**
 * Those of `fields` that `answer` lacks: for one below a field that is itself missing, that field, once.
 * With `mayBeEmpty`, only the parts it names may be empty (see `MayBeEmpty`).
 */
export function fieldsLacking(answer: unknown, fields: readonly string[], mayBeEmpty: MayBeEmpty = {}): string[] {
  if (mayBeEmpty.answer && answer === null) return [];
  return [...new Set(fields.flatMap((field) => lackingAt([answer], field, mayBeEmpty) ?? []))];
}

function lackingAt(answers: readonly unknown[], field: string, mayBeEmpty: MayBeEmpty): string | null {
  const neverNull = field.endsWith("!");
  const raw = neverNull ? field.slice(0, -1) : field;
  const isOnSome = raw.endsWith("?");
  let reached = answers;
  const walked: string[] = [];
  const steps = (isOnSome ? raw.slice(0, -1) : raw).split(".");
  for (const [index, step] of steps.entries()) {
    const name = step.replace("[]", "");
    if (name !== "") {
      walked.push(name);
      const holders = reached.filter((each) => each !== null);
      const holding = holders.filter((each) => typeof each === "object" && (each as Record<string, unknown>)[name] !== undefined);
      const holdsFields = index < steps.length - 1 && !step.endsWith("[]");
      const fieldPath = walked.join(".");
      const mayBeOmitted = holdsFields && (mayBeEmpty.omitted?.includes(fieldPath) ?? false) && holders.length > 0 && holders.every((each) => typeof each === "object");
      if (mayBeOmitted) {
        if (holding.length === 0) return null;
      } else if (holding.length === 0 || (!isOnSome && holding.length < holders.length)) {
        return fieldPath;
      }
      reached = holding.map((each) => (each as Record<string, unknown>)[name]);
    }
    if (step.endsWith("[]")) {
      if (!reached.every(Array.isArray)) return walked.join(".") || "a list";
      reached = reached.flat();
      if (reached.length === 0 && (mayBeEmpty.lists?.includes(`${walked.join(".")}[]`) ?? false)) return null;
      if (index < steps.length - 1 && reached.some((each) => each === null)) return [...walked, steps[index + 1]!.replace("[]", "")].join(".");
    }
  }
  if (neverNull && reached.some((each) => each === null)) return walked.join(".") || "a list";
  return null;
}

/** Asks `sample` every question. Throws at the first answer that fails or lacks a field, naming the function. */
export async function checkAnswers(sample: Sample): Promise<void> {
  for (const { name, ask, fields, mayBeEmpty } of QUESTIONS) {
    let answer: unknown;
    try {
      answer = await ask(sample);
    } catch (error) {
      const { code, message } = error as { code?: unknown; message?: unknown };
      // The code tells the caller whether the machine failed, not code-graph.
      throw Object.assign(new Error(`its ${name} fails: ${String(message ?? error)}`, { cause: error }), { code });
    }
    const lacking = fieldsLacking(answer, fields, mayBeEmpty);
    if (lacking.length > 0) throw new Error(`its ${name} answers lack ${lacking.join(", ")}, which tmb reads`);
  }
}
