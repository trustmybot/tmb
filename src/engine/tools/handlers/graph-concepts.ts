// The concept tools: record a flow or a rule anchored to the code, remove one, and list or read them.
import { CONCEPT_KINDS, type Concept, type ConceptKind, type ConceptName, conceptPage, type ConceptPageOptions, type ConceptPaging, getConcept, parseAnchor, removeConcept, symbolAreaFilter, UnknownAreaError, upsertConcept } from "../../graph/index.ts";
import { asOneSentence, holdsAskedAs, splitAskedAs } from "../../../topic-search.ts";
import type { Actor, Store } from "../../record/index.ts";
import { type GraphView, resolveRepo } from "../../workspace/index.ts";
import { type OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type GraphAnswer, graphActor, REPO, withView } from "./graph-view.ts";
import { SEARCH_TERMS_WORDS_MAX, QUESTION_WORDS_MAX, QUESTIONS_MAX, requireWordsWithin, withSearchWords } from "./search-words.ts";

// --- code_graph_concept_set -----------------------------------------------------------------

export const graphConceptUpsertSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "Its name; an existing one is replaced.", pattern: NOT_BLANK },
    kind: { type: "string", description: "flow: how something moves through the code; rule: what must always hold.", enum: CONCEPT_KINDS },
    body: { type: "string", description: "The flow or rule in a few sentences.", pattern: NOT_BLANK },
    search_terms: {
      type: "string",
      description: `The everyday words, separated by commas, that someone who does not know the code would search it by, at most ${SEARCH_TERMS_WORDS_MAX} words; found, never shown in its body. Goes with questions; with both left out, an existing concept keeps its own.`,
      pattern: NOT_BLANK,
    },
    questions: {
      type: "array",
      description: `One or two whole questions such a person would ask, each at most ${QUESTION_WORDS_MAX} words. Goes with search_terms.`,
      items: { type: "string", pattern: NOT_BLANK },
      minItems: 1,
      maxItems: QUESTIONS_MAX,
    },
    anchors: {
      type: "array",
      description: "Files (path) and symbols (path#QualifiedName) carrying it out, in order.",
      items: { type: "string", pattern: NOT_BLANK },
      minItems: 1,
    },
    design_page: {
      type: "string",
      description: "The doc it carries out: path from the repo's top, optional #heading as GitHub links it, e.g. docs/design/a.md#steps. Must be on the base branch. Left out, an existing concept keeps its own; empty clears it.",
    },
    repo: REPO,
  },
  required: ["name", "kind", "body", "anchors"],
  additionalProperties: false,
};

type ConceptInput = { name: string; kind: ConceptKind; body: string; search_terms?: string; questions?: string[]; anchors: string[]; design_page?: string; repo?: string };

/** A concept as the concept tools answer it: its body as a person reads it, and apart from it the words and questions it is searched by, "" when it has none. */
export type ConceptAnswer = Concept & { searchTerms: string };

function conceptAnswer(concept: Concept): ConceptAnswer {
  const { shown, searchTerms } = splitAskedAs(concept.body);
  return { ...concept, body: shown, searchTerms };
}

/** The search words and questions given, as one sentence; undefined when neither is. */
function searchWordsOf({ search_terms: searchTerms, questions }: ConceptInput): string | undefined {
  if (searchTerms === undefined && questions === undefined) return undefined;
  if (searchTerms === undefined || questions === undefined) throw new HandlerError("invalid_input", "search_terms and questions go together: give both, or neither to keep those the concept has");
  requireWordsWithin("search_terms", searchTerms, SEARCH_TERMS_WORDS_MAX);
  questions.forEach((question, i) => requireWordsWithin(`questions[${i}]`, question, QUESTION_WORDS_MAX));
  if ([searchTerms, ...questions].some(holdsAskedAs)) throw new HandlerError("invalid_input", 'search_terms and questions hold the words alone, without "Also asked as:"');
  return asOneSentence([searchTerms, ...questions]);
}

/** The concept as written; replaced is the one it took the place of, designPageDropped why the page that one had could not be kept. */
type ConceptWritten = { concept: ConceptAnswer; replaced?: ConceptAnswer; designPageDropped?: string };

export async function graphConceptUpsert(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<ConceptWritten>> {
  const given = validateInput<ConceptInput>("code_graph_concept_set", graphConceptUpsertSchema, input);
  const { kind, body, anchors, design_page, repo } = given;
  const name = given.name.trim();
  if (holdsAskedAs(body)) throw new HandlerError("invalid_input", 'the body holds "Also asked as:"; give those words in search_terms and questions, which keep them out of the body');
  const words = searchWordsOf(given);
  const repoDir = resolveRepo(store, context.projectDir, repo).dir;
  return withView<ConceptWritten>(store, actor, context, { repo }, (view) => {
    const before = getConcept(view.db, name);
    const text = withSearchWords(body, words ?? splitAskedAs(before?.body ?? "").searchTerms);
    const { commit } = view.freshness;
    const write = (designPage?: string) => upsertConcept(view.db, graphActor(actor), { name, kind, body: text, anchors: anchors.map(parseAnchor), designPage }, { repoDir, commit });
    const page = design_page ?? before?.designPage ?? "";
    const first = write(page.trim() === "" ? undefined : page);
    const keptPageGone = design_page === undefined ? first.pageGone : null;
    const result = keptPageGone === null ? first : write();
    if (result.concept === null) {
      const reasons = [
        ...(result.missing.length > 0 ? [`a concept is anchored only to code in the graph, and these are not in the base branch: ${result.missing.join(", ")}`] : []),
        ...(result.pageGone !== null ? [`its design page must be a doc on the base branch, and there is ${result.pageGone} at ${commit.slice(0, 12)}`] : []),
      ];
      throw new HandlerError("refused", reasons.join("; "));
    }
    const written: ConceptWritten = { concept: conceptAnswer(result.concept) };
    // getConcept also finds a concept by its id, and one named by the id given is another concept.
    if (before?.id === result.concept.id) written.replaced = conceptAnswer(before);
    if (keptPageGone === null) return written;
    return { ...written, designPageDropped: `the concept no longer names its design page ${page}: there is ${keptPageGone} at ${commit.slice(0, 12)}` };
  }, true);
}

// --- code_graph_concept_remove -----------------------------------------------------------------

export const graphConceptRemoveSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "The concept's name or id.", pattern: NOT_BLANK },
    repo: REPO,
  },
  required: ["name"],
  additionalProperties: false,
};

export async function graphConceptRemove(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<{ removed: string }>> {
  const { name, repo } = validateInput<{ name: string; repo?: string }>("code_graph_concept_remove", graphConceptRemoveSchema, input);
  return withView(store, actor, context, { repo }, (view) => {
    const result = removeConcept(view.db, name.trim());
    if ("reason" in result) throw new HandlerError(result.reason.startsWith("no concept") ? "not_found" : "refused", result.reason);
    return result;
  }, true);
}

// --- code_graph_concept_list -----------------------------------------------------------------------

export const graphConceptsSchema: InputSchema = {
  type: "object",
  properties: {
    name: { type: "string", description: "One concept by its name or id." },
    query: { type: "string", description: "Only concepts with each word in name or body." },
    path: { type: "string", description: "Only concepts anchored in this file, or under this folder.", pattern: NOT_BLANK },
    area: { type: "string", description: "Only concepts anchored in this area and those nested in it.", pattern: NOT_BLANK },
    names_only: { type: "boolean", description: "Each concept as name, kind, status and anchorCount." },
    gaps: { type: "string", description: "In the path or area, or the whole repo: files no concept anchors.", enum: ["files"] },
    skip_areas: { type: "array", description: "With gaps: leave out files these areas, or those nested in them, hold by pattern, not by a placed symbol.", items: { type: "string", pattern: NOT_BLANK } },
    limit: { type: "integer", description: "Rows per page.", minimum: 1, maximum: 200 },
    offset: { type: "integer", description: "Rows to skip, to read the next page.", minimum: 0, maximum: 1_000_000 },
    repo: REPO,
  },
  required: [],
  additionalProperties: false,
};

type ConceptsInput = { name?: string; query?: string; path?: string; area?: string; names_only?: boolean; gaps?: "files"; skip_areas?: string[]; limit?: number; offset?: number; repo?: string };

/** One concept by name; else a page of them, whole or by name alone, or of the files none is anchored in. */
export type ConceptList = { concepts: ConceptAnswer[] } | (ConceptPaging & ({ concepts: ConceptAnswer[] } | { concepts: ConceptName[] } | { files: string[] }));

export async function graphConcepts(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<ConceptList>> {
  const { name, repo, ...filters } = validateInput<ConceptsInput>("code_graph_concept_list", graphConceptsSchema, input);
  const given = Object.entries(filters).flatMap(([field, value]) => (value === undefined ? [] : [field]));
  if (name !== undefined && given.length > 0) {
    throw new HandlerError("invalid_input", `code_graph_concept_list reads one concept by name and takes no ${given.join(", ")} with it; leave out name to list concepts`);
  }
  if (filters.skip_areas !== undefined && filters.gaps === undefined) {
    throw new HandlerError("invalid_input", 'skip_areas goes with gaps: give gaps "files" to list the files no concept anchors outside those areas, or leave out skip_areas');
  }
  return withView<ConceptList>(store, actor, context, { repo }, (view) => {
    if (name === undefined) return listPage(view, filters);
    const concept = getConcept(view.db, name.trim());
    if (concept === null) throw new HandlerError("not_found", `no concept ${JSON.stringify(name)} in the code graph`);
    return { concepts: [conceptAnswer(concept)] };
  });
}

function listPage(view: GraphView, { names_only, gaps, skip_areas: skip = [], ...filters }: Omit<ConceptsInput, "name" | "repo">): ConceptList {
  try {
    if (gaps !== undefined) {
      const options = { ...filters, gaps, namesOnly: names_only };
      return skip.length === 0 ? conceptPage(view.db, view.layer, options) : gapsOutside(view, skip, options);
    }
    if (names_only === true) return conceptPage(view.db, view.layer, { ...filters, namesOnly: true });
    const page = conceptPage(view.db, view.layer, filters);
    return { ...page, concepts: page.concepts.map(conceptAnswer) };
  } catch (error) {
    if (error instanceof UnknownAreaError) throw new HandlerError("not_found", error.message);
    if (isBadArgument(error)) throw new HandlerError("invalid_input", error.message);
    throw error;
  }
}

type GapsOptions = ConceptPageOptions & { gaps: "files" };

/** A page of the files no concept anchors, those the `skip` areas hold by their patterns left out. code-graph pages before a filter could run, so every page is read and what is left is paged here. */
function gapsOutside({ db, layer }: GraphView, skip: string[], options: GapsOptions): ConceptPaging & { files: string[] } {
  const keepsSymbol = symbolAreaFilter(db, layer, { skip });
  // areaFilter would also drop a file for one symbol an area places by name. A symbol nobody placed is only
  // in the areas whose patterns hold its file, and no symbol has the empty name.
  const isKept = (file: string) => keepsSymbol === null || keepsSymbol({ path: file, qualifiedName: "" });
  const kept: string[] = [];
  let limit = options.limit;
  for (let next: number | undefined = 0; next !== undefined; ) {
    const page: ConceptPaging & { files: string[] } = conceptPage(db, layer, { ...options, limit: undefined, offset: next });
    kept.push(...page.files.filter(isKept));
    limit ??= page.limit;
    next = page.nextOffset;
  }
  const { offset = 0 } = options;
  const files = kept.slice(offset, offset + limit!);
  const end = offset + files.length;
  const more = Math.max(0, kept.length - end);
  return { total: kept.length, offset, limit: limit!, more, ...(more > 0 ? { nextOffset: end } : {}), files };
}

/** Whether code-graph refused what it was asked, such as a path it does not hold, rather than failed to read. */
function isBadArgument(error: unknown): error is Error {
  return error instanceof Error && "code" in error && error.code === "InvalidArg";
}
