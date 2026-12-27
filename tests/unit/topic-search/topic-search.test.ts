// The topic matcher over tmb's own concepts and areas: the rule it ranks by, one part at a time, and the
// share of 611 kept queries that find the entry they want, which may not fall below its floor.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { areaTopic, conceptTopic, distinctWordings, fuseRankings, rankByTopic, SEARCHED_WORDS_MAX, searchedWordsNote, topicWords } from "../../../src/topic-search.ts";
import { processorMs } from "../../lib/processor-time.ts";
import kept from "./fixtures/topic-queries.json";

setDefaultTimeout(30_000);

type Entry = { name: string; about?: string; code?: string };
const found = (query: string, entries: Entry[]): string[] =>
  rankByTopic(query, entries, ({ name, about = "", code = "" }) => ({ name, about: [about], code: [code] })).map(({ name }) => name);

describe("the words of a topic", () => {
  test("any word of the query may match, and an entry that holds none is left out", () => {
    expect(found("purple merge", [{ name: "Merge" }, { name: "Review" }])).toEqual(["Merge"]);
    expect(found("purple", [{ name: "Merge" }])).toEqual([]);
    expect(found("merge", [])).toEqual([]);
  });

  test.each([
    ["merging", "merged"],
    ["merge", "merges"],
    ["file", "files"],
    ["setting", "settings"],
    ["query", "queries"],
    ["stop", "stopped"],
    ["process", "processes"],
    ["status", "statuses"],
    ["run", "running"],
    ["use", "used"],
    ["use", "using"],
    ["used", "using"],
    ["age", "aging"],
  ])('"%s" and "%s" find each other as one word, not as another form of it', (a, b) => {
    expect(found(a, [{ name: a }, { name: b }])).toEqual([a, b]);
    expect(found(b, [{ name: b }, { name: a }])).toEqual([b, a]);
  });

  test("a name in camel case is its words, in an entry and in a query", () => {
    expect(found("gh", [{ name: "Reader", code: "askThroughGh" }])).toEqual(["Reader"]);
    expect(found("askThroughGh", [{ name: "Reader" }, { name: "Through" }])).toEqual(["Through"]);
  });

  test("a mixed-case name is found however it is typed, in an entry and in a query", () => {
    const entries = [{ name: "Reader", code: "askThroughGh" }, { name: "Mirror", about: "an issue on GitHub" }, { name: "Review" }];
    for (const query of ["github", "GitHub", "GITHUB", "git", "hub"]) expect(found(query, entries)).toEqual(["Mirror"]);
    for (const query of ["askthroughgh", "askThroughGh", "through"]) expect(found(query, entries)).toEqual(["Reader"]);
    expect(found("GitHub", [{ name: "github" }])).toEqual(["github"]);
    expect(found("howTo merge", [{ name: "Howto" }])).toEqual(["Howto"]);
  });

  test("a mixed-case word counts once at one place, as a plain one does, and lengthens no field", () => {
    expect(found("github", [{ name: "a", about: "github two" }, { name: "b", about: "GitHub" }, { name: "c", about: "github two" }])).toEqual(["a", "b", "c"]);
    expect(found("github", [{ name: "a", about: "GitHub" }, { name: "b", about: "github github" }])).toEqual(["b", "a"]);
    expect(found("GitHub", [{ name: "a", about: "GitHub two three four" }, { name: "b", about: "GitHub GitHub" }])).toEqual(["b", "a"]);
  });

  test("a mixed-case word of the query weighs no more than a plain one", () => {
    expect(found("merge failedCheck", [{ name: "Merge" }, { name: "Failed check" }])).toEqual(["Merge", "Failed check"]);
  });

  test("a possessive ending is dropped, in an entry and in a query", () => {
    const entries = [{ name: "Agent" }, { name: "Worker's s" }, { name: "Host’s" }];
    for (const query of ["agent", "agent's", "agent’s", "AGENT'S", "“agent's”"]) expect(found(query, entries)).toEqual(["Agent"]);
    for (const query of ["host", "host's"]) expect(found(query, entries)).toEqual(["Host’s"]);
    expect(found("s", [{ name: "Agent's" }, { name: "`gh`'s" }])).toEqual([]);
    expect(topicWords("the agent's agent")).toEqual(["agent"]);
  });

  test("the marks around a word are dropped and those inside it kept", () => {
    expect(topicWords("“(merge)”?! 'sync'. a.b (\"...\") )lease")).toEqual(["merge", "sync", "a.b", ")lease"]);
  });

  test.each([".", "'", "”"])("a word with a long run of %s inside it is split in time in line with its length", (mark) => {
    const word = `merge${mark.repeat(100_000)}sync`;
    let words: string[] = [];
    const took = processorMs(() => {
      words = topicWords(word);
    });
    expect(words).toEqual([word]);
    expect(took).toBeLessThan(500);
    expect(found(word, [{ name: "Merge" }, { name: "Review" }, { name: "Sync" }])).toEqual(["Merge", "Sync"]);
  });

  test("a one-letter word is not searched unless the query holds nothing else", () => {
    const entries = [{ name: "Plan b" }, { name: "Merge" }];
    expect(found("b merge", entries)).toEqual(["Merge"]);
    expect(found("b-merge", entries)).toEqual(["Merge"]);
    expect(found("b", entries)).toEqual(["Plan b"]);
  });

  test("letters of any script are words", () => {
    expect(found("révision", [{ name: "Vision" }, { name: "Révision" }])).toEqual(["Révision"]);
  });

  test("question words are left out, also inside a hyphenated word, unless the query holds nothing else", () => {
    const entries = [{ name: "What to do" }, { name: "Merge" }];
    expect(found("what to merge", entries)).toEqual(["Merge"]);
    expect(found("how-to-merge", entries)).toEqual(["Merge"]);
    expect(found("what", entries)).toEqual(["What to do"]);
  });
});

describe("a word typed in part", () => {
  test("finds the words that start with it as typed, two letters or more", () => {
    const entries = [{ name: "Merging" }, { name: "Remote sync" }, { name: "Emerge" }];
    for (const query of ["me", "mer", "mergi", "MERGI"]) expect(found(query, entries)).toEqual(["Merging"]);
    expect(found("m", entries)).toEqual([]);
    expect(found("ync", entries)).toEqual([]);
  });

  test("is not widened when an entry holds it in full", () => {
    expect(found("sync", [{ name: "Syncer" }, { name: "Remote", about: "sync" }])).toEqual(["Remote"]);
  });

  test("finds a mixed-case word by its start", () => {
    expect(found("askThr", [{ name: "Reader", code: "askThroughGh" }, { name: "Review" }])).toEqual(["Reader"]);
  });

  test("counts a word once when it is also another form of it", () => {
    expect(found("chang", [{ name: "a", about: "changeability" }, { name: "b", about: "changer" }])).toEqual(["a", "b"]);
  });
});

describe("the most words searched", () => {
  const letters = [..."bcdfghjklm"];
  const many = letters.flatMap((a) => letters.map((b) => `Q${a}${b}`));
  const entries = many.map((name) => ({ name }));
  const NOTE = `Searched the first ${SEARCHED_WORDS_MAX} words`;

  test.each([
    ["spaces", " "],
    ["commas", ","],
    ["hyphens", "-"],
    ["case changes", ""],
    ["question words", "-the-"],
  ])("is the same for words joined by %s, and the note says when some were left out", (_, joint) => {
    const first = many.slice(0, SEARCHED_WORDS_MAX);
    expect(found(many.join(joint), entries).sort()).toEqual(first);
    expect(topicWords(many.join(joint)).join(" ")).not.toContain(many[SEARCHED_WORDS_MAX]!.toLowerCase());
    expect(searchedWordsNote(many.join(joint))).toBe(NOTE);
    expect(found(first.join(joint), entries).sort()).toEqual(first);
    expect(searchedWordsNote(first.join(joint))).toBeNull();
  });

  test("counts the words of several written words together, and cuts the one that passes it", () => {
    const query = `${many.slice(0, 11).join(" ")} syncProject`;
    expect(topicWords(query).at(-1)).toBe("sync");
    expect(found(query, [{ name: "Project" }, { name: "Sync" }])).toEqual(["Sync"]);
    expect(searchedWordsNote(query)).toBe(NOTE);
  });

  test("counts one-letter and question words when the query holds nothing else", () => {
    const single = [..."bcdefghjklmnop"];
    expect(found(single.join(","), single.map((name) => ({ name })))).toEqual(single.slice(0, SEARCHED_WORDS_MAX));
    expect(searchedWordsNote(single.join(","))).toBe(NOTE);
  });

  test("a joined word repeated counts once, and a written word of no letters counts as one", () => {
    expect(searchedWordsNote(Array(50).fill("sync").join(","))).toBeNull();
    expect(topicWords(Array.from({ length: 50 }, (_, i) => "+".repeat(i + 1)).join(" "))).toHaveLength(SEARCHED_WORDS_MAX);
  });
});

describe("the order of the matches", () => {
  test("a rarer word counts for more", () => {
    expect(found("branch lease", [{ name: "Branch a" }, { name: "Branch b" }, { name: "Branch c" }, { name: "Lease d" }])[0]).toBe("Lease d");
  });

  test("a word in the name counts for more than one in the text", () => {
    expect(found("lease", [{ name: "Alpha", about: "lease" }, { name: "Lease x", about: "beta" }])).toEqual(["Lease x", "Alpha"]);
  });

  test("a word counts for less in a longer text", () => {
    expect(found("lease", [{ name: "Long", about: "lease one two three four five six" }, { name: "Short", about: "lease one" }])).toEqual(["Short", "Long"]);
  });

  test("another form of a word counts only when no entry holds the word", () => {
    expect(found("failure", [{ name: "Failed check" }, { name: "Review" }])).toEqual(["Failed check"]);
    expect(found("failure", [{ name: "Failed check" }, { name: "Review", about: "failures" }])).toEqual(["Review"]);
  });

  test("an entry named as the query comes first, whatever the case, and equal matches keep the order given", () => {
    const others = [{ name: "Sync sync", about: "remote sync", code: "remote" }, { name: "Remote x" }, { name: "Remote y" }];
    expect(found(" remote SYNC ", [...others, { name: "Remote sync", about: "one two three four five six seven" }])).toEqual(["Remote sync", "Sync sync", "Remote x", "Remote y"]);
  });
});

/** Per set, two points under the shares in percent measured when the matcher took this rule. */
const FLOORS: Record<string, { first: number; firstThree: number }> = {
  "concepts, first set": { first: 81.3, firstThree: 91.9 },
  "concepts, second set": { first: 71.7, firstThree: 89.2 },
  "concepts, dashboard": { first: 85.7, firstThree: 98 },
  "concepts, everyday words": { first: 82.8, firstThree: 92.9 },
  "concepts, task wording": { first: 91.9, firstThree: 98 },
  "areas, dashboard": { first: 93, firstThree: 98 },
  "areas, everyday words": { first: 72.1, firstThree: 90.6 },
  "areas, task wording": { first: 88.7, firstThree: 98 },
};

type KeptQuery = (typeof kept.queries)[number];

function placeOf({ set, query, want }: KeptQuery): number {
  const ranked: { name: string }[] = set.startsWith("areas") ? rankByTopic(query, kept.areas, areaTopic) : rankByTopic(query, kept.concepts, conceptTopic);
  return ranked.findIndex(({ name }) => name === want);
}

describe("an area's search words", () => {
  const area = { name: "syncer", purpose: "Reads the remote.", include: [{ pattern: "src/syncer" }] };

  test("find it, as what is written about it does", () => {
    const other = { ...area, name: "cli" };
    expect(rankByTopic("refresh", [other, { ...area, searchTerms: "refresh, tickets" }], areaTopic).map(({ name }) => name)).toEqual(["syncer"]);
    expect(rankByTopic("refresh", [other, area], areaTopic)).toEqual([]);
  });
});

describe("the kept concepts", () => {
  const namesFor = (query: string) => rankByTopic(query, kept.concepts, conceptTopic).map(({ name }) => name);

  test("are found by a mixed-case name typed in lower case", () => {
    const holders = kept.concepts.filter((concept) => /github/i.test(JSON.stringify(concept))).map(({ name }) => name);
    expect(holders).toHaveLength(4);
    expect(namesFor("github").sort()).toEqual(holders.sort());
    expect(namesFor("GitHub")).toEqual(expect.arrayContaining(holders));
    expect(namesFor("askthroughgh")).toEqual(["Remote sync"]);
    expect(namesFor("askThroughGh")[0]).toBe("Remote sync");
  });

  test.each(["sy", "dash", "perm", "permis"])('are found by "%s", the start of a word they hold', (typed) => {
    const holders = kept.concepts.filter((concept) => new RegExp(`(?<![\\p{L}\\p{N}])${typed}`, "iu").test(JSON.stringify(concept))).map(({ name }) => name);
    const names = namesFor(typed);
    expect(names.length).toBeGreaterThan(0);
    expect(names).toEqual(expect.arrayContaining(holders));
  });

  test("match a possessive as they match the word", () => {
    expect(namesFor("agent's")).toEqual(namesFor("agent"));
    expect(namesFor("agent’s")).toEqual(namesFor("agent"));
  });
});

describe("several rankings as one", () => {
  const fused = (...lists: string[][]) => fuseRankings(lists.map((list) => list.map((id) => ({ id }))), ({ id }) => id).map(({ id }) => id);

  test("an entry two lists hold in the middle leads those only one holds higher", () => {
    expect(fused(["a", "b", "both"], ["c", "d", "both"])).toEqual(["both", "a", "c", "b", "d"]);
  });

  test("equal scores keep the order first met, rank by rank and list by list", () => {
    expect(fused(["a", "b"], ["c", "d"])).toEqual(["a", "c", "b", "d"]);
    expect(fused(["a", "b"], ["b", "a"])).toEqual(["a", "b"]);
  });

  test("scores equal as fractions are equal: 1/10 + 1/15 is 1/6", () => {
    const filler = (name: string, count: number) => Array.from({ length: count }, (_, i) => `${name}${i}`);
    const order = fused(["first"], [...filler("x", 4), "twice"], [...filler("y", 9), "twice"]);
    expect(order.indexOf("first")).toBeLessThan(order.indexOf("twice"));
  });

  test("one list is left as it is, and no list or empty ones give nothing", () => {
    expect(fused(["b", "a", "c"])).toEqual(["b", "a", "c"]);
    expect(fused()).toEqual([]);
    expect(fused([], ["a"], [])).toEqual(["a"]);
    expect(fused([], [])).toEqual([]);
  });

  test("a wording repeated in another case or spacing counts once, as first written", () => {
    expect(distinctWordings(["Retry a payment", " retry a Payment ", "card declined"])).toEqual(["Retry a payment", "card declined"]);
  });
});

describe("the kept queries' match rate", () => {
  test("every query is in a set with a floor and wants an entry that exists", () => {
    const names = new Set([...kept.concepts, ...kept.areas].map(({ name }) => name));
    expect(kept.queries).toHaveLength(611);
    expect([...new Set(kept.queries.map(({ set }) => set))].sort()).toEqual(Object.keys(FLOORS).sort());
    expect(kept.queries.filter(({ want }) => !names.has(want))).toEqual([]);
  });

  test.each(Object.entries(FLOORS))("%s: the wanted entry is first, and in the first three, as often as its floor", (set, floor) => {
    const places = kept.queries.filter((query) => query.set === set).map(placeOf);
    const share = (isHit: (place: number) => boolean) => (100 * places.filter(isHit).length) / places.length;
    const first = share((place) => place === 0);
    const firstThree = share((place) => place >= 0 && place < 3);
    console.log(`${set}: first ${first.toFixed(1)}%, first three ${firstThree.toFixed(1)}%, of ${places.length} queries`);
    expect(first).toBeGreaterThanOrEqual(floor.first);
    expect(firstThree).toBeGreaterThanOrEqual(floor.firstThree);
  });
});
