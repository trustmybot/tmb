// How a concept or an area is found by a topic, such as "sync", without knowing a function's name: one
// matcher for the dashboard's Code Graph page, in its search on the server and in its own views, and for
// tmb's search, in `tmb search` and code_search.

/** Words that ask a question without naming its topic; a query of nothing else keeps them. */
const QUESTION_WORDS: ReadonlySet<string> = new Set(
  "a an and are can do does for how i in is it of on that the this to what when where which who why work working works".split(" "),
);

const ONE_LETTER = /^\p{L}$/u;

/** The 's of "agent's"; what stands before it may be a closing mark, as in `gh`'s. */
const POSSESSIVE = /(?<=\S)['’]s(?![\p{L}\p{N}])/giu;

const OPENING_MARKS: ReadonlySet<string> = new Set(`"'“”‘’(`);
const CLOSING_MARKS: ReadonlySet<string> = new Set(`"'“”‘’)?!.,:;`);

/** `word` without the marks around it. A scan from each end, as a pattern for the closing marks retries at every mark of a run inside the word. */
function withoutMarksAround(word: string): string {
  let start = 0;
  while (start < word.length && OPENING_MARKS.has(word[start]!)) start += 1;
  let end = word.length;
  while (end > start && CLOSING_MARKS.has(word[end - 1]!)) end -= 1;
  return word.slice(start, end);
}

/** What a topic is searched in, the nearest to its meaning first: its name, what is written about it, and the code it names. */
type Topic = { name: string; about: string[]; code: string[] };

type ConceptText = {
  name: string;
  body: string;
  designPage: { path: string; heading: string | null } | null;
  steps: readonly { path: string; qualifiedName: string }[];
  areas: readonly string[];
};

type AreaText = { name: string; purpose: string; searchTerms?: string; include: readonly { pattern: string }[] };

export const conceptTopic = ({ name, body, designPage, steps, areas }: ConceptText): Topic => ({
  name,
  about: designPage === null ? [body] : [body, `${designPage.path}#${designPage.heading ?? ""}`],
  code: [...steps.map((step) => `${step.path} ${step.qualifiedName}`), ...areas],
});

export const areaTopic = ({ name, purpose, searchTerms = "", include }: AreaText): Topic => ({ name, about: [purpose, searchTerms], code: include.map(({ pattern }) => pattern) });

const STORED_SEARCH_TERMS = /^also asked as:/i;
const SENTENCE_END = /[.!?]["'”’)\]`]*\s+|\n\s*\n\s*/g;

/**
 * A concept's or an area's text as a person reads it, and the everyday words its last sentence lists after
 * "Also asked as:" for the search alone. A text whose last sentence starts any other way is shown whole.
 */
export function splitSearchTerms(body: string): { shown: string; searchTerms: string } {
  const text = body.trimEnd();
  const lastEnd = [...text.matchAll(SENTENCE_END)].at(-1);
  const start = lastEnd === undefined ? 0 : lastEnd.index + lastEnd[0].length;
  const last = text.slice(start);
  if (!STORED_SEARCH_TERMS.test(last)) return { shown: body, searchTerms: "" };
  return { shown: text.slice(0, start).trimEnd(), searchTerms: last.replace(STORED_SEARCH_TERMS, "").trim() };
}

const STORED_SEARCH_TERMS_ANYWHERE = /also asked as:/i;

/** Whether `text` holds the words "Also asked as:", at its end or not. */
export const holdsSearchTerms = (text: string): boolean => STORED_SEARCH_TERMS_ANYWHERE.test(text);

/** One text of what is shown and the everyday words, which `splitSearchTerms` reads apart again; null when the words are more than one sentence, so it could not. */
export function joinSearchTerms(shown: string, searchTerms: string): string | null {
  const words = searchTerms.replace(/\s+/g, " ").trim();
  if (words === "") return shown;
  const joined = `${shown.trimEnd()}\n\nAlso asked as: ${words}`;
  return splitSearchTerms(joined).searchTerms === words ? joined : null;
}

const ENDS_A_PART = /[.!?,]["'”’)\]`]*$/;
const SENTENCE_MARK = /[.!?](["'”’)\]`]*)\s+/g;

/** The search words and the questions as the one sentence `joinSearchTerms` takes: a mark that ends a sentence before the last becomes a comma. */
export const asOneSentence = (parts: readonly string[]): string =>
  parts
    .map((part) => part.trim())
    .reduce((all, part) => `${all}${ENDS_A_PART.test(all) ? "" : ","} ${part}`)
    .replace(SENTENCE_MARK, "$1, ");

/** How many words `text` has as a person counts them: a hyphenated word is one, and a mark alone is none. */
export const wordCount = (text: string): number => text.split(/[\s,]+/).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;

/** The most words of a query that are searched, so that a long pasted text costs no more than a sentence. */
export const SEARCHED_WORDS_MAX = 12;

/** Whether an entry of this name is the one the query names, whatever the case. */
export const isNamedAs = (query: string, name: string): boolean => name.toLowerCase() === query.trim().toLowerCase();

/** The K of reciprocal rank fusion: 5 was best or near best on two sets of queries over tmb's own graph, and 0, 20 and 60 were within 3 points. */
const FUSION_K = 5;

/** Sums that are equal as fractions, such as 1/10 + 1/15 and 1/6, differ by less than this as floating-point numbers. */
const EQUAL_SCORE_GAP = 1e-12;

/**
 * Several rankings of the same kind of entry as one, by reciprocal rank fusion: an entry scores the sum of
 * 1 / (K + rank) over the lists that hold it, the highest first. Equal scores keep the order in which they
 * are first met, going rank by rank and in each rank list by list.
 */
export function fuseRankings<T>(lists: readonly (readonly T[])[], keyOf: (entry: T) => string): T[] {
  const fused = new Map<string, { entry: T; score: number }>();
  const longest = Math.max(0, ...lists.map(({ length }) => length));
  for (let i = 0; i < longest; i += 1) {
    for (const list of lists) {
      if (i >= list.length) continue;
      const entry = list[i]!;
      const key = keyOf(entry);
      const score = (fused.get(key)?.score ?? 0) + 1 / (FUSION_K + i + 1);
      fused.set(key, { entry: fused.get(key)?.entry ?? entry, score });
    }
  }
  return [...fused.values()].sort((a, b) => (Math.abs(b.score - a.score) < EQUAL_SCORE_GAP ? 0 : b.score - a.score)).map(({ entry }) => entry);
}

/** The wordings of one question, each once: case and the space around it aside, the first as written. */
export function distinctWordings(wordings: readonly string[]): string[] {
  const distinct = new Map<string, string>();
  for (const wording of wordings) {
    const key = wording.trim().toLowerCase();
    if (!distinct.has(key)) distinct.set(key, wording);
  }
  return [...distinct.values()];
}

const orAll = (some: string[], all: readonly string[]): string[] => (some.length > 0 ? some : [...all]);

/** `words` without question words, then without one-letter words, each kind kept when nothing else is left. */
const namingWords = (words: readonly string[]): string[] => {
  const named = orAll(words.filter((word) => !QUESTION_WORDS.has(word.toLowerCase())), words);
  return orAll(named.filter((word) => !ONE_LETTER.test(word)), named);
};

function namedWords(query: string): string[] {
  const words = new Map<string, string>();
  for (const written of query.replace(POSSESSIVE, "").split(/\s+/)) {
    const word = withoutMarksAround(written);
    if (word !== "" && !words.has(word.toLowerCase())) words.set(word.toLowerCase(), word);
  }
  return namingWords([...words.values()]);
}

const NO_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/u;
const RUN_END = /(?<=[\p{L}\p{N}])(?=[^\p{L}\p{N}])/u;
const CASE_CHANGE = /(?<=\p{Ll})(?=\p{Lu})/u;

/** One written word in lower case: askThroughGh is the parts ask, through and gh, and the whole askthroughgh. */
type Word = { parts: string[]; whole: string };

const runsOf = (text: string): string[] => text.split(NO_LETTER_OR_DIGIT).filter((run) => run !== "");

const wordsOf = (text: string): Word[] =>
  runsOf(text.replace(POSSESSIVE, "")).map((run) => ({ parts: run.split(CASE_CHANGE).map((part) => part.toLowerCase()), whole: run.toLowerCase() }));

/** The words that name the topic among the parts and wholes of `words`. */
const namingAmong = (words: readonly Word[]): Set<string> => new Set(namingWords(words.flatMap(({ parts, whole }) => [...parts, whole])));

/** The parts of a word that are searched: those that name the topic, its whole when only that does, none when it does not. */
const searchedParts = ({ parts, whole }: Word, naming: ReadonlySet<string>): string[] =>
  naming.has(whole) ? orAll(parts.filter((part) => naming.has(part)), [whole]) : [];

/** `run` up to its first `count` parts that name the topic. */
function cutRun(run: string, naming: ReadonlySet<string>, count: number): string {
  const parts = run.split(CASE_CHANGE);
  const named = parts.flatMap((part, i) => (runsOf(part).some((word) => naming.has(word.toLowerCase())) ? [i] : []));
  return parts.slice(0, named[count]).join("");
}

/**
 * The query's words as written, up to `SEARCHED_WORDS_MAX` words once they are split at punctuation and case
 * changes: the written word that passes it is cut there. One that adds no new word still counts as one.
 */
function searchedWords(query: string): { words: string[]; hasMore: boolean } {
  const named = namedWords(query);
  const naming = namingAmong(named.flatMap(wordsOf));
  const seen = new Set<string>();
  const words: string[] = [];
  let left = SEARCHED_WORDS_MAX;
  for (const written of named) {
    if (left === 0) return { words, hasMore: true };
    const before = left;
    let kept = "";
    for (const run of written.split(RUN_END)) {
      const added = wordsOf(run).filter(({ whole }) => !seen.has(whole));
      const count = added.flatMap((word) => searchedParts(word, naming)).length;
      if (count > left) return { words: [...words, left === 0 ? kept : kept + cutRun(run, naming, left)], hasMore: true };
      for (const { whole } of added) seen.add(whole);
      left -= count;
      kept += run;
    }
    if (left === before) left -= 1;
    words.push(kept);
  }
  return { words, hasMore: false };
}

/** The words of a query that name its topic, as written but in lower case, each once, up to `SEARCHED_WORDS_MAX` words. */
export const topicWords = (query: string): string[] => searchedWords(query).words.map((word) => word.toLowerCase());

/** Says that a query has more words than are searched; null when all of them are. */
export const searchedWordsNote = (query: string): string | null => (searchedWords(query).hasMore ? `Searched the first ${SEARCHED_WORDS_MAX} words` : null);

/** How many words `text` has as written: the whole of a mixed-case word adds none, and a dropped 's still counts. */
const lengthOf = (text: string): number => runsOf(text).flatMap((run) => run.split(CASE_CHANGE)).length;

/** The fewest letters a stem keeps, so that "used" or "ring" is not cut to a stub. */
const STEM_MIN = 3;

const without = (word: string, ending: string): string =>
  word.endsWith(ending) && word.length - ending.length >= STEM_MIN ? word.slice(0, -ending.length) : word;

const singular = (word: string): string => {
  if (word.endsWith("ies") && word.length > STEM_MIN + 1) return `${word.slice(0, -3)}y`;
  return /(ss|us)$/.test(word) ? word : without(word, "s");
};

/** "stopp", left of "stopped", is "stop"; the double letter of "filling" and "passing" is the word's own. */
const undoubled = (word: string): string => (word.length > STEM_MIN && /([^ls])\1$/.test(word) ? word.slice(0, -1) : word);

/** What "used", "using" and "aging" leave without their ending: a verb that has lost its final e. */
const LOST_E = /^[aeiou][^aeiou]$/;

function withoutVerbEnding(word: string): string {
  const ending = ["ing", "ed"].find((one) => word.endsWith(one));
  if (ending === undefined) return word;
  const verb = word.slice(0, -ending.length);
  if (LOST_E.test(verb)) return `${verb}e`;
  return verb.length >= STEM_MIN ? undoubled(verb) : word;
}

/** `word` without its plural s, es or ies, its ed or ing, and a final e, so that the forms of one word compare equal. */
const stemOf = (word: string): string => without(withoutVerbEnding(singular(word)), "e");

/** A word as typed, in lower case, and its stem. */
type Term = { typed: string; stem: string };
type StemmedWord = { parts: Term[]; whole: Term };

const termOf = (typed: string): Term => ({ typed, stem: stemOf(typed) });
const stemmed = ({ parts, whole }: Word): StemmedWord => ({ parts: parts.map(termOf), whole: termOf(whole) });

/** The fewest letters two forms of a word share at their start, such as "merged" and "merging", and the most either adds after them. */
const STEM_LETTERS = 4;
const ENDING_LETTERS = 3;

function areForms(a: string, b: string): boolean {
  let shared = 0;
  while (shared < a.length && a[shared] === b[shared]) shared += 1;
  return shared >= STEM_LETTERS && Math.max(a.length, b.length) - shared <= ENDING_LETTERS;
}

/** The fewest letters of a word typed in part, such as "sy" for "sync". */
const TYPED_MIN = 2;

const startsWithTyped = (typed: string, word: string): boolean => typed.length >= TYPED_MIN && word.startsWith(typed);

/** What a word counts for in the name, in what is written about an entry and in its code; another form of it counts for less. */
const FIELD_WEIGHTS = { name: 3, about: 1, code: 1 };
const FORM_WEIGHT = 0.5;

/** BM25's k1, how soon more places of a word stop adding, and b, how much a long field's words count for less. */
const SATURATION = 1.2;
const LENGTH_NORMALISATION = 0.5;

type Field = { weight: number; words: StemmedWord[]; lengthRatio: number };

/** Each entry's stemmed words per field, with the field's length against the average of that field over all entries. */
function fieldsOf(topics: readonly Topic[]): Field[][] {
  const columns = (["name", "about", "code"] as const).map((field) => {
    const texts = topics.map((topic) => [topic[field]].flat());
    const lengths = texts.map((own) => own.reduce((sum, text) => sum + lengthOf(text), 0));
    const average = lengths.reduce((sum, length) => sum + length, 0) / topics.length;
    return texts.map((own, i) => ({ weight: FIELD_WEIGHTS[field], words: own.flatMap(wordsOf).map(stemmed), lengthRatio: average === 0 ? 0 : lengths[i]! / average }));
  });
  return topics.map((_, i) => columns.map((column) => column[i]!));
}

/** BM25F's weighted count of the words whose whole or any part `matches`, one per word, each field's normalised by its length. */
const frequencyIn = (fields: readonly Field[], matches: (term: Term) => boolean): number =>
  fields.reduce(
    (sum, { weight, words, lengthRatio }) =>
      sum + (weight * words.filter(({ parts, whole }) => matches(whole) || parts.some(matches)).length) / (1 - LENGTH_NORMALISATION + LENGTH_NORMALISATION * lengthRatio),
    0,
  );

function frequenciesOf({ typed, stem }: Term, entries: readonly Field[][]): number[] {
  const whole = entries.map((fields) => frequencyIn(fields, (other) => other.stem === stem));
  if (whole.some((frequency) => frequency > 0)) return whole;
  return entries.map((fields) => FORM_WEIGHT * frequencyIn(fields, (other) => areForms(stem, other.stem) || startsWithTyped(typed, other.typed)));
}

/** What each entry scores by BM25F for one word. */
function scoresOf(term: Term, entries: readonly Field[][]): number[] {
  const frequencies = frequenciesOf(term, entries);
  const holders = frequencies.filter((frequency) => frequency > 0).length;
  const rarity = Math.log(1 + (entries.length - holders + 0.5) / (holders + 0.5));
  return frequencies.map((frequency) => (rarity * frequency * (SATURATION + 1)) / (frequency + SATURATION));
}

/** The query's words that name its topic, stemmed, each once; a mixed-case word keeps only the parts that name it. */
function searchedStems(words: readonly string[]): StemmedWord[] {
  const all = words.flatMap(wordsOf);
  const naming = namingAmong(all);
  const kept = all.map((word) => ({ parts: searchedParts(word, naming), whole: word.whole })).filter(({ parts }) => parts.length > 0);
  return [...new Map(kept.map(stemmed).map((word) => [word.whole.stem, word])).values()];
}

/**
 * The entries that hold at least one word of `query`, the best match first by BM25F: a word counts for
 * more in the name and the fewer entries hold it, and its endings are ignored. Another form of a word,
 * or a word that starts with it as typed, counts for less, and only when no entry holds the word. A
 * mixed-case word of the query counts as one word: as its whole or as the average of its parts, whichever
 * scores more. An entry named as the query leads, and equal matches keep the order given. A query of no
 * word keeps every entry as given.
 */
export function rankByTopic<T>(query: string, entries: readonly T[], topicOf: (entry: T) => Topic): T[] {
  const { words } = searchedWords(query);
  if (words.length === 0) return [...entries];
  const topics = entries.map(topicOf);
  const fields = fieldsOf(topics);
  const ranked = entries.map((entry, i) => ({ entry, isNamed: isNamedAs(query, topics[i]!.name), score: 0 }));
  for (const { parts, whole } of searchedStems(words)) {
    const byWhole = scoresOf(whole, fields);
    const byPart = parts.map((part) => scoresOf(part, fields));
    ranked.forEach((entry, i) => {
      entry.score += Math.max(byWhole[i]!, byPart.reduce((sum, scores) => sum + scores[i]!, 0) / parts.length);
    });
  }
  return ranked
    .filter(({ isNamed, score }) => isNamed || score > 0)
    .sort((a, b) => Number(b.isNamed) - Number(a.isNamed) || b.score - a.score)
    .map(({ entry }) => entry);
}
