// The Labels page's draft: the whole list a save sends, which labels open issues carry it would take
// out of the list, and which label a refusal names.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { helpKey, PAGE_NAME } = await import(path.join(WEB, "shared", "index.ts"));
const { carriedChanges, changeText, draftGroups, duplicateOf, isChanged, listOf, newLabelProblem, refusedEntry, restored, startDraft, withEntry, withNewEntry, withNewLabel, withoutEntry } = await import(path.join(WEB, "views", "labels", "draft.ts"));
const { ownListsText, readOnlyReason } = await import(path.join(WEB, "views", "labels", "listSource.ts"));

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

test("a new label without a slash is a label with no group, in a list that had none and in one that has some", () => {
  const added = withNewLabel(startDraft(LIST), "n", "needs design", "Waits for a design.");
  expect(isChanged(added)).toBe(true);
  expect(listOf(added)).toEqual({ ...LIST, other: { "needs design": "Waits for a design." } });
  const list = { ...LIST, other: { blocked: "Waits." } };
  expect(listOf(withNewLabel(startDraft(list), "n", "needs design", "Waits for a design.")).other).toEqual({ blocked: "Waits.", "needs design": "Waits for a design." });
});

test("a new label with a slash joins the group before it, which the list gains when it is new", () => {
  const known = withNewLabel(startDraft(LIST), "n", "status/blocked", "Waits.");
  expect(listOf(known).groups.status).toEqual({ at_most: 1, labels: { "status/triage": "Not triaged.", "status/blocked": "Waits." } });
  expect(draftGroups(known)).toEqual(["theme", "status", "area"]);
  const fresh = withNewLabel(startDraft(LIST), "n", "size/small", "A day or less.");
  expect(draftGroups(fresh)).toEqual(["theme", "status", "area", "size"]);
  expect(listOf(fresh)).toEqual({ ...LIST, groups: { ...LIST.groups, size: { labels: { "size/small": "A day or less." } } } });
  expect(listOf(withoutEntry(fresh, "n"))).toEqual(LIST);
  expect(draftGroups(withoutEntry(fresh, "n"))).toEqual(["theme", "status", "area"]);
});

test("a label with no group is renamed, described, removed and restored as a grouped one is, a mapping following it", () => {
  const list = { ...LIST, other: { "needs design": "Waits for a design.", blocked: "Waits." }, mapping: { design: "needs design" } };
  const start = startDraft(list);
  const edited = withoutEntry(withEntry(start, "needs design", { value: "design needed", description: "No design yet." }), "blocked");
  expect(listOf(edited)).toEqual({ ...list, other: { "design needed": "No design yet." }, mapping: { design: "design needed" } });
  expect(carriedChanges(edited, { graph_areas: [], open_issues: { "needs design": 1, blocked: 2 } }).map(changeText)).toEqual([
    "1 open issue carries needs design, which this change renames to design needed.",
    "2 open issues carry blocked, which this change takes out of the list.",
  ]);
  expect(listOf(withoutEntry(withoutEntry(start, "needs design"), "blocked")).other).toEqual({});
  expect(isChanged(restored(restored(edited, edited.entries.find((entry: { id: string }) => entry.id === "needs design")), edited.entries.find((entry: { id: string }) => entry.id === "blocked")))).toBe(false);
  expect(duplicateOf(withEntry(start, "blocked", { value: "needs design" }))?.id).toBe("blocked");
  expect(duplicateOf(withNewLabel(start, "n", "theme/a", "Again."))?.id).toBe("n");
  expect(refusedEntry(withEntry(start, "blocked", { description: "" }), 'the label "blocked" has no description: every label has a description of what it means, got ""')?.id).toBe("blocked");
  expect(refusedEntry(withEntry(start, "blocked", { value: " " }), 'a label with no group must be a non-empty text, got ""')?.id).toBe("blocked");
});

test("the New label control says in words what a name or a description lacks", () => {
  expect(newLabelProblem("needs design", "Waits.")).toBeNull();
  expect(newLabelProblem("size/small", "A day.")).toBeNull();
  expect(newLabelProblem(" ", "x")).toBe("Give the label a name.");
  expect(newLabelProblem("size/", "x")).toContain("both sides of the slash");
  expect(newLabelProblem("/small", "x")).toContain("both sides of the slash");
  expect(newLabelProblem("size/small", " ")).toContain("Give the label a description");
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

describe("the issue types, held as a list with no group in front of its names", () => {
  const TYPES = { groups: { "": { labels: { Bug: "It is broken.", "New feature": "It is not there yet." } } } };
  const typesOf = (draft: unknown) => listOf(draft).groups[""].labels;

  test("a name keeps its capitals and spaces, and an added, renamed and removed one are in the list sent", () => {
    const start = startDraft(TYPES);
    expect(listOf(start)).toEqual(TYPES);
    const added = withEntry(withNewEntry(start, "n", ""), "n", { value: " Chore ", description: "Upkeep." });
    expect(typesOf(withoutEntry(withEntry(added, "Bug", { value: "Defect" }), "New feature"))).toEqual({ Defect: "It is broken.", Chore: "Upkeep." });
    expect(isChanged(restored(withEntry(start, "Bug", { value: "Defect" }), start.entries[0]))).toBe(false);
  });

  test("the last one can go, and is told with its open issues", () => {
    const draft = withoutEntry(withoutEntry(startDraft(TYPES), "Bug"), "New feature");
    expect(typesOf(draft)).toEqual({});
    expect(carriedChanges(draft, { graph_areas: [], open_issues: { Bug: 2 } }).map(changeText)).toEqual(["2 open issues carry Bug, which this change takes out of the list."]);
  });

  test("the engine's refusals name their entry: no name, and no meaning", () => {
    const start = startDraft(TYPES);
    const cases: [unknown, string][] = [
      [withEntry(start, "New feature", { value: " " }), 'a name in types must be a non-empty text, got ""'],
      [withEntry(start, "New feature", { description: "" }), 'the meaning of the type New feature must be a non-empty text, got ""'],
    ];
    for (const [draft, message] of cases) expect(refusedEntry(draft, message)?.id).toBe("New feature");
  });
});

test("the page says whose list it does not edit, and which repos have their own", () => {
  expect(readOnlyReason({ own_repos: ["api"] })).toBeNull();
  expect(readOnlyReason({ remote: "read" })).toBe("This list follows the remote, so it is read only here.");
  expect(readOnlyReason({ remote: "read", of_repo: "api" })).toBe("api's list follows the remote, so it is read only here.");
  expect(readOnlyReason({ of_repo: "api" })).toStartWith("This is api's own list, written in config.toml");
  expect(ownListsText({ own_repos: [] })).toBe("");
  expect(ownListsText({ own_repos: ["api"] })).toBe("api has its own list: choose a repo to see one.");
});
