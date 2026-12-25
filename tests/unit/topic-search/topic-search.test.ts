// The topic matcher over tmb's own concepts and areas: the rule it ranks by, one part at a time, and the
// share of 305 kept queries that find the entry they want, which may not fall below its floor.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { areaTopic, conceptTopic, rankByTopic } from "../../../src/topic-search.ts";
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
  ])('"%s" and "%s" find each other as one word, not as another form of it', (a, b) => {
    expect(found(a, [{ name: a }, { name: b }])).toEqual([a, b]);
    expect(found(b, [{ name: b }, { name: a }])).toEqual([b, a]);
  });

  test("a name in camel case is its words, in an entry and in a query", () => {
    expect(found("gh", [{ name: "Reader", code: "askThroughGh" }])).toEqual(["Reader"]);
    expect(found("askThroughGh", [{ name: "Reader" }, { name: "Through" }])).toEqual(["Through"]);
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
  "concepts, first set": { first: 77.8, firstThree: 90.1 },
  "concepts, second set": { first: 66.4, firstThree: 85.7 },
  "concepts, dashboard": { first: 82.2, firstThree: 98 },
  "areas, dashboard": { first: 78, firstThree: 83 },
};

function placeOf({ set, query, want }: (typeof kept.queries)[number]): number {
  const ranked: { name: string }[] = set.startsWith("areas") ? rankByTopic(query, kept.areas, areaTopic) : rankByTopic(query, kept.concepts, conceptTopic);
  return ranked.findIndex(({ name }) => name === want);
}

describe("the kept queries' match rate", () => {
  test("every query is in a set with a floor and wants an entry that exists", () => {
    const names = new Set([...kept.concepts, ...kept.areas].map(({ name }) => name));
    expect(kept.queries).toHaveLength(305);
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
