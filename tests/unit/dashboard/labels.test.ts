// The Labels page's draft: the whole list a save sends, which labels open issues carry it would take
// out of the list, and which label a refusal names.
import { expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { helpKey, PAGE_NAME } = await import(path.join(WEB, "shared", "index.ts"));
const { carriedChanges, changeText, duplicateOf, isChanged, listOf, refusedEntry, restored, startDraft, withEntry, withNewEntry, withoutEntry } = await import(path.join(WEB, "views", "labels", "draft.ts"));

const LIST = {
  groups: {
    theme: { labels: { "theme/a": "First.", "theme/b": "Second." } },
    status: { at_most: 1, labels: { "status/triage": "Not triaged." } },
    area: { labels: {} },
  },
  mapping: { "Old A": "theme/a" },
};
const AREAS = [{ name: "area/web", description: "The web pages.", repos: [] }];

test("the page is named Labels", () => {
  expect(PAGE_NAME[helpKey("labels", undefined)]).toBe("Labels");
});

test("a draft with no edit is unchanged and sends the list as it was read", () => {
  expect(isChanged(startDraft(LIST))).toBe(false);
  expect(listOf(startDraft(LIST))).toEqual(LIST);
});

test("an added, renamed, described and removed label are all in the one list sent, limits kept and a mapping following its label", () => {
  let draft = withNewEntry(startDraft(LIST), "n", "status");
  draft = withEntry(draft, "n", { value: " blocked ", description: " Waits. " });
  draft = withEntry(draft, "theme/a", { value: "first", description: "Changed." });
  draft = withoutEntry(draft, "theme/b");
  expect(isChanged(draft)).toBe(true);
  expect(listOf(draft)).toEqual({
    groups: {
      theme: { labels: { "theme/first": "Changed." } },
      status: { at_most: 1, labels: { "status/triage": "Not triaged.", "status/blocked": "Waits." } },
      area: { labels: {} },
    },
    mapping: { "Old A": "theme/first" },
  });
});

test("the labels with no group are sent as they were read, with a mapping onto one", () => {
  const list = { ...LIST, other: { "needs design": "Waits for a design." }, mapping: { "Old A": "theme/a", design: "needs design" } };
  expect(listOf(startDraft(list))).toEqual(list);
  expect(listOf(withEntry(startDraft(list), "theme/a", { value: "first" }))).toMatchObject({ other: list.other, mapping: { "Old A": "theme/first", design: "needs design" } });
});

test("undoing every edit leaves the draft unchanged", () => {
  let draft = withoutEntry(withNewEntry(startDraft(LIST), "n", "theme"), "n");
  draft = withoutEntry(withEntry(draft, "theme/a", { value: "z", description: "" }), "theme/a");
  draft = restored(draft, draft.entries[0]);
  expect(isChanged(draft)).toBe(false);
});

test("a list with no area group gets one only when an area label is added", () => {
  const bare = { groups: { theme: LIST.groups.theme } };
  expect(listOf(startDraft(bare))).toEqual(bare);
  const added = withEntry(withNewEntry(startDraft(bare), "n", "area"), "n", { value: "api", description: "The API." });
  expect(listOf(added).groups.area).toEqual({ labels: { "area/api": "The API." } });
});

test("a renamed or removed label is told with its open issues, and one none carry is not", () => {
  const data = { graph_areas: AREAS, open_issues: { "theme/a": 1, "theme/b": 3 } };
  const draft = withoutEntry(withoutEntry(withEntry(startDraft(LIST), "theme/a", { value: "first" }), "theme/b"), "status/triage");
  expect(carriedChanges(draft, data).map(changeText)).toEqual([
    "1 open issue carries theme/a, which this change renames to theme/first.",
    "3 open issues carry theme/b, which this change takes out of the list.",
  ]);
  expect(carriedChanges(withEntry(startDraft(LIST), "theme/a", { description: "New." }), data)).toEqual([]);
});

test("an own area label takes the code graph's areas out of the list, so the issues that carry them are told", () => {
  const data = { graph_areas: AREAS, open_issues: { "area/web": 2 } };
  const adding = (value: string) => withEntry(withNewEntry(startDraft(LIST), "n", "area"), "n", { value, description: "Mine." });
  expect(carriedChanges(adding("api"), data)).toEqual([{ name: "area/web", to: null, issues: 2 }]);
  expect(carriedChanges(adding("web"), data)).toEqual([]);
});

test("two labels of one name are found, as a list would silently keep only one", () => {
  const draft = withEntry(startDraft(LIST), "theme/b", { value: "a" });
  expect(duplicateOf(draft).id).toBe("theme/b");
  expect(duplicateOf(withEntry(startDraft(LIST), "theme/a", { value: "b" })).id).toBe("theme/a");
  expect(duplicateOf(startDraft(LIST))).toBeNull();
  expect(duplicateOf(withoutEntry(draft, "theme/a"))).toBeNull();
});

test("a refusal names its entry: a bad name, a missing description and a mapped label removed", () => {
  // The engine's sentences, as the save route answers them; the route's own are in tests/integration/dashboard.
  const start = startDraft(LIST);
  const naming = "a label is written <group>/<value>, in lower case with no spaces, its group being the group it sits in, such as theme/example";
  const cases: [unknown, string, string][] = [
    [withEntry(start, "theme/b", { value: "Two Words" }), "theme/b", `the label "theme/Two Words" in the group theme breaks the naming rule: ${naming}`],
    [withEntry(start, "theme/b", { value: "" }), "theme/b", `the label "theme/" in the group theme breaks the naming rule: ${naming}`],
    [withEntry(start, "theme/b", { description: " " }), "theme/b", 'the label theme/b has no description: every label has a description of what it means, got ""'],
    [withoutEntry(start, "theme/a"), "theme/a", 'the mapping of "Old A" names "theme/a", which is not a label in the list: every mapping target is a label in the list'],
  ];
  for (const [draft, id, message] of cases) expect(refusedEntry(draft, message)?.id).toBe(id);
  expect(refusedEntry(start, "the label list changed since this page read it")).toBeNull();
});
