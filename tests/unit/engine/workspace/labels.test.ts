// The project's label list (trustmybot/tmb#417): the `labels` setting and its rules, tmb's default
// while it is unset, and the check an issue's labels pass.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkIssueLabels, DEFAULT_LABEL_LIST, OPERATIONS, type LabelList, readSettings, SettingError, settingLines, type Settings, validateSetting, writeSetting } from "../../../../src/engine/index.ts";
import { labelListInForce } from "../../../../src/engine/workspace/index.ts";
import { type Actor, openStore, type Store } from "../../../../src/engine/record/index.ts";
import { configFilePath, withGraphAreas, withTriageMark } from "../../../../src/engine/workspace/index.ts";
import { copyEmptyRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-labels-"));
  copyEmptyRecord(path.join(dir, "tmb.db"));
  const opened = openStore(path.join(dir, "tmb.db"), { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const OWN: LabelList = {
  groups: {
    area: { labels: { "area/billing": "The billing pages and their API.", "area/login": "Signing in and out." } },
    severity: { at_most: 1, labels: { "severity/minor": "Cosmetic.", "severity/major": "Blocks a user." } },
  },
  mapping: { "Billing Bug": "area/billing" },
};

const refusalOf = (value: unknown): string => {
  try {
    validateSetting("labels", value);
  } catch (error) {
    if (error instanceof SettingError) return error.message;
    throw error;
  }
  throw new Error("expected a refusal");
};

describe("the labels setting", () => {
  test("is the eleventh key, and unset reads as tmb's default, which the record never holds", () => {
    const settings = readSettings(store);
    expect(settings.labels).toBeNull();
    const inForce = labelListInForce(settings);
    expect(inForce.default).toBe(true);
    expect(inForce.problem).toBeNull();
    expect(Object.keys(inForce.list.groups)).toEqual(["status", "decision", "theme", "area"]);
    expect(inForce.list.groups.status).toMatchObject({ at_most: 1, labels: { "status/triage": expect.any(String) } });
    expect(Object.keys(inForce.list.groups.decision!.labels)).toEqual(["decision/needs-human", "decision/reviewed"]);
    expect(inForce.list.groups.decision!.at_most).toBe(1);
    expect(Object.keys(inForce.list.groups.theme!.labels)).toEqual(["theme/design-gap", "theme/docs-drift", "theme/regression", "theme/tech-debt"]);
    expect(inForce.list.groups.theme!.at_most).toBeUndefined();
    expect(inForce.list.groups.area).toEqual({ labels: {} });
    expect(store.listSettingChanges()).toEqual([]);
  });

  test("the shipped default passes its own rules", () => {
    expect(validateSetting("labels", DEFAULT_LABEL_LIST)).toEqual(DEFAULT_LABEL_LIST);
  });

  test("a list written through tmb lands in config.toml, round-trips, and is the list in force", () => {
    expect(writeSetting(store, HUMAN, "labels", OWN)).toBe(true);
    const text = readFileSync(configFilePath(dir), "utf8");
    expect(text).toContain('labels.groups.severity.at_most = 1\n');
    expect(text).toContain('labels.groups.area.labels."area/billing" = "The billing pages and their API."\n');
    expect(text).toContain('labels.mapping."Billing Bug" = "area/billing"\n');
    expect(readSettings(store).labels).toEqual(OWN);
    expect(labelListInForce(readSettings(store))).toEqual({ list: OWN, default: false, problem: null });
    expect(writeSetting(store, HUMAN, "labels", OWN)).toBe(false);
    expect(store.listSettingChanges().map((change) => change.key)).toEqual(["labels"]);
  });

  test("an empty list and an empty group round-trip", () => {
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: {} } }, mapping: {} });
    expect(readSettings(store).labels).toEqual({ groups: { area: { labels: {} } }, mapping: {} });
    writeSetting(store, HUMAN, "labels", { groups: {} });
    expect(readSettings(store).labels).toEqual({ groups: {} });
  });

  test("a name that breaks the naming rule is refused, naming the entry and the rule", () => {
    expect(refusalOf({ groups: { Theme: { labels: {} } } })).toContain('the label group "Theme" breaks the naming rule: a group\'s name is lower case with no spaces');
    expect(refusalOf({ groups: { "my group": { labels: {} } } })).toContain('"my group" breaks the naming rule');
    expect(refusalOf({ groups: { theme: { labels: { "theme/Design Gap": "x" } } } })).toContain('the label "theme/Design Gap" in the group theme breaks the naming rule: a label is written <group>/<value>');
    expect(refusalOf({ groups: { theme: { labels: { "area/login": "x" } } } })).toContain('"area/login" in the group theme breaks the naming rule');
    expect(refusalOf({ groups: { theme: { labels: { regression: "x" } } } })).toContain('"regression" in the group theme breaks the naming rule');
    expect(refusalOf({ groups: { theme: { labels: { "theme/a/b": "x" } } } })).toContain("breaks the naming rule");
  });

  test("a label without a description is refused", () => {
    expect(refusalOf({ groups: { theme: { labels: { "theme/regression": "" } } } })).toContain("the label theme/regression has no description");
    expect(refusalOf({ groups: { theme: { labels: { "theme/regression": "  " } } } })).toContain("has no description");
    expect(refusalOf({ groups: { theme: { labels: { "theme/regression": 3 } } } })).toContain("has no description");
  });

  test("a mapping to a label outside the list is refused; the project's own names are spared the naming rule", () => {
    expect(refusalOf({ groups: { theme: { labels: { "theme/regression": "x" } } }, mapping: { bug: "theme/bug" } })).toContain('the mapping of "bug" names "theme/bug", which is not a label in the list');
    expect((validateSetting("labels", { groups: { theme: { labels: { "theme/regression": "x" } } }, mapping: { "Was Working!": "theme/regression" } }) as LabelList).mapping).toEqual({ "Was Working!": "theme/regression" });
  });

  test("a limit that is not a positive whole number, an unknown field and a wrong shape are refused", () => {
    expect(refusalOf({ groups: { status: { at_most: 0, labels: {} } } })).toContain("the label group status's at_most must be a positive whole number");
    expect(refusalOf({ groups: { status: { at_most: 1.5, labels: {} } } })).toContain("at_most must be a positive whole number");
    expect(refusalOf({ groups: { status: { at_most: "1", labels: {} } } })).toContain("at_most must be a positive whole number");
    expect(refusalOf({ groups: { status: { max: 1, labels: {} } } })).toContain("takes at_most and labels, not max");
    expect(refusalOf({ groups: {}, areas: {} })).toContain("labels takes groups, other and mapping, not areas");
    expect(refusalOf([])).toContain("labels must be a table");
    expect(() => writeSetting(store, HUMAN, "labels", { groups: { Theme: { labels: {} } } })).toThrow(SettingError);
    expect(readSettings(store).labels).toBeNull();
  });

  test("a hand-edited list that fails the rules reads as the default, with the rule named", () => {
    writeFileSync(configFilePath(dir), 'labels.groups.theme.labels."theme/Bad Name" = "x"\n');
    const settings = readSettings(store);
    const inForce = labelListInForce(settings);
    expect(inForce.default).toBe(true);
    expect(inForce.problem).toContain('"theme/Bad Name" in the group theme breaks the naming rule');
    expect(labelListInForce(settings).list).toEqual(DEFAULT_LABEL_LIST);
    expect(settingLines(settings).find((line) => line.startsWith("labels: "))).toEndWith("(tmb's default: the list set fails the rules)");
  });

  test("the command line shows a set list, and the default marked as such", () => {
    const none: Settings = { account: null, pr_merger: null, pr_tests: null, dashboard: null, tmb_files: null, role_hosts: null, issue_remote: null, attribution: null, host_roles: null, base_branch: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, sync: null, role_models: null, labels: null, types: null, fields: null, required: null };
    expect(settingLines({ ...none, labels: OWN }).find((line) => line.startsWith("labels: "))).toBe("labels: area: area/billing, area/login; severity (at most 1): severity/minor, severity/major; mapping Billing Bug as area/billing");
    expect(settingLines(none).find((line) => line.startsWith("labels: "))).toEndWith("area: (none) (tmb's default, not set)");
  });
});

describe("the label check", () => {
  const facts = (labels: string[], more: Partial<{ hasType: boolean; hasPriority: boolean; fromRemote: string[] }> = {}) => ({ labels, hasType: true, hasPriority: true, fromRemote: [], ...more });

  test("labels in the list with a type, a priority and an area pass, and need no triage", () => {
    expect(checkIssueLabels(OWN, facts(["area/login", "severity/major"]))).toEqual({ refusals: [], needsTriage: false });
  });

  test("a label outside the list is refused, naming its group's allowed values, or every group when it names none", () => {
    const [inGroup] = checkIssueLabels(OWN, facts(["area/login", "severity/huge"])).refusals;
    expect(inGroup).toBe("the label severity/huge is not in the project's list; the group severity allows severity/minor, severity/major");
    const [noGroup] = checkIssueLabels(OWN, facts(["area/login", "bug"])).refusals;
    expect(noGroup).toBe("the label bug names no group in the project's list; the groups are area (area/billing, area/login); severity (severity/minor, severity/major)");
    expect(checkIssueLabels(OWN, facts(["kind/bug"])).refusals[0]).toContain("names no group");
    expect(checkIssueLabels(DEFAULT_LABEL_LIST, facts(["area/login"])).refusals[0]).toBe("the label area/login is not in the project's list; the group area allows no labels yet");
  });

  test("more labels of a group than its limit are refused, naming the group and its limit; a group with no limit takes any number", () => {
    const check = checkIssueLabels(OWN, facts(["area/login", "area/billing", "severity/minor", "severity/major"]));
    expect(check.refusals).toEqual(["2 labels of the group severity (severity/minor, severity/major), which allows at most 1"]);
    expect(checkIssueLabels(OWN, facts(["severity/minor", "severity/minor", "area/login"])).refusals).toEqual([]);
  });

  test("a mapped label counts as its target", () => {
    expect(checkIssueLabels(OWN, facts(["Billing Bug"]))).toEqual({ refusals: [], needsTriage: false });
    expect(checkIssueLabels(OWN, facts(["Billing Bug", "area/billing"])).refusals).toEqual([]);
    const limited: LabelList = { ...OWN, mapping: { minor: "severity/minor" } };
    expect(checkIssueLabels(limited, facts(["area/login", "minor", "severity/major"])).refusals).toEqual(["2 labels of the group severity (severity/minor, severity/major), which allows at most 1"]);
  });

  test("a label from the remote outside the list is not refused, and the rules ignore it", () => {
    expect(checkIssueLabels(OWN, facts(["area/login", "wontfix", "severity/odd"], { fromRemote: ["wontfix", "severity/odd"] }))).toEqual({ refusals: [], needsTriage: false });
    expect(checkIssueLabels(OWN, facts(["area/old"], { fromRemote: ["area/old"] })).needsTriage).toBe(true);
    expect(checkIssueLabels(OWN, facts(["area/login", "wontfix"], { fromRemote: [] })).refusals).toHaveLength(1);
  });

  test("an issue with no type, no priority or no area needs triage", () => {
    expect(checkIssueLabels(OWN, facts(["area/login"], { hasType: false })).needsTriage).toBe(true);
    expect(checkIssueLabels(OWN, facts(["area/login"], { hasPriority: false })).needsTriage).toBe(true);
    expect(checkIssueLabels(OWN, facts(["severity/minor"])).needsTriage).toBe(true);
    expect(checkIssueLabels(OWN, facts([]))).toEqual({ refusals: [], needsTriage: true });
  });
});

describe("the area labels in force", () => {
  const AREAS = [
    { name: "tests", purpose: "Test code." },
    { name: "billing", purpose: "Invoices and refunds." },
  ];

  test("a list that names no area label takes area/<name> for each code-graph area, with its purpose as the description", () => {
    const list = withGraphAreas(DEFAULT_LABEL_LIST, () => AREAS);
    expect(list.groups.area!.labels).toEqual({ "area/tests": "Test code.", "area/billing": "Invoices and refunds." });
    expect(list.groups.theme).toEqual(DEFAULT_LABEL_LIST.groups.theme!);
    expect(checkIssueLabels(list, { labels: ["area/unknown"], hasType: true, hasPriority: true, fromRemote: [] }).refusals).toEqual([
      "the label area/unknown is not in the project's list; the group area allows area/tests, area/billing",
    ]);
    // A list with no area group at all names no area label either.
    expect(withGraphAreas({ groups: {} }, () => AREAS).groups.area!.labels).toHaveProperty("area/billing");
  });

  test("a list that names its own area labels keeps exactly those, and the graph is not read", () => {
    let read = false;
    const list = withGraphAreas(OWN, () => {
      read = true;
      return AREAS;
    });
    expect(list).toEqual(OWN);
    expect(read).toBe(false);
  });
});

describe("the triage mark", () => {
  const facts = (labels: string[], more: Partial<{ hasType: boolean; hasPriority: boolean }> = {}) => ({ labels, hasType: true, hasPriority: true, ...more });
  const LIST: LabelList = { groups: { ...DEFAULT_LABEL_LIST.groups, area: { labels: { "area/billing": "Billing." } } } };

  test("status/triage is added while the issue lacks a type, a priority or an area, and taken off once it has all three", () => {
    expect(withTriageMark(LIST, facts(["area/billing"], { hasType: false }))).toEqual(["area/billing", "status/triage"]);
    expect(withTriageMark(LIST, facts(["area/billing"], { hasPriority: false }))).toEqual(["area/billing", "status/triage"]);
    expect(withTriageMark(LIST, facts(["theme/regression"]))).toEqual(["theme/regression", "status/triage"]);
    expect(withTriageMark(LIST, facts(["status/triage", "area/billing"]))).toEqual(["area/billing"]);
    expect(withTriageMark(LIST, facts(["status/triage"], { hasType: false }))).toEqual(["status/triage"]);
  });

  test("the mark is added only while its group has room under its at_most, and taken off as before", () => {
    const FULL: LabelList = { groups: { status: { at_most: 1, labels: { "status/triage": "Needs triage.", "status/blocked": "Blocked." } } } };
    expect(withTriageMark(FULL, facts(["status/blocked"]))).toEqual(["status/blocked"]);
    expect(withTriageMark(FULL, facts([]))).toEqual(["status/triage"]);
    expect(withTriageMark(FULL, facts(["status/triage", "status/blocked"]))).toEqual(["status/blocked"]);
    const ROOMY: LabelList = { groups: { status: { at_most: 2, labels: FULL.groups.status!.labels } } };
    expect(withTriageMark(ROOMY, facts(["status/blocked"]))).toEqual(["status/blocked", "status/triage"]);
  });

  test("a list without status/triage marks nothing and leaves the labels as they are", () => {
    expect(withTriageMark(OWN, facts([], { hasType: false }))).toEqual([]);
    expect(withTriageMark(OWN, facts(["status/triage", "area/login"]))).toEqual(["status/triage", "area/login"]);
  });
});

describe("labels with no group", () => {
  const WITH_OTHER: LabelList = {
    groups: { status: { at_most: 1, labels: { "status/triage": "Not triaged." } }, area: { labels: { "area/web": "The web." } } },
    other: { "needs design": "Waiting for a design.", Bug: "Something is broken." },
    mapping: { defect: "Bug" },
  };

  test("are held, may be a mapping's target, round-trip through config.toml and show in every line", () => {
    expect(writeSetting(store, HUMAN, "labels", WITH_OTHER)).toBe(true);
    expect(readFileSync(configFilePath(dir), "utf8")).toContain('labels.other."needs design" = "Waiting for a design."\n');
    expect(readSettings(store).labels).toEqual(WITH_OTHER);
    expect(labelListInForce(readSettings(store)).list).toEqual(WITH_OTHER);
    expect(settingLines(readSettings(store)).join("\n")).toContain("no group: needs design, Bug");
  });

  test("are taken by issue_create and issue_update, with the project's own triage label, and kept through other writes", async () => {
    writeSetting(store, HUMAN, "labels", { ...WITH_OTHER, other: { ...WITH_OTHER.other, "needs triage": "Not looked at." }, mapping: { "needs triage": "status/triage" } });
    const made = OPERATIONS.issue_create.run(store, HUMAN, { title: "One", labels: ["needs design"] });
    expect(made.labels).toEqual(["needs design", "needs triage"]);
    const { issue } = await OPERATIONS.issue_update.run(store, HUMAN, { id: made.id, type: "Bug", priority: "high", labels: ["needs design", "needs triage", "area/web"] });
    expect(issue.labels).toEqual(["needs design", "area/web"]);
    writeSetting(store, HUMAN, "base_branch", "main");
    expect((readSettings(store).labels as LabelList).other).toHaveProperty("needs design");
  });

  test("are accepted on an issue, have no limit, and are no area", () => {
    const check = checkIssueLabels(WITH_OTHER, { labels: ["needs design", "Bug", "defect"], hasType: true, hasPriority: true, fromRemote: [] });
    expect(check).toEqual({ refusals: [], needsTriage: true });
  });

  test("are named by a refusal of an unknown label", () => {
    const [refusal] = checkIssueLabels(WITH_OTHER, { labels: ["nope"], hasType: true, hasPriority: true, fromRemote: [] }).refusals;
    expect(refusal).toContain("with no group are needs design, Bug");
  });

  test("need a name and a description, and may not sit in a group too", () => {
    expect(refusalOf({ groups: {}, other: { " ": "x" } })).toContain("non-empty");
    expect(refusalOf({ groups: {}, other: { bug: " " } })).toContain('the label "bug" has no description');
    expect(refusalOf({ groups: WITH_OTHER.groups, other: { "area/web": "Twice." } })).toContain('the label "area/web" is both');
  });
});

describe("the triage mark in the project's own words", () => {
  const list: LabelList = {
    groups: { status: { at_most: 1, labels: { "status/triage": "Not triaged.", "status/blocked": "Blocked." } }, area: { labels: { "area/web": "The web." } } },
    mapping: { untriaged: "status/triage", "needs triage": "status/triage" },
  };
  const lacking = { hasType: false, hasPriority: true };
  const whole = { hasType: true, hasPriority: true };

  test("adds the first mapped label by name and never status/triage", () => {
    expect(withTriageMark(list, { labels: ["area/web"], ...lacking })).toEqual(["area/web", "needs triage"]);
    expect(withTriageMark(list, { labels: ["untriaged", "area/web"], ...lacking })).toEqual(["area/web", "needs triage"]);
  });

  test("removes every mapped label once the issue lacks nothing", () => {
    expect(withTriageMark(list, { labels: ["needs triage", "untriaged", "status/triage", "area/web"], ...whole })).toEqual(["area/web"]);
  });

  test("is not added when its group is full", () => {
    expect(withTriageMark(list, { labels: ["status/blocked"], ...lacking })).toEqual(["status/blocked"]);
  });
});
