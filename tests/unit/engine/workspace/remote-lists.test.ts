// From what was read of a remote to `labels`, `types` and `fields` as the settings hold them.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type RemoteLists, settingsFromRemoteLists, validateSetting } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const read = (names: readonly string[], rest: Partial<RemoteLists> = {}): RemoteLists => ({
  labels: names.map((name) => ({ name, description: null })),
  types: null,
  fields: null,
  openMilestone: false,
  ...rest,
});

describe("the kind of repo", () => {
  const STOCK = ["bug", "documentation", "duplicate", "enhancement", "good first issue", "help wanted", "invalid", "question", "wontfix", "dependencies", "javascript", "github_actions"];

  test("is stock with GitHub's and Dependabot's labels and the three stock types, or with none", () => {
    const types = ["Task", "Bug", "Feature"].map((name) => ({ name, description: null }));
    expect(settingsFromRemoteLists(read(STOCK, { types })).kind).toBe("stock");
    expect(settingsFromRemoteLists(read([])).kind).toBe("stock");
    expect(settingsFromRemoteLists(read([])).labels).toEqual({ groups: {} });
  });

  test("is own with a label or a type beyond them", () => {
    expect(settingsFromRemoteLists(read([...STOCK, "needs design"])).kind).toBe("own");
    expect(settingsFromRemoteLists(read(STOCK, { types: [{ name: "Epic", description: "Big." }] })).kind).toBe("own");
  });
});

describe("tmb's own kind", () => {
  test("is told by tmb's labels, and its lists are valid settings", () => {
    const settings = settingsFromRemoteLists(read(["status/triage", "decision/reviewed"]));
    expect(settings.kind).toBe("tmb");
    validateSetting("labels", settings.labels);
  });
});

describe("the lists", () => {
  test("put a <group>/<value> label under its group and every other in other, a missing description being the name", () => {
    const { labels } = settingsFromRemoteLists({
      ...read([]),
      labels: [
        { name: "area/web", description: "The web." },
        { name: "constructor/x", description: "  " },
        { name: "Area/API", description: null },
        { name: "a/b/c", description: null },
        { name: "needs design", description: "" },
        { name: "__proto__", description: null },
      ],
    });
    expect(labels.groups.area).toEqual({ labels: { "area/web": "The web." } });
    expect(Object.keys(labels.groups)).toEqual(["area", "constructor"]);
    expect(Object.entries(labels.other!)).toEqual([["Area/API", "Area/API"], ["a/b/c", "a/b/c"], ["needs design", "needs design"], ["__proto__", "__proto__"]]);
    expect(labels.mapping).toBeUndefined();
  });

  test("map each label that means needs triage to status/triage, which is then in the list", () => {
    const names = ["needs triage", "Needs-Triage", "triage", "Untriaged", "status: needs triage", "status/needs-triage", "triaged"];
    const { labels } = settingsFromRemoteLists(read(names));
    expect(Object.keys(labels.mapping!)).toEqual(names.slice(0, -1));
    expect(Object.values(labels.mapping!).every((target) => target === "status/triage")).toBe(true);
    expect(Object.keys(labels.groups.status!.labels)).toEqual(["status/triage"]);
    expect(Object.keys(labels.other!)).toEqual(["triaged"]);
    expect(validateSetting("labels", labels)).toEqual(labels);
  });

  test("keep a remote's own status/triage, and add none without a triage label", () => {
    const held = settingsFromRemoteLists({ ...read([]), labels: [{ name: "status/triage", description: "Ours." }] }).labels;
    expect(held).toEqual({ groups: { status: { at_most: 1, labels: { "status/triage": "Ours." } } } });
    expect(settingsFromRemoteLists(read(["bug"])).labels.groups).toEqual({});
  });

  test("give a group tmb's default list has too the default's limit, and no other", () => {
    const { labels } = settingsFromRemoteLists(read(["status/done", "decision/yes", "theme/x", "kind/a", "constructor/x"]));
    expect(Object.entries(labels.groups).map(([name, group]) => [name, group.at_most])).toEqual([["status", 1], ["decision", 1], ["theme", undefined], ["kind", undefined], ["constructor", undefined]]);
  });

  test("turn types and fields into their settings, and leave what was not read null", () => {
    const answer = settingsFromRemoteLists(
      read([], {
        types: [{ name: "Epic", description: null }, { name: "Bug", description: "Broken." }],
        fields: [{ name: "Size", options: ["S", "L"] }, { name: "Due", options: [] }],
      }),
    );
    expect(answer.types).toEqual({ Epic: "Epic", Bug: "Broken." });
    expect(answer.fields).toEqual({ Size: ["S", "L"], Due: [] });
    expect(settingsFromRemoteLists(read([]))).toMatchObject({ types: null, fields: null });
  });
});
