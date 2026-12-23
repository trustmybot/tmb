// The settings that say what a new issue and pull request must carry, and the labels, types and
// fields lists a repo may set for itself (CONFIG.md, "Repo defaults").
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_LABEL_LIST, fieldsOf, type LabelList, readSettings, REQUIRED_KEYS, requiredOf, settingLines, typesOf, writeSetting } from "../../../../src/engine/index.ts";
import { labelListInForce } from "../../../../src/engine/workspace/index.ts";
import { type Actor, openStore, type Store } from "../../../../src/engine/record/index.ts";
import { configFilePath } from "../../../../src/engine/workspace/index.ts";
import { copyEmptyRecord } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const DEFAULT_LIST: LabelList = { groups: { theme: { labels: { "theme/shared": "Every repo." } } } };
const WEB_LIST: LabelList = { groups: { kind: { labels: { "kind/page": "A web page." } } } };
const NOTHING = Object.fromEntries(REQUIRED_KEYS.map((key) => [key, false]));

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-required-"));
  copyEmptyRecord(path.join(dir, "tmb.db"));
  const opened = openStore(path.join(dir, "tmb.db"), { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const configText = (): string => readFileSync(configFilePath(dir), "utf8");
const handEdit = (...lines: string[]): void => writeFileSync(configFilePath(dir), `${lines.join("\n")}\n`);
const write = (name: "labels" | "types" | "fields" | "required" | "repos", value: unknown) => writeSetting(store, HUMAN, name, value);

describe("required", () => {
  test("holds each key as a boolean, labels and fields also as names, in the sidebar's order", () => {
    write("required", { development: false, fields: ["Priority", "Start date"], labels: ["theme"], assignees: true });
    expect(Object.entries(readSettings(store).required!)).toEqual([["assignees", true], ["labels", ["theme"]], ["fields", ["Priority", "Start date"]], ["development", false]]);
    write("required", Object.fromEntries(REQUIRED_KEYS.map((key) => [key, true])));
    expect(requiredOf(readSettings(store), null)).toEqual(Object.fromEntries(REQUIRED_KEYS.map((key) => [key, true])) as never);
  });

  test("anything else is refused, naming the key and what it takes", () => {
    expect(() => write("required", { reviewers: true })).toThrow("required takes assignees, labels, type, fields, projects, milestone, relationships and development, not reviewers");
    expect(() => write("required", { type: ["Bug"] })).toThrow('required.type takes true or false, got ["Bug"]');
    expect(() => write("required", { labels: [] })).toThrow("required.labels takes true or false, or a non-empty list of label groups, got []");
    expect(() => write("required", { fields: [" "] })).toThrow("required.fields takes true or false, or a non-empty list of fields");
    expect(() => write("required", { milestone: "yes" })).toThrow("required.milestone takes true or false");
    expect(() => write("required", ["type"])).toThrow("required must be a table");
  });
});

describe("types and fields", () => {
  test("take GitHub's names, with capitals and spaces, and any value for an empty list", () => {
    write("types", { "Tech Debt": "Costs more to change than it should." });
    write("fields", { "Start date": [], Priority: ["High", "Low"] });
    expect(configText()).toContain('types."Tech Debt" = "Costs more to change than it should."\n');
    expect(configText()).toContain('fields."Start date" = []\n');
    expect(readSettings(store).fields).toEqual({ "Start date": [], Priority: ["High", "Low"] });
  });

  test("a blank name, a blank meaning and a value that is no list are refused", () => {
    expect(() => write("types", { " ": "x" })).toThrow("a name in types must be a non-empty text");
    expect(() => write("types", { Bug: "" })).toThrow("the meaning of the type Bug must be a non-empty text");
    expect(() => write("fields", { "": [] })).toThrow("a name in fields must be a non-empty text");
    expect(() => write("fields", { Priority: "High" })).toThrow("the values of the field Priority must be a list of texts");
  });
});

describe("a repo default and a repo's own", () => {
  test("with none set, nothing is required, there are no types or fields, and tmb's labels are in force", () => {
    const settings = readSettings(store);
    expect(requiredOf(settings, "web")).toEqual(NOTHING as never);
    expect([typesOf(settings, "web"), fieldsOf(settings, "web")]).toEqual([null, null]);
    expect(labelListInForce(settings, "web").list).toEqual(DEFAULT_LABEL_LIST);
    expect(settingLines(settings).filter((line) => /^(issue types|issue fields|required)/.test(line))).toEqual([]);
  });

  test("a default holds for every repo, and a repo's own wins: required key by key, the lists whole", () => {
    write("labels", DEFAULT_LIST);
    write("types", { Bug: "Broken." });
    write("fields", { Priority: ["High"] });
    write("required", { type: true, labels: ["theme"], milestone: true });
    write("repos", {
      web: { base_branch: "main", labels: WEB_LIST, types: { Page: "A page." }, fields: {}, required: { type: false, assignees: true } },
      api: { base_branch: "main" },
    });
    const settings = readSettings(store);
    expect(labelListInForce(settings, "web").list).toEqual(WEB_LIST);
    expect(typesOf(settings, "web")).toEqual({ Page: "A page." });
    expect(fieldsOf(settings, "web")).toEqual({});
    expect(requiredOf(settings, "web")).toEqual({ ...NOTHING, assignees: true, labels: ["theme"], milestone: true } as never);
    for (const repo of ["api", null]) {
      expect(labelListInForce(settings, repo).list).toEqual(DEFAULT_LIST);
      expect(typesOf(settings, repo)).toEqual({ Bug: "Broken." });
      expect(fieldsOf(settings, repo)).toEqual({ Priority: ["High"] });
      expect(requiredOf(settings, repo)).toEqual({ ...NOTHING, type: true, labels: ["theme"], milestone: true } as never);
    }
    const lines = settingLines(settings);
    expect(lines).toContain("issue types: Bug (Broken.)");
    expect(lines).toContain("issue fields: Priority: High");
    expect(lines).toContain("required on issues and pull requests: labels theme; type yes; milestone yes");
    expect(lines.find((line) => line.startsWith("repos:"))).toContain("labels kind: kind/page, issue types Page (A page.), issue fields (none), required assignees yes; type no");
  });

  test("a file with labels at the top level reads as before, and the next write moves it under [repo_defaults]", () => {
    handEdit('labels.groups.theme.labels."theme/shared" = "Every repo."', 'base_branch = "main"');
    expect(readSettings(store).labels).toEqual(DEFAULT_LIST);
    write("types", { Bug: "Broken." });
    const text = configText();
    expect(text.indexOf("labels.groups")).toBeGreaterThan(text.indexOf("[repo_defaults]"));
    expect(text).not.toContain("# Labels");
    expect(readSettings(store)).toMatchObject({ labels: DEFAULT_LIST, base_branch: "main", types: { Bug: "Broken." } });
  });

  test("a repo's hand-edited list that breaks the rules reads as tmb's default, and writes keep it as it is", () => {
    handEdit('[repos.web]', 'base_branch = "main"', 'labels.groups.Bad.labels = {}', '[repos.api]', 'base_branch = "main"');
    const inForce = labelListInForce(readSettings(store), "web");
    expect(inForce.default).toBe(true);
    expect(inForce.list).toEqual(DEFAULT_LABEL_LIST);
    expect(inForce.problem).toContain("Bad");
    expect(labelListInForce(readSettings(store), "api").problem).toBeNull();
    const repos = readSettings(store).repos!;
    expect(write("repos", { ...repos, api: { base_branch: "dev" } })).toBe(true);
    expect(configText()).toContain("labels.groups.Bad.labels = {}");
    expect(() => write("repos", { ...repos, api: { base_branch: "dev", labels: { groups: { Worse: {} } } } })).toThrow('in the repo api, the label group "Worse"');
  });

  test("a repo's bad types, fields or required in the file is refused at its line", () => {
    handEdit('[repos.web]', 'base_branch = "main"', "required.type = 1");
    expect(() => readSettings(store)).toThrow(`${configFilePath(dir)}:3: in the repo web, required.type takes true or false, got 1`);
  });
});
