// The search by topic over one repo's code graph: the concepts and the areas about it, each
// kind ranked by itself, and code-graph's own find for the code. searchCode answers every caller, such as code_search and `tmb search`.
import type { Database } from "bun:sqlite";
import { areaTopic, conceptTopic, isNamedAs, rankByTopic, splitSearchTerms, topicWords } from "../../../topic-search.ts";
import { type Area, areaFilter, areasOf, type Concept, type ConceptKind, conceptPage, find, type Hit, listAreas, listConcepts, symbolAreaFilter, TESTS_AREA } from "../../graph/index.ts";
import { isObject, similarNames } from "../../platform/index.ts";
import type { Actor, Store } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, NOT_BLANK, validateInput } from "../input.ts";
import { type OperationContext } from "./common.ts";
import { AREA, FEATURE, type GraphAnswer, REPO, TASK_ID, withView } from "./graph-view.ts";

/** What a search can look for. */
export const SEARCHED_KINDS = ["concept", "area", "code"] as const;
export type SearchedKind = (typeof SEARCHED_KINDS)[number];

const TOPICS_DEFAULT = 3;
/** The concepts, and the areas, an agent is answered when it gives no limit; the first `WHOLE_MAX` of each whole. */
const AGENT_TOPICS_DEFAULT = 10;
const WHOLE_MAX = 3;
const OUTSIDE_MAX = 3;
const CODE_DEFAULT = 10;
/** The most hits find returns, whatever it is asked for. */
const LIMIT_MAX = 50;

export type CodeSearchQuestion = {
  words: string;
  /** Only this area and those nested in it. */
  area?: string;
  /** All of them when left out. */
  types?: readonly SearchedKind[];
  /** The most concepts, the most areas and the most code hits. */
  limit?: number;
  /** The most concepts and the most areas when no limit is given. */
  topicsDefault?: number;
  /** Of the code, only functions, types and other symbols, no file or folder. */
  symbolsOnly?: boolean;
  /** Product code before test code, each in find's order. */
  productFirst?: boolean;
};

export type TopicFound =
  /** `name` is null for a step that is a whole file. */
  | { kind: "concept"; name: string; conceptKind: ConceptKind; text: string; status: Concept["status"]; steps: { path: string; name: string | null }[] }
  | { kind: "area"; name: string; purpose: string };

export type CodeSearchAnswer = {
  /** The concepts, then the areas, each kind with its best match first; the areas lead when only one of them is named as the query. Left out when neither was searched. */
  topics?: TopicFound[];
  /** find's hits, in its order; left out when code was not searched. */
  code?: Hit[];
  /** Says that nothing in the area asked for matches. */
  note?: string;
  /** Concepts and areas outside the area asked for, in the order of `topics`, when none inside it matches. */
  outside?: Pick<TopicFound, "kind" | "name">[];
};

type Ranked = { concepts: Concept[]; areas: Area[] };

/** The concepts and the areas about `words`, each kind ranked by itself, best first; a kind not in `types` is empty. */
function rankTopics(db: Database, words: string, areas: readonly Area[], types: readonly SearchedKind[]): Ranked {
  if (topicWords(words).length === 0) return { concepts: [], areas: [] };
  return {
    concepts: types.includes("concept") ? rankConcepts(db, words) : [],
    areas: types.includes("area") ? rankByTopic(words, areas, (area) => areaTopic({ ...area, include: area.include.map((pattern) => ({ pattern })) })) : [],
  };
}

function rankConcepts(db: Database, words: string): Concept[] {
  const concepts = listConcepts(db);
  const areasByPath = areasOf(db, concepts.flatMap(({ anchors }) => anchors.map(({ path }) => path)));
  return rankByTopic(words, concepts, ({ name, body, designPage, anchors }) => {
    const [path, heading] = designPage?.split("#", 2) ?? [];
    const mainAreas = new Set(anchors.flatMap((anchor) => (anchor.present ? (areasByPath.get(anchor.path)?.slice(0, 1) ?? []) : [])));
    return conceptTopic({ name, body, designPage: path === undefined ? null : { path, heading: heading ?? null }, steps: anchors, areas: [...mainAreas] });
  });
}

/** The first `limit` of each kind as one list: concepts first, unless only an area is named as the query. */
function topicsOf({ concepts, areas }: Ranked, words: string, limit: number): TopicFound[] {
  const isNamed = ({ name }: { name: string }) => isNamedAs(words, name);
  const [foundConcepts, foundAreas] = [concepts.slice(0, limit).map(conceptFound), areas.slice(0, limit).map(areaFound)];
  return areas.some(isNamed) && !concepts.some(isNamed) ? [...foundAreas, ...foundConcepts] : [...foundConcepts, ...foundAreas];
}

const areaFound = ({ name, purpose }: Area): TopicFound => ({ kind: "area", name, purpose });

const conceptFound = ({ name, kind, body, status, anchors }: Concept): TopicFound => ({
  kind: "concept",
  name,
  conceptKind: kind,
  text: splitSearchTerms(body).shown,
  status,
  steps: anchors.map(({ path, qualifiedName }) => ({ path, name: qualifiedName || null })),
});

function unknownArea(area: string, names: readonly string[]): HandlerError {
  const similar = similarNames(area, names);
  const known = similar.length === 0 ? `the areas are ${names.join(", ")}` : `the closest ${similar.length === 1 ? "is" : "are"} ${similar.join(", ")}`;
  return new HandlerError("not_found", `no area ${JSON.stringify(area)} in the code graph; ${known}`);
}

/** The names of the concepts with a step in `area` or one nested in it, as code_graph_concept_list reads them. */
function conceptsIn(db: Database, layer: string, area: string): Set<string> {
  const names = new Set<string>();
  for (let offset: number | undefined = 0; offset !== undefined; ) {
    const page: { concepts: { name: string }[]; nextOffset?: number } = conceptPage(db, layer, { area, namesOnly: true, offset });
    for (const { name } of page.concepts) names.add(name);
    offset = page.nextOffset;
  }
  return names;
}

function findCode(db: Database, layer: string, { words, area, limit = CODE_DEFAULT, symbolsOnly = false, productFirst = false }: CodeSearchQuestion): Hit[] {
  const hitsWithout = (skip: string[], k: number): Hit[] => {
    const areas = { area, skip };
    const path = areaFilter(db, layer, areas);
    const symbol = symbolAreaFilter(db, layer, areas);
    return find(db, layer, words, k, path === null || symbol === null ? null : { path, symbol });
  };
  if (!symbolsOnly && !productFirst) return hitsWithout([], limit);
  const isTest = (hit: Hit) => hit.kind !== "dir" && hit.codeType === "test";
  const all = hitsWithout([], LIMIT_MAX);
  // Test code can fill all of find's hits, so product code is looked for on its own.
  const ordered = productFirst ? [...hitsWithout([TESTS_AREA], LIMIT_MAX).filter((hit) => !isTest(hit)), ...all.filter(isTest)] : all;
  return ordered.filter((hit) => !symbolsOnly || hit.kind === "symbol").slice(0, limit);
}

/** What `question` finds in one layer of a repo's code graph. Only reads. */
export function searchCode(db: Database, layer: string, question: CodeSearchQuestion): CodeSearchAnswer {
  const { words, types = SEARCHED_KINDS, topicsDefault = TOPICS_DEFAULT, limit = topicsDefault } = question;
  const area = question.area?.trim();
  if (words.trim() === "") throw area === undefined ? new HandlerError("invalid_input", "a search needs words") : areaWithoutWords(area);
  const areas = listAreas(db);
  if (area !== undefined && !areas.some(({ name }) => name === area)) throw unknownArea(area, areas.map(({ name }) => name));

  const code = types.includes("code") ? findCode(db, layer, { ...question, area }) : undefined;
  if (!types.includes("concept") && !types.includes("area")) {
    return { code, ...(area !== undefined && code?.length === 0 ? { note: `No code in the area ${area} matches; search again without the area.` } : {}) };
  }
  const ranked = rankTopics(db, words, areas, types);
  const shown = (entries: Ranked): CodeSearchAnswer => ({ topics: topicsOf(entries, words, limit), ...(code === undefined ? {} : { code }) });
  if (area === undefined) return shown(ranked);

  const nested = new Set(areas.filter(({ name, parent }) => name === area || parent === area).map(({ name }) => name));
  const concepts = conceptsIn(db, layer, area);
  const inside: Ranked = { concepts: ranked.concepts.filter(({ name }) => concepts.has(name)), areas: ranked.areas.filter(({ name }) => nested.has(name)) };
  if (inside.concepts.length + inside.areas.length > 0) return shown(inside);
  const nothing = `No ${types.filter((type) => type !== "code").join(" or ")} in the area ${area} matches`;
  return {
    ...shown({ concepts: [], areas: [] }),
    note: code?.length === 0 ? `${nothing}, and no code in it does; search again without the area.` : `${nothing}.`,
    outside: topicsOf(ranked, words, OUTSIDE_MAX).map(({ kind, name }) => ({ kind, name })),
  };
}

// --- code_search ----------------------------------------------------------------------------

export const codeSearchSchema: InputSchema = {
  type: "object",
  properties: {
    query: { type: "string", description: "A topic or a question, in plain words.", pattern: NOT_BLANK },
    area: AREA,
    types: { type: "array", description: "What to look for; all when left out.", items: { type: "string", enum: SEARCHED_KINDS }, minItems: 1 },
    limit: { type: "integer", description: `The most concepts and the most areas, ${AGENT_TOPICS_DEFAULT} of each when left out, and the most code hits, ${CODE_DEFAULT} when left out.`, minimum: 1, maximum: LIMIT_MAX },
    task_id: TASK_ID,
    feature: FEATURE,
    repo: REPO,
  },
  required: ["query"],
  additionalProperties: false,
};

type CodeSearchInput = { query: string; area?: string; types?: SearchedKind[]; limit?: number; task_id?: string; feature?: string; repo?: string };

function areaWithoutWords(area: string): HandlerError {
  return new HandlerError("invalid_input", `a search in an area needs words; to list the concepts of ${area}, call code_graph_concept_list with area ${JSON.stringify(area)}`);
}

/** What code_search finds, every topic whole: for `tmb search`, whose reader is shown each one. */
export async function searchWhole(store: Store, actor: Actor, input: unknown, context: OperationContext, topicsDefault = TOPICS_DEFAULT): Promise<GraphAnswer<CodeSearchAnswer>> {
  if (isObject(input) && typeof input.area === "string" && (input.query === undefined || (typeof input.query === "string" && input.query.trim() === ""))) throw areaWithoutWords(input.area);
  const { query, area, types, limit, task_id, feature, repo } = validateInput<CodeSearchInput>("code_search", codeSearchSchema, input);
  return withView(store, actor, context, { taskId: task_id, feature, repo }, (view, miss) => {
    const answer = searchCode(view.db, view.layer, { words: query, area, types, limit, topicsDefault });
    if ((answer.topics ?? []).length === 0 && (answer.code ?? []).length === 0) miss("code_search", query, area === undefined ? undefined : `in the area ${area}`);
    return answer;
  });
}

/** A topic past the first of its kind: its name, and for a concept the file of its first step. */
export type TopicNamed = { kind: "concept"; name: string; path?: string } | { kind: "area"; name: string };

/** code_search's answer: the first concepts and areas whole in `topics`, the others by name in `also`, in the same order; left out when there are none. */
export type CodeSearchToolAnswer = CodeSearchAnswer & { also?: TopicNamed[] };

const topicNamed = (topic: TopicFound): TopicNamed => (topic.kind === "area" ? { kind: topic.kind, name: topic.name } : { kind: topic.kind, name: topic.name, path: topic.steps[0]?.path });

export async function codeSearch(store: Store, actor: Actor, input: unknown, context: OperationContext): Promise<GraphAnswer<CodeSearchToolAnswer>> {
  const { topics, ...rest } = await searchWhole(store, actor, input, context, AGENT_TOPICS_DEFAULT);
  if (topics === undefined) return rest;
  const whole = SEARCHED_KINDS.flatMap((kind) => topics.filter((topic) => topic.kind === kind).slice(0, WHOLE_MAX));
  const also = topics.filter((topic) => !whole.includes(topic)).map(topicNamed);
  const { freshness, ...found } = rest;
  return { freshness, topics: topics.filter((topic) => whole.includes(topic)), ...(also.length === 0 ? {} : { also }), ...found };
}
