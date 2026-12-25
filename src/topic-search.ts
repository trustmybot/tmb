// How the dashboard finds a concept or an area by a topic, such as "sync", for a person who knows no
// function's name: one matcher for the Code Graph page's search on the server and the page's own views.

/** Words that ask a question without naming its topic; a query of nothing else keeps them. */
const QUESTION_WORDS: ReadonlySet<string> = new Set(
  "a an and are can do does for how i in is it of on that the this to what when where which who why work working works".split(" "),
);

const ONE_LETTER = /^\p{L}$/u;

/** The 's of "agent's"; what stands before it may be a closing mark, as in `gh`'s. */
const POSSESSIVE = /(?<=\S)['’]s(?![\p{L}\p{N}])/giu;

const PUNCTUATION_AROUND = /^["'“”‘’(]+|["'“”‘’)?!.,:;]+$/g;

/** What a topic is searched in, the nearest to its meaning first: its name, what is written about it, and the code it names. */
type Topic = { name: string; about: string[]; code: string[] };

type ConceptText = {
  name: string;
  body: string;
  designPage: { path: string; heading: string | null } | null;
  steps: readonly { path: string; qualifiedName: string }[];
  areas: readonly string[];
};

type AreaText = { name: string; purpose: string; include: readonly { pattern: string }[] };

export const conceptTopic = ({ name, body, designPage, steps, areas }: ConceptText): Topic => ({
  name,
  about: designPage === null ? [body] : [body, `${designPage.path}#${designPage.heading ?? ""}`],
  code: [...steps.map((step) => `${step.path} ${step.qualifiedName}`), ...areas],
});

export const areaTopic = ({ name, purpose, include }: AreaText): Topic => ({ name, about: [purpose], code: include.map(({ pattern }) => pattern) });

const ASKED_AS = /^also asked as:/i;
const SENTENCE_END = /[.!?]["'”’)\]`]*\s+|\n\s*\n\s*/g;

/**
 * A concept's text as a person reads it, and the everyday words its last sentence lists after "Also asked
 * as:" for the search alone. A text whose last sentence starts any other way is shown whole.
 */
export function splitAskedAs(body: string): { shown: string; askedAs: string } {
  const text = body.trimEnd();
  const lastEnd = [...text.matchAll(SENTENCE_END)].at(-1);
  const start = lastEnd === undefined ? 0 : lastEnd.index + lastEnd[0].length;
  const last = text.slice(start);
  if (!ASKED_AS.test(last)) return { shown: body, askedAs: "" };
  return { shown: text.slice(0, start).trimEnd(), askedAs: last.replace(ASKED_AS, "").trim() };
}

/** The most words of a query that are searched, so that a long pasted text costs no more than a sentence. */
export const SEARCHED_WORDS_MAX = 12;

const orAll = (some: string[], all: readonly string[]): string[] => (some.length > 0 ? some : [...all]);

/** `words` without question words, then without one-letter words, each kind kept when nothing else is left. */
const namingWords = (words: readonly string[]): string[] => {
  const named = orAll(words.filter((word) => !QUESTION_WORDS.has(word.toLowerCase())), words);
  return orAll(named.filter((word) => !ONE_LETTER.test(word)), named);
};

function namedWords(query: string): string[] {
  const words = new Map<string, string>();
  for (const written of query.replace(POSSESSIVE, "").split(/\s+/)) {
    const word = written.replace(PUNCTUATION_AROUND, "");
    if (word !== "" && !words.has(word.toLowerCase())) words.set(word.toLowerCase(), word);
  }
  return namingWords([...words.values()]);
}

const searchedWords = (query: string): string[] => namedWords(query).slice(0, SEARCHED_WORDS_MAX);

/** The words of a query that name its topic, in lower case, each once: the first `SEARCHED_WORDS_MAX` of them. */
export const topicWords = (query: string): string[] => searchedWords(query).map((word) => word.toLowerCase());

/** Says that a query has more words than are searched; null when all of them are. */
export const searchedWordsNote = (query: string): string | null => (namedWords(query).length > SEARCHED_WORDS_MAX ? `Searched the first ${SEARCHED_WORDS_MAX} words` : null);

const NO_LETTER_OR_DIGIT = /[^\p{L}\p{N}]+/u;
const CASE_CHANGE = /(?<=\p{Ll})(?=\p{Lu})/u;

/** One written word in lower case: askThroughGh is the parts ask, through and gh, and the whole askthroughgh. */
type Word = { parts: string[]; whole: string };

const runsOf = (text: string): string[] => text.split(NO_LETTER_OR_DIGIT).filter((run) => run !== "");

const wordsOf = (text: string): Word[] =>
  runsOf(text.replace(POSSESSIVE, "")).map((run) => ({ parts: run.split(CASE_CHANGE).map((part) => part.toLowerCase()), whole: run.toLowerCase() }));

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

/** `word` without its plural s, es or ies, its ed or ing, and a final e, so that the forms of one word compare equal. */
function stemOf(word: string): string {
  const one = singular(word);
  const plain = without(one, one.endsWith("ing") ? "ing" : "ed");
  return without(plain === one ? one : undoubled(plain), "e");
}

const stemmed = ({ parts, whole }: Word): Word => ({ parts: parts.map(stemOf), whole: stemOf(whole) });

/** The fewest letters two forms of a word share at their start, such as "merged" and "merging", and the most either adds after them. */
const STEM_LETTERS = 4;
const ENDING_LETTERS = 3;

function areForms(a: string, b: string): boolean {
  let shared = 0;
  while (shared < a.length && a[shared] === b[shared]) shared += 1;
  return shared >= STEM_LETTERS && Math.max(a.length, b.length) - shared <= ENDING_LETTERS;
}

/** What a word counts for in the name, in what is written about an entry and in its code; another form of it counts for less. */
const FIELD_WEIGHTS = { name: 3, about: 1, code: 1 };
const FORM_WEIGHT = 0.5;

/** BM25's k1, how soon more places of a word stop adding, and b, how much a long field's words count for less. */
const SATURATION = 1.2;
const LENGTH_NORMALISATION = 0.5;

type Field = { weight: number; words: Word[]; lengthRatio: number };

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
const frequencyIn = (fields: readonly Field[], matches: (stem: string) => boolean): number =>
  fields.reduce(
    (sum, { weight, words, lengthRatio }) =>
      sum + (weight * words.filter(({ parts, whole }) => matches(whole) || parts.some(matches)).length) / (1 - LENGTH_NORMALISATION + LENGTH_NORMALISATION * lengthRatio),
    0,
  );

function frequenciesOf(stem: string, entries: readonly Field[][]): number[] {
  const whole = entries.map((fields) => frequencyIn(fields, (other) => other === stem));
  if (whole.some((frequency) => frequency > 0)) return whole;
  return entries.map((fields) => FORM_WEIGHT * frequencyIn(fields, (other) => areForms(stem, other)));
}

/** What each entry scores by BM25F for one stem. */
function scoresOf(stem: string, entries: readonly Field[][]): number[] {
  const frequencies = frequenciesOf(stem, entries);
  const holders = frequencies.filter((frequency) => frequency > 0).length;
  const rarity = Math.log(1 + (entries.length - holders + 0.5) / (holders + 0.5));
  return frequencies.map((frequency) => (rarity * frequency * (SATURATION + 1)) / (frequency + SATURATION));
}

/** The query's words that name its topic, stemmed, each once; a mixed-case word keeps only the parts that name it. */
function searchedStems(words: readonly string[]): Word[] {
  const all = words.flatMap(wordsOf);
  const naming = new Set(namingWords(all.flatMap(({ parts, whole }) => [...parts, whole])));
  const kept = all.filter(({ whole }) => naming.has(whole)).map(({ parts, whole }) => ({ parts: orAll(parts.filter((part) => naming.has(part)), [whole]), whole }));
  return [...new Map(kept.map(stemmed).map((word) => [word.whole, word])).values()];
}

/**
 * The entries that hold at least one word of `query`, the best match first by BM25F: a word counts for
 * more in the name and the fewer entries hold it, and its endings are ignored. Another form of a word
 * counts only when no entry holds the word. A mixed-case word of the query counts as one word: as its
 * whole or as the average of its parts, whichever scores more. An entry named as the query leads, and
 * equal matches keep the order given. A query of no word keeps every entry as given.
 */
export function rankByTopic<T>(query: string, entries: readonly T[], topicOf: (entry: T) => Topic): T[] {
  const words = searchedWords(query);
  if (words.length === 0) return [...entries];
  const topics = entries.map(topicOf);
  const fields = fieldsOf(topics);
  const asked = query.trim().toLowerCase();
  const ranked = entries.map((entry, i) => ({ entry, isNamed: topics[i]!.name.toLowerCase() === asked, score: 0 }));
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
