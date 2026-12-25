// How the dashboard finds a concept or an area by a topic, such as "sync", for a person who knows no
// function's name: one matcher for the Code Graph page's search on the server and the page's own views.

/** Words that ask a question without naming its topic; a query of nothing else keeps them. */
const QUESTION_WORDS: ReadonlySet<string> = new Set(
  "a an and are can do does for how i in is it of on that the this to what when where which who why work working works".split(" "),
);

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

function namedWords(query: string): string[] {
  const words = [...new Set(query.toLowerCase().split(/\s+/).map((word) => word.replace(PUNCTUATION_AROUND, "")))].filter((word) => word !== "");
  const named = words.filter((word) => !QUESTION_WORDS.has(word));
  return named.length > 0 ? named : words;
}

/** The words of a query that name its topic, in lower case, each once: the first `SEARCHED_WORDS_MAX` of them. */
export const topicWords = (query: string): string[] => namedWords(query).slice(0, SEARCHED_WORDS_MAX);

/** Says that a query has more words than are searched; null when all of them are. */
export const searchedWordsNote = (query: string): string | null => (namedWords(query).length > SEARCHED_WORDS_MAX ? `Searched the first ${SEARCHED_WORDS_MAX} words` : null);

/** The fewest letters two forms of a word share at their start, such as "merged" and "merging", and the most either adds after them. */
const STEM_LETTERS = 4;
const ENDING_LETTERS = 3;

function areForms(a: string, b: string): boolean {
  let shared = 0;
  while (shared < a.length && a[shared] === b[shared]) shared += 1;
  return shared >= STEM_LETTERS && Math.max(a.length, b.length) - shared <= ENDING_LETTERS;
}

/** What a word counts for by where it is found: in the name, in what is written, in the code; another form of it counts for less. */
const FIELD_WEIGHTS = [3, 2, 1];
const FORM_WEIGHT = 0.5;

type SearchedText = { text: string; words: string[] };
const searched = (texts: string[]): SearchedText[] => texts.map((text) => text.toLowerCase()).map((text) => ({ text, words: text.split(/[^a-z0-9]+/) }));

type Match = { weight: number; places: number };

function matchOf(word: string, fields: readonly SearchedText[][]): Match {
  const holding = (holds: (text: SearchedText) => boolean) => fields.map((texts) => texts.filter(holds).length);
  const whole = holding(({ text }) => text.includes(word));
  const isWhole = whole.some((count) => count > 0);
  const places = isWhole ? whole : holding(({ words }) => words.some((other) => areForms(word, other)));
  const nearest = places.findIndex((count) => count > 0);
  return { weight: (FIELD_WEIGHTS[nearest] ?? 0) * (isWhole ? 1 : FORM_WEIGHT), places: places.reduce((sum, count) => sum + count, 0) };
}

/**
 * The entries that hold at least one word of `query`, or another form of it, the best match first: a word
 * counts for more the nearer to the name it is found and the fewer entries hold it, and of two equal
 * matches the one that holds the words in more places leads. A query of no word keeps every entry as given.
 */
export function rankByTopic<T>(query: string, entries: readonly T[], topicOf: (entry: T) => Topic): T[] {
  const words = topicWords(query);
  if (words.length === 0) return [...entries];
  const topics = entries.map(topicOf).map(({ name, about, code }) => [[name], about, code].map(searched));
  const totals = entries.map((entry) => ({ entry, score: 0, places: 0 }));
  for (const word of words) {
    const matches = topics.map((fields) => matchOf(word, fields));
    const rarity = Math.log(1 + entries.length / matches.filter(({ weight }) => weight > 0).length);
    matches.forEach(({ weight, places }, i) => {
      if (weight === 0) return;
      totals[i]!.score += weight * rarity;
      totals[i]!.places += places;
    });
  }
  return totals
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.places - a.places)
    .map(({ entry }) => entry);
}
