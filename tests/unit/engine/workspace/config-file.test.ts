// The project's settings in `.tmb/config.toml` (CONFIG.md, "Project settings live in a config file";
// trustmybot/tmb#305): the file is the value in force, each write through tmb also records a setting
// change as history, an existing record's settings move into the file once, and a file that does not
// parse is refused.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Actor, type Store } from "../../../../src/engine/record/index.ts";
import { completeConfigFile, CONFIG_FILE_HEADER, configFileContents, configFilePath, defaultSettings, DEFAULT_LABEL_LIST, isKnownKey, labelListInForce, modelRulesOf, openProjectStore, readProjectSettings, registerFamilyOrder, registerSubscriptionHost, readSettings, registerHostName, removeRetiredSettings, retiredSettings, SETTING_NAMES, SettingError, type Settings, settingsOf, unsetSetting, writeSetting } from "../../../../src/engine/workspace/index.ts";
import { isSyncList, type RepoPolicies, type RepoPolicy, MENTIONS_FROM, SYNC_PRESETS, SYNC_VALUES, type SyncSettings } from "../../../../src/engine/workspace/setting-types.ts";
import { writeConfigFile } from "../../../../src/engine/workspace/config-file.ts";
import { oldRoleModelsHost } from "../../../../src/engine/workspace/host-models.ts";
import { type TomlTable, tomlKeyLines } from "../../../../src/engine/workspace/toml.ts";
import { setHostModelRulesForTest } from "../../../lib/host-model-rules.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { emitToml } from "./toml.ts";
import { WRITTEN_DEFAULTS } from "../../../lib/values.ts";

setDefaultTimeout(30_000);
registerFamilyOrder(["haiku", "sonnet", "opus", "fable"]);

const HUMAN: Actor = { kind: "human" };

let projectDir: string;
let tmbDir: string;
let store: Store;

registerSubscriptionHost("codex");
registerSubscriptionHost("claude-code");

beforeEach(() => {
  projectDir = mkdtempSync(path.join(tmpdir(), "tmb-config-file-"));
  tmbDir = path.join(projectDir, ".tmb");
  const opened = openCopiedProjectStore(projectDir);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(projectDir, { recursive: true, force: true });
});

const configText = (): string => readFileSync(configFilePath(tmbDir), "utf8");
/** `settings` as a file written from them reads: each default tmb writes in place of an unset one. */
const readBack = (settings: Settings): Settings => ({
  ...settings,
  ...Object.fromEntries(Object.entries(WRITTEN_DEFAULTS).filter(([name]) => settings[name as keyof Settings] === null)),
  dashboard: { ...WRITTEN_DEFAULTS.dashboard, ...settings.dashboard },
});
/** The lines of a file's text that set something, tables' headers included. */
const setLines = (text: string): string[] => text.split("\n").filter((line) => line !== "" && !line.startsWith("#"));

describe("the file is the value in force", () => {
  test("sits beside the record, as config.toml in the store's folder", () => {
    expect(store.folder).toBe(tmbDir);
    writeSetting(store, HUMAN, "base_branch", "main");
    expect(existsSync(path.join(tmbDir, "config.toml"))).toBe(true);
  });

  test("an unset balancer leaves a complete file alone and an explicit false survives unrelated writes", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const original = configText();
    expect(original).not.toContain("quota_balancer");
    expect(readSettings(store).quota_balancer).toBeNull();
    expect(completeConfigFile(store)).toBe(false);
    expect(configText()).toBe(original);
    writeSetting(store, HUMAN, "quota_balancer", { enabled: false });
    writeSetting(store, HUMAN, "base_branch", "develop");
    expect(configText()).toContain("quota_balancer.enabled = false");
    expect(readSettings(store).quota_balancer).toEqual({ enabled: false });
  });

  for (const enabled of [false, true]) {
    test(`legacy balancer with enabled = ${enabled} keeps caps until and after a write`, () => {
      const text = `work_balancer.enabled = ${enabled}\n[work_balancer.limits.codex]\nfive_hour = 0\nweekly = 85.5\n`;
      writeFileSync(configFilePath(tmbDir), text);
      const policy = { enabled, limits: { codex: { five_hour: 0, weekly: 85.5 } } };
      expect(readSettings(store).quota_balancer).toEqual(policy);
      expect(configText()).toBe(text);
      writeSetting(store, HUMAN, "base_branch", "main");
      expect(configText()).not.toContain("work_balancer");
      expect(readSettings(store).quota_balancer).toEqual(policy);
    });
  }

  test("legacy balancer table headers survive retired key cleanup", () => {
    writeFileSync(configFilePath(tmbDir), '[host_roles]\ncodex = "planner"\n[work_balancer]\nenabled = false\n[work_balancer.limits.codex]\nweekly = 80\n');
    expect(removeRetiredSettings(store)).toEqual(["work_balancer"]);
    expect(readSettings(store)).toMatchObject({ host_roles: { codex: "planner" }, quota_balancer: { enabled: false, limits: { codex: { weekly: 80 } } } });
  });

  for (const key of ['"work\\U0000005Fbalancer"', '"work\\u005Fbalancer"']) {
    for (const enabled of [`${key}.enabled = false`, `[${key}]\nenabled = false`]) {
      test(`cleanup migrates ${enabled} once and keeps limits and unrelated settings`, () => {
        const text = `# keep\n${enabled}\n[${key}.limits.codex]\nfive_hour = 0\nweekly = 85.5\n[host_roles]\ncodex = "planner"\n`;
        writeFileSync(configFilePath(tmbDir), text);
        const before = readSettings(store);
        expect(before.quota_balancer).toEqual({ enabled: false, limits: { codex: { five_hour: 0, weekly: 85.5 } } });
        expect(removeRetiredSettings(store)).toEqual(["work_balancer"]);
        const cleaned = configText();
        expect(Bun.TOML.parse(cleaned)).toEqual({ quota_balancer: before.quota_balancer, host_roles: { codex: "planner" } });
        expect(cleaned).toContain("# keep\n");
        expect(readSettings(store)).toEqual(before);
        expect(removeRetiredSettings(store)).toEqual([]);
        expect(configText()).toBe(cleaned);
      });
    }
  }

  test.each([
    '"host\\U0000005Froles".claude-code = "reviewer" # keep {here}',
    '"host\\u005Froles" = { claude-code = "reviewer" } # keep {here}',
    '["host\\U0000005Froles"] # keep {here}\nclaude-code = "reviewer"',
  ])("cleanup keeps both hosts with %s", (roles) => {
    const text = 'host = "codex"\nwork_balancer.enabled=false\n' + roles + "\n";
    writeFileSync(configFilePath(tmbDir), text);
    const before = readSettings(store);
    expect(before.host_roles).toEqual({ codex: "planner", "claude-code": "reviewer" });
    expect(removeRetiredSettings(store)).toEqual(["host", "work_balancer"]);
    const cleaned = configText();
    expect(readSettings(store)).toEqual(before);
    expect(cleaned).toContain("# keep {here}");
    expect(removeRetiredSettings(store)).toEqual([]);
    expect(configText()).toBe(cleaned);
  });

  test("cleanup preserves signed zero and comments on balancer settings", () => {
    const text = "[work_balancer] # caps\nenabled=false\nlimits.codex.weekly=-0.0 # weekly\n";
    writeFileSync(configFilePath(tmbDir), text);
    const before = readSettings(store);
    expect(before.quota_balancer?.limits?.codex?.weekly).toBe(-0);
    expect(removeRetiredSettings(store)).toEqual(["work_balancer"]);
    const cleaned = text.replace("work_balancer", "quota_balancer");
    expect(configText()).toBe(cleaned);
    expect(readSettings(store)).toEqual(before);
    expect(removeRetiredSettings(store)).toEqual([]);
    expect(configText()).toBe(cleaned);
  });

  test("conflicting balancer names block reads and cleanup", () => {
    const text = "quota_balancer.enabled = false\nwork_balancer.enabled = true\n";
    writeFileSync(configFilePath(tmbDir), text);
    expect(() => readSettings(store)).toThrow(/work_balancer.*quota_balancer/);
    expect(() => removeRetiredSettings(store)).toThrow(/work_balancer.*quota_balancer/);
    expect(configText()).toBe(text);
  });

  test("rejects a malformed subscription cap at its line instead of dropping it", () => {
    const file = configFilePath(tmbDir);
    writeFileSync(file, "work_balancer.enabled = true\n[work_balancer.limits.codex]\nweekly = 101\n");
    expect(() => readSettings(store)).toThrow(`${file}:3: work_balancer.limits.codex.weekly`);
    writeFileSync(file, "quota_balancer.enabled = true\n[quota_balancer.limits.codex]\nweekly = 101\n");
    expect(() => readSettings(store)).toThrow(`${file}:3: quota_balancer.limits.codex.weekly`);
    writeFileSync(file, "quota_balancer.enabled = true\nquota_balancer.limits = 2026-01-01\n");
    expect(() => readSettings(store)).toThrow(`${file}:2: quota_balancer.limits must be a table`);
  });

  test("a value in the file is read, though the record holds another", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: '"main"', newValue: '"develop"' });
    expect(readSettings(store).base_branch).toBe("main");
  });

  test("a hand edit to the file is read, and a key the file leaves out is null", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\nchecks = ["make test"]\n`);
    const settings = readSettings(store);
    expect(settings.checks).toEqual(["make test"]);
    expect(settings.base_branch).toBeNull();
  });

  test("with no file and no settings in the record, every key is null and no file is made", () => {
    expect(SETTING_NAMES.every((name) => readSettings(store)[name] === null)).toBe(true);
    expect(existsSync(configFilePath(tmbDir))).toBe(false);
  });

  test("a reader with no store reads the base branch and checks while the record cannot be opened", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    store.close();
    writeFileSync(path.join(tmbDir, "trajectory.db"), "not a database");
    expect(openProjectStore(projectDir, { create: false }).ok).toBe(false);
    const settings = readProjectSettings(projectDir);
    expect(settings.base_branch).toBe("main");
    expect(settings.checks).toEqual(["bun test"]);
  });

  test("the store-free reader of a project with no file reads every key as null", () => {
    expect(readProjectSettings(projectDir).base_branch).toBeNull();
  });

  test("the store-free reader gives a project with no file the settings of an empty one", () => {
    const missing = readProjectSettings(projectDir);
    writeFileSync(configFilePath(tmbDir), "");
    expect(readProjectSettings(projectDir)).toEqual(missing);
  });
});

describe("writes go through tmb", () => {
  test("a write updates the file and records the change, with who, from and to", () => {
    expect(writeSetting(store, HUMAN, "base_branch", "main")).toBe(true);
    expect(writeSetting(store, HUMAN, "base_branch", "release")).toBe(true);
    expect(configText()).toContain('base_branch = "release"');
    const changes = store.listSettingChanges("base_branch");
    expect(changes.map((change) => [change.oldValue, change.newValue, change.createdBy.kind])).toEqual([
      [null, '"main"', "human"],
      ['"main"', '"release"', "human"],
    ]);
  });

  test("a value equal to the one in force writes and records nothing", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const before = configText();
    writeFileSync(configFilePath(tmbDir), `${before}# the Human's note\n`);
    expect(writeSetting(store, HUMAN, "base_branch", "main")).toBe(false);
    expect(configText()).toBe(`${before}# the Human's note\n`);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("a refused value writes and records nothing", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const before = configText();
    expect(() => writeSetting(store, HUMAN, "checks", "strict")).toThrow(SettingError);
    expect(configText()).toBe(before);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("the file starts with the line on who edits it and the pointers, then the keys in their groups", () => {
    writeSetting(store, HUMAN, "sync", { issues: { state: "all" } });
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
    expect(configText()).toBe(
      [
        CONFIG_FILE_HEADER,
        '# For what a setting does and which value to pick, ask your planner: "explain my config.toml"',
        "# Every key: CONFIG.md, in tmb's repository",
        "",
        "# Workflow",
        'pr_merger = "human" # human | planner',
        '# base_branch = "" # not set: a branch name',
        'checks = ["bun test"] # commands run at each task\'s close',
        "# shared_folders = [] # not set: folders inside the repo",
        "",
        "# Remote",
        "# account = [] # not set: your logins on the remote",
        "wake_from = [] # logins whose comments may wake a session",
        "# Ends each issue, comment and pull request body posted to the remote",
        "# with a line saying whose decision it was.",
        "# RISK when false: the user and the planner share one remote account,",
        "# so a reader cannot tell which of them a post speaks for.",
        "attribution = true # true | false",
        "",
        "# sync.enabled = true # not set: true | false",
        "",
        "# The preset sets the keys in this group.",
        "# Change one of them and the preset becomes custom.",
        "# ignore still brings in your own pull requests and the issues tmb works on.",
        "# not set: all-activity | participating | ignore | custom",
        '# sync.preset = "all-activity"',
        "# sync.issues.enabled = true # not set: true | false",
        "# not set: assigned | authored | commented | mentioned | team-mentioned",
        "# sync.issues.filter = []",
        "# sync.pull_requests.enabled = true # not set: true | false",
        "# not set: assigned | authored | commented | mentioned | review-requested | team-mentioned",
        "# sync.pull_requests.filter = []",
        "# sync.labels.enabled = true # not set: true | false",
        "# sync.milestones.enabled = true # not set: true | false",
        "",
        "# The preset never changes the keys in this group.",
        '# sync.mentions_from = "anyone" # not set: anyone | members',
        'sync.issues.state = "all" # open | closed | all',
        '# sync.issues.direction = "pull" # not set: pull | bidirectional',
        "# fields: your change to a remote issue's labels, type, assignees or priority.",
        "# issues, notes, decisions: each one written in tmb from then on, by you or",
        "# by an agent in its own words, is posted under the account gh is signed",
        "# in as. An issue not queued, as an older one, only when you edit it, whole.",
        "# RISK: a public repo shows them to anyone at once, and an @name in one",
        "# notifies that person.",
        "# sync.issues.push = [] # not set: fields | issues | notes | decisions",
        '# sync.pull_requests.state = "all" # not set: open | closed | all',
        '# sync.pull_requests.direction = "pull" # not set: pull',
        '# sync.labels.direction = "pull" # not set: pull',
        '# sync.milestones.direction = "pull" # not set: pull',
        "# sync.releases.enabled = false # not set: true | false",
        '# sync.releases.direction = "pull" # not set: pull',
        "",
        "# Hosts",
        'tmb_files = "private" # private | shared',
        'host_roles.claude-code = "planner" # each host: planner | reviewer',
        "role_hosts = {} # each role: the id of the host that runs it",
        "# role_models = {} # not set: each role: model, effort, range, server or billing",
        "",
        "# Dashboard: its Theme settings",
        "[dashboard]",
        'color_mode = "auto" # auto | light | dark',
        'background = "static" # static | rain | aurora | stars',
        'font = "jetbrains-mono" # jetbrains-mono | geist | system',
        'docks = "shown" # hide | shown',
        'identity = "shown" # shown | hidden',
        "",
        "# Repo defaults: what a repo follows when it sets none",
        "[repo_defaults]",
        'graph_resolution = "type-based" # name-based | type-based',
        `# issue_remote = "" # not set: a git remote's name, or an owner/name`,
        "# pr_tests needs command and report; its parts deep and panel take the same keys.",
        "# not set: the command that runs the tests of every review",
        '# pr_tests.command = ""',
        '# pr_tests.report = "" # not set: the path of the JUnit XML report it writes',
        "# not set: the command that runs only the failed tests' files again",
        '# pr_tests.retry = ""',
        '# not set: groups of labels, each label with a description, or "remote"',
        '# labels = "remote"',
        '# types = "remote" # not set: each issue type with what it means, or "remote"',
        '# not set: each issue field with the values it allows, or "remote"',
        '# fields = "remote"',
        "# required = {} # not set: true | false; labels and fields also take names",
        "",
        "# Repos",
        "# not set: a workspace's repo, with its own base_branch and settings",
        "# [repos.<name>]",
        "",
      ].join("\n"),
    );
    expect(CONFIG_FILE_HEADER).toMatch(/^# Only the user edits this file, or an agent with the user's approval/);
  });

  test("every group comes in its order, scalar keys before the tables, each repo as its own table in name order", () => {
    const settings = { ...defaultSettings(), pr_merger: "planner", base_branch: "main", sync: { issues: { state: "open" } }, account: ["octo"], host_roles: { codex: "reviewer" }, role_models: { codex: { worker: { model: "gpt-6-luna", effort: "high" } }, "claude-code": { reviewer: { model: "claude-opus-5-5" } } }, labels: { groups: { area: { labels: {} } } }, graph_resolution: "type-based", issue_remote: "upstream", pr_tests: { command: "bun test", report: "r.xml" }, repos: { web: { base_branch: "main", checks: ["a"] }, api: { exempt: true }, "apps/x": { base_branch: "dev" } } } as Settings;
    const text = configFileContents(settings);
    const headings = text.split("\n").filter((line) => /^# [A-Z]/.test(line) && !line.startsWith("# Only") && !line.startsWith("# For") && !line.startsWith("# Every") && !line.startsWith("# The preset") && !line.startsWith("# Ends") && !line.startsWith("# RISK") && !line.startsWith("# Change"));
    expect(headings).toEqual(["# Workflow", "# Remote", "# Hosts", "# Dashboard: its Theme settings", "# Repo defaults: what a repo follows when it sets none", "# Repos"]);
    expect(text.indexOf("labels.groups")).toBeGreaterThan(text.indexOf("[repo_defaults]"));
    // One table per host, in id order, each role an inline table, after every scalar key of the file's groups.
    expect(text).toContain('[role_models.claude-code]\nreviewer = { model = "claude-opus-5-5" }\n\n[role_models.codex]\nworker = { model = "gpt-6-luna", effort = "high" }\n');
    expect(text.indexOf("host_roles.codex")).toBeLessThan(text.indexOf("[role_models.claude-code]"));
    expect(text.indexOf("[role_models.codex]")).toBeLessThan(text.indexOf("[repo_defaults]"));
    expect(text.split("\n").filter((line) => line.startsWith("[repos"))).toEqual(["[repos.api]", '[repos."apps/x"]', "[repos.web]"]);
    expect(text).toContain('pr_merger = "planner" # human | planner\n');
    expect(text).toContain('graph_resolution = "type-based" # name-based | type-based\n');
    expect(text).not.toContain("repos.web.");
  });

  // Every key the sync setting takes.
  const EVERY_SYNC_KEY: SyncSettings = {
    enabled: false,
    preset: "custom",
    mentions_from: "members",
    issues: { enabled: true, direction: "bidirectional", push: ["fields"], state: "open", filter: ["assigned", "mentioned"] },
    pull_requests: { enabled: false, direction: "pull", state: "closed", filter: ["review-requested"] },
    labels: { enabled: true, direction: "pull" },
    milestones: { enabled: false, direction: "pull" },
    releases: { enabled: true, direction: "pull" },
  };

  test("account, attribution and every sync key stand under # Remote as dotted keys, and the keys under # Hosts stay top-level", () => {
    const settings = { ...defaultSettings(), account: ["octo"], attribution: false, sync: EVERY_SYNC_KEY, tmb_files: "private", host_roles: { codex: "planner" } } as Settings;
    const text = configFileContents(settings);
    const remote = text.slice(text.indexOf("# Remote\n"), text.indexOf("\n\n# Hosts\n"));
    expect(remote.split("\n").filter((line) => !line.startsWith("#")).map((line) => line.split(" # ")[0]!)).toEqual([
      'account = ["octo"]',
      "wake_from = []",
      "attribution = false",
      "",
      "sync.enabled = false",
      "",
      'sync.preset = "custom"',
      "sync.issues.enabled = true",
      'sync.issues.filter = ["assigned", "mentioned"]',
      "sync.pull_requests.enabled = false",
      'sync.pull_requests.filter = ["review-requested"]',
      "sync.labels.enabled = true",
      "sync.milestones.enabled = false",
      "",
      'sync.mentions_from = "members"',
      'sync.issues.state = "open"',
      'sync.issues.direction = "bidirectional"',
      'sync.issues.push = ["fields"]',
      'sync.pull_requests.state = "closed"',
      'sync.pull_requests.direction = "pull"',
      'sync.labels.direction = "pull"',
      'sync.milestones.direction = "pull"',
      "sync.releases.enabled = true",
      'sync.releases.direction = "pull"',
    ]);
    expect(remote).toContain('attribution = false # true | false\n\nsync.enabled = false # true | false\n\n# The preset sets the keys in this group.\n# Change one of them and the preset becomes custom.\n# ignore still brings in your own pull requests and the issues tmb works on.\nsync.preset = "custom" # all-activity | participating | ignore | custom\nsync.issues.enabled = true # true | false\n');
    expect(remote).toContain('\n\n# The preset never changes the keys in this group.\nsync.mentions_from = "members" # anyone | members\n');
    expect(text).not.toContain("[sync");
    expect(Bun.TOML.parse(text)).toMatchObject({ tmb_files: "private", host_roles: { codex: "planner" } });
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), text);
    expect(readSettings(store)).toEqual(readBack(settings));
  });

  const PRESET_SETS = "# The preset sets the keys in this group.\n# Change one of them and the preset becomes custom.\n# ignore still brings in your own pull requests and the issues tmb works on.\n";
  const PRESET_NEVER = "# The preset never changes the keys in this group.\n";
  /** What stands under # Remote after attribution for this sync setting alone. */
  const syncPart = (sync: SyncSettings): string => configFileContents({ sync }).split("attribution = true # true | false\n")[1]!.split("\n\n# Hosts\n")[0]!;
  /** The keys commented out in a part of the file, as they would be set. */
  const notSet = (part: string): string[] => part.split("\n").flatMap((line) => /^# (sync\.[a-z_.]+ = .*?)(?: # not set: .*)?$/.exec(line)?.[1] ?? []);

  test("a sync set in part keeps its keys, each part after a blank line, and shows every key left out as a comment", () => {
    const part = syncPart({ preset: "participating", issues: { state: "all" } });
    expect(setLines(part)).toEqual(['sync.preset = "participating" # all-activity | participating | ignore | custom', 'sync.issues.state = "all" # open | closed | all']);
    expect(part).toStartWith(`\n# sync.enabled = true # not set: true | false\n\n${PRESET_SETS}sync.preset = "participating"`);
    expect(part).toContain(`\n\n${PRESET_NEVER}# sync.mentions_from = "anyone" # not set: anyone | members\nsync.issues.state = "all"`);
    expect(notSet(part)).toEqual([
      "sync.enabled = true",
      "sync.issues.enabled = true",
      'sync.issues.filter = ["assigned", "authored", "commented", "mentioned", "team-mentioned"]',
      "sync.pull_requests.enabled = true",
      'sync.pull_requests.filter = ["assigned", "authored", "commented", "mentioned", "review-requested", "team-mentioned"]',
      "sync.labels.enabled = true",
      "sync.milestones.enabled = true",
      'sync.mentions_from = "anyone"',
      'sync.issues.direction = "pull"',
      "sync.issues.push = []",
      'sync.pull_requests.state = "all"',
      'sync.pull_requests.direction = "pull"',
      'sync.labels.direction = "pull"',
      'sync.milestones.direction = "pull"',
      "sync.releases.enabled = false",
      'sync.releases.direction = "pull"',
    ]);
  });

  test("the values shown for the keys left out are those in force under the preset, also while sync is off", () => {
    expect(notSet(syncPart({ enabled: false, preset: "ignore" })).filter((line) => /issues\.enabled|requests/.test(line))).toEqual(["sync.issues.enabled = false", "sync.pull_requests.enabled = true", 'sync.pull_requests.filter = ["authored"]', 'sync.pull_requests.state = "all"', 'sync.pull_requests.direction = "pull"']);
    expect(notSet(syncPart({ issues: { filter: ["assigned"] } }))).toContain('sync.preset = "custom"');
    expect(notSet(syncPart(EVERY_SYNC_KEY))).toEqual([]);
  });

  test("an empty kind stands in the group its enabled is in, with no key of its own commented out, which could not be set beside it", () => {
    const part = syncPart({ labels: {}, releases: {} });
    const [sets, never] = part.split(PRESET_NEVER);
    expect(sets).toContain("\nsync.labels = {} # its keys: enabled, direction\n");
    expect(never).toEndWith("\nsync.releases = {} # its keys: enabled, direction");
    expect(part).not.toMatch(/# sync\.(labels|releases)\./);
  });

  test("a dotted sync.enabled reads beside [sync.<kind>] tables, and in a [sync] table; beside a [sync] table it is refused at the table's line", () => {
    const sync = { enabled: false, issues: { state: "all" } };
    mkdirSync(tmbDir, { recursive: true });
    for (const lines of ["sync.enabled = false\n[sync.issues]\nstate = \"all\"\n", "[sync]\nenabled = false\n[sync.issues]\nstate = \"all\"\n"]) {
      writeFileSync(configFilePath(tmbDir), lines);
      expect(readSettings(store).sync).toEqual(sync as SyncSettings);
      writeSetting(store, HUMAN, "base_branch", lines.startsWith("[") ? "main" : "dev");
      expect(readSettings(store).sync).toEqual(sync as SyncSettings);
      expect(configText()).toContain("\n\nsync.enabled = false # true | false\n\n");
    }
    writeFileSync(configFilePath(tmbDir), "sync.enabled = false\n[sync]\npreset = \"custom\"\n");
    expect(() => readSettings(store)).toThrow("does not parse as TOML at line 2: Cannot ");
  });

  test("every sync value reads back equal after a write, an empty setting and an empty kind included", () => {
    const kinds = Object.keys(SYNC_VALUES) as (keyof typeof SYNC_VALUES)[];
    const values: SyncSettings[] = [
      {},
      EVERY_SYNC_KEY,
      Object.fromEntries(kinds.map((kind) => [kind, {}])),
      { preset: "participating", labels: {} },
      { labels: {}, releases: { enabled: true } },
      ...[true, false].flatMap((enabled) => [{ enabled }, { enabled, labels: {} }, ...SYNC_PRESETS.map((preset) => ({ enabled, preset }))]),
      ...SYNC_PRESETS.map((preset) => ({ preset })),
      ...MENTIONS_FROM.map((mentions_from) => ({ mentions_from })),
      ...kinds.flatMap((kind) => [
        { [kind]: {} },
        { [kind]: { enabled: true } },
        { [kind]: { enabled: false } },
        ...Object.entries(SYNC_VALUES[kind] as Record<string, readonly string[]>).flatMap(([key, allowed]) => {
          const direction = key === "push" ? { direction: "bidirectional" } : {};
          return isSyncList(key) ? [[], [...allowed], ...allowed.map((one) => [one])].map((list) => ({ [kind]: { ...direction, [key]: list } })) : allowed.map((one) => ({ [kind]: { [key]: one } }));
        }),
      ]),
    ];
    mkdirSync(tmbDir, { recursive: true });
    for (const sync of values) {
      const settings = { ...defaultSettings(), account: ["octo"], sync, tmb_files: "private" } as Settings;
      writeFileSync(configFilePath(tmbDir), configFileContents(settings));
      expect(readSettings(store)).toEqual(readBack(settings));
    }
  });

  test("a file with [sync] tables reads as its dotted twin does, and the next write turns the tables into dotted keys and keeps every value in use", () => {
    const top = ['review_mode = "strict"', 'account = "octo"', 'tmb_files = "private"'];
    const rest = ["[repo_defaults]", 'issue_remote = "upstream"', 'branching_strategy = "trunk"', "[repos.web]", 'base_branch = "main"', 'review_mode = "agile"'];
    const tables = ["[sync.issues]", 'state = "all"', 'filter = ["authored"]', "[sync.labels]", "[sync]", 'preset = "custom"', 'mentions_from = "members"', "enabled = false"];
    const dotted = ['sync.issues.state = "all"', 'sync.issues.filter = ["authored"]', "sync.labels = {}", 'sync.preset = "custom"', 'sync.mentions_from = "members"', "sync.enabled = false"];
    mkdirSync(tmbDir, { recursive: true });
    const read = (...lines: string[]): Settings => {
      writeFileSync(configFilePath(tmbDir), `${lines.join("\n")}\n`);
      return readSettings(store);
    };
    const written: string[] = [];
    for (const file of [[...top, ...tables, ...rest], [...top, ...dotted, ...rest]]) {
      const before = read(...file);
      expect(before.sync).toEqual({ enabled: false, preset: "custom", mentions_from: "members", issues: { state: "all", filter: ["authored"] }, labels: {} });
      writeSetting(store, HUMAN, "pr_merger", "planner");
      expect(readSettings(store)).toEqual(readBack({ ...before, pr_merger: "planner" }));
      written.push(configText());
    }
    expect(written[0]).toBe(written[1]!);
    expect(written[0]).not.toContain("[sync");
    expect(setLines(written[0]!)).toContain('sync.issues.filter = ["authored"]');
    expect(setLines(written[0]!)).toContain("sync.labels = {} # its keys: enabled, direction");
    expect(written[0]).not.toMatch(/review_mode|branching_strategy/);
  });

  test("the dashboard's Theme settings are one table after the hosts' tables, each key with its options, and read back", () => {
    const settings = { ...defaultSettings(), base_branch: "main", role_models: { codex: {} }, dashboard: { font: "geist", color_mode: "dark" }, issue_remote: "upstream" } as Settings;
    const text = configFileContents(settings);
    expect(text).toContain(
      '[role_models.codex]\n\n# Dashboard: its Theme settings\n[dashboard]\ncolor_mode = "dark" # auto | light | dark\nbackground = "static" # static | rain | aurora | stars\nfont = "geist" # jetbrains-mono | geist | system\ndocks = "shown" # hide | shown\nidentity = "shown" # shown | hidden\n\n# Repo defaults',
    );
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), text);
    expect(readSettings(store)).toEqual(readBack(settings));
  });

  test("a hand-edited dashboard value or key that is not allowed is refused at its line", () => {
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), '[dashboard]\nfont = "geist"\nbackground = "lava"\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(tmbDir)}:3: dashboard's background must be static, rain, aurora or stars, got "lava"`);
    writeFileSync(configFilePath(tmbDir), '[dashboard]\ncolour = "red"\n');
    expect(() => readSettings(store)).toThrow(`${configFilePath(tmbDir)}:2: dashboard takes color_mode, background, font, docks and identity, not colour`);
  });

  test("a file written whole reads back as the same settings", () => {
    const settings = { ...defaultSettings(), base_branch: "main", checks: ["bun test"], issue_remote: "upstream", pr_tests: { command: "bun test", report: "r.xml" }, repos: { web: { base_branch: "main", pr_tests: { panel: { command: "x", report: "y.xml" } } }, empty: { exempt: true } } } as Settings;
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), configFileContents(settings));
    expect(readSettings(store)).toEqual(readBack(settings));
  });

  test("an empty repos table is written as [repos] and reads back empty", () => {
    writeSetting(store, HUMAN, "repos", {});
    expect(configText()).toContain("# Repos\n[repos]\n");
    expect(readSettings(store).repos).toEqual({});
  });

  test("a transaction around writes that rolls back puts the file back with the rows", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const before = configText();
    expect(() =>
      store.transaction(() => {
        writeSetting(store, HUMAN, "base_branch", "release");
        writeSetting(store, HUMAN, "checks", ["bun test"]);
        throw new Error("a later answer is refused");
      }),
    ).toThrow("a later answer is refused");
    expect(configText()).toBe(before);
    expect(store.listSettingChanges()).toHaveLength(1);
  });

  test("a rolled-back first write removes the file it made", () => {
    expect(() =>
      store.transaction(() => {
        writeSetting(store, HUMAN, "base_branch", "main");
        throw new Error("refused");
      }),
    ).toThrow("refused");
    expect(existsSync(configFilePath(tmbDir))).toBe(false);
  });

  test("the write leaves no temp file behind", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeSetting(store, HUMAN, "base_branch", "develop");
    expect(readdirSync(tmbDir).filter((name) => name.startsWith("config.toml"))).toEqual(["config.toml"]);
  });
});

describe("the comment of each key", () => {
  // Texts a comment could be confused with, or that a wrong escape would change.
  const HARD = 'a # b "c" \\ d\n\t# é ünï 漢字 🐛 \\"#';
  /** Every setting and every repo policy field set, the texts and names hard ones where any text is taken. */
  const everySetting = (text: string): Settings =>
    ({
      pr_merger: "planner",
      base_branch: text,
      checks: [text, "bun test"],
      shared_folders: ["node_modules"],
      account: ["octo", "ann"],
      wake_from: ["octo"],
      attribution: false,
      sync: {
        preset: "custom",
        mentions_from: "members",
        issues: { enabled: true, direction: "bidirectional", push: ["fields"], state: "all", filter: ["assigned"] },
        pull_requests: { enabled: true, direction: "pull", state: "open", filter: [] },
        labels: { enabled: true, direction: "pull" },
        milestones: { enabled: false, direction: "pull" },
        releases: { enabled: false, direction: "pull" },
      },
      tmb_files: "shared",
      host_roles: { "claude-code": "planner", codex: "reviewer" },
      role_hosts: { worker: "codex", reviewer: "claude-code" },
      quota_balancer: { enabled: true },
      role_models: { "claude-code": { worker: { model: "m # 1", effort: "high" } }, codex: { worker: { model: "m2" } } },
      dashboard: { color_mode: "dark", background: "rain", font: "geist", docks: "shown", identity: "hidden" },
      graph_resolution: "name-based",
      issue_remote: "octo/shop",
      pr_tests: { command: text, report: "r.xml", deep: { command: text, report: "d.xml" }, panel: { command: text, report: "p.xml" } },
      labels: { groups: { area: { at_most: 1, labels: { "area/web": text, "area/api": "The API." } } }, other: { [text]: text } },
      types: { Bug: text, [text]: "Hard." },
      fields: { Priority: ["High", text], [text]: [] },
      required: { labels: ["area"], type: true },
      repos: {
        web: { base_branch: text, checks: [text], shared_folders: [], graph_resolution: "type-based", issue_remote: "upstream", pr_tests: { command: text, report: "r.xml" }, labels: "remote", types: { Bug: text }, fields: "remote", required: { type: true }, account: ["octo", "octo-work"], attribution: true, pr_merger: "human", sync: { enabled: true, preset: "custom", mentions_from: "anyone", issues: { enabled: true, filter: ["assigned"], state: "all", direction: "bidirectional", push: ["fields"] }, labels: {}, releases: { enabled: true } } },
        api: { exempt: true },
        docs: { git: false },
      },
    }) as Settings;
  const ROLE_MODELS = "# each role: model, effort, range, server or billing";
  const keyed = (line: string): boolean => /^[^#[]/.test(line);
  /** The setting or dotted key a line belongs to: a map's lines share the map's. */
  const owner = (line: string): string => {
    const [first, ...rest] = line.split(" = ")[0]!.split(".");
    return ["sync", "pr_tests"].includes(first!) ? [first, ...rest].join(".") : first!;
  };

  test("every key has one, behind its value when the line is at most 80 characters, else above; a map has one above its first line", () => {
    const lines = configFileContents(everySetting("main")).split("\n");
    expect(lines.filter((line) => line.includes("a list of") && !line.startsWith("account"))).toEqual([]);
    let table = "";
    lines.forEach((line, at) => {
      if (line.startsWith("[")) table = line;
      if (!keyed(line)) return;
      if (table.startsWith("[role_models.")) return expect(lines).toContain(ROLE_MODELS);
      const before = lines[at - 1]!;
      const behind = line.includes(" # ");
      if (behind) return expect([...line].length).toBeLessThanOrEqual(80);
      // Above, or above the first line of the same map.
      let first = at;
      while (keyed(lines[first - 1]!) && owner(lines[first - 1]!) === owner(line)) first--;
      const above = lines[first - 1]!;
      expect(above).toMatch(/^# [^A-Z]/);
      const oneLine = first === at && !(lines[at + 1] !== undefined && keyed(lines[at + 1]!) && owner(lines[at + 1]!) === owner(line));
      if (oneLine) expect([...`${line} ${before}`].length).toBeGreaterThan(80);
    });
    expect(lines.filter((line) => line === ROLE_MODELS)).toHaveLength(1);
    expect(lines).toContain('sync.issues.direction = "bidirectional" # pull | bidirectional');
    expect(lines).toContain('sync.labels.direction = "pull" # pull');
    expect(lines).toContain('sync.issues.push = ["fields"] # fields | issues | notes | decisions');
    expect(lines.join("\n")).toContain("\n# assigned | authored | commented | mentioned | review-requested | team-mentioned\nsync.pull_requests.filter = []\n");
    expect(lines.join("\n")).toContain('\n# each host: planner | reviewer\nhost_roles.claude-code = "planner"\nhost_roles.codex = "reviewer"\n');
    expect(lines.join("\n")).toContain("\n[repos.api]\nexempt = true # true\n\n[repos.docs]\ngit = false # false\n");
  });

  test("graph_resolution is written with no comment when code-graph does not load, and every other key keeps its own", () => {
    const engine = path.resolve(import.meta.dir, "../../../../src/engine");
    const script = `
      const { codeGraphLoadFailure } = await import(${JSON.stringify(path.join(engine, "graph/index.ts"))});
      const { configFileContents } = await import(${JSON.stringify(path.join(engine, "workspace/config-layout.ts"))});
      const text = configFileContents({ pr_merger: "human", graph_resolution: "type-based", repos: { web: { base_branch: "main", graph_resolution: "name-based" } } });
      console.log(JSON.stringify({ failed: codeGraphLoadFailure !== null, text }));`;
    const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", env: { ...process.env, CODE_GRAPH_ADDON: path.join(projectDir, "no-such-addon.node") } });
    expect(child.stderr).toBe("");
    const { failed, text } = JSON.parse(child.stdout) as { failed: boolean; text: string };
    expect(failed).toBe(true);
    expect(text).toContain('\npr_merger = "human" # human | planner\n');
    expect(text).toContain('\n[repo_defaults]\ngraph_resolution = "type-based"\n');
    expect(text).toContain('\n[repos.web]\nbase_branch = "main" # a branch name\ngraph_resolution = "name-based"\n');
  });

  test("a line of 80 characters takes it behind and one of 81 above, characters outside ASCII and the BMP counted once", () => {
    const frame = 'base_branch = "" # a branch name'.length;
    for (const char of ["x", "é", "漢", "🐛"]) {
      const fits = char.repeat(80 - frame);
      expect(configFileContents({ base_branch: fits })).toContain(`\nbase_branch = "${fits}" # a branch name\n`);
      expect(configFileContents({ base_branch: fits + char })).toContain(`\n# a branch name\nbase_branch = "${fits}${char}"\n`);
    }
  });

  test("an empty map keeps a comment and reads back empty", () => {
    const text = configFileContents({ role_models: {}, host_roles: {}, sync: {} });
    expect(text).toContain("\n# its keys: enabled, preset, mentions_from, issues, pull_requests, labels, milestones, releases\nsync = {}\n");
    expect(text).toContain("\nhost_roles = {} # each host: planner | reviewer\n");
    expect(text).toContain("\nrole_models = {} # each role: model, effort, range, server or billing\n");
    expect(text).not.toMatch(/^# (sync|host_roles|role_models)/m);
    expect(Bun.TOML.parse(text)).toMatchObject({ sync: {}, host_roles: {}, role_models: {} });
  });

  test("every setting reads back equal with #, quotes, backslashes, line breaks and non-ASCII in its texts, and writing the file again changes nothing", () => {
    for (const text of ["main", "#", '"', "\\", "# x", 'x" # y', "é #", HARD]) {
      const settings = everySetting(text);
      const { graph_resolution, issue_remote, pr_tests, labels, types, fields, required, ...top } = settings;
      expect(Bun.TOML.parse(configFileContents(settings))).toEqual({ ...top, repo_defaults: { graph_resolution, issue_remote, pr_tests, labels, types, fields, required } } as object);
      writeConfigFile(tmbDir, settings);
      const written = configText();
      const read = readSettings(store);
      expect(read).toEqual(settings);
      writeConfigFile(tmbDir, read);
      expect(configText()).toBe(written);
    }
  });
});

describe("a setting left unset", () => {
  /** A value a user could give each setting the file comments out. */
  const VALID: Partial<Settings> = {
    base_branch: "main",
    checks: ["bun test"],
    shared_folders: ["node_modules"],
    account: ["octo"],
    host_roles: { codex: "planner" },
    role_models: { codex: { worker: { model: "session" } } },
    issue_remote: "upstream",
    labels: "remote",
    types: "remote",
    fields: "remote",
    required: { type: true },
  };
  const read = (text: string): Settings => {
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), text);
    return readProjectSettings(projectDir);
  };
  const inline = (value: unknown): string => (typeof value === "object" && value !== null && !Array.isArray(value) ? `{ ${Object.entries(value).map(([key, inner]) => `${key} = ${inline(inner)}`).join(", ")} }` : JSON.stringify(value));
  const EMPTY = configFileContents({});

  test("is in the file, written with its default or commented out as not set, and each commented-out one reads as null", () => {
    expect(read(EMPTY)).toEqual({ ...defaultSettings(), ...WRITTEN_DEFAULTS });
    expect(EMPTY).not.toContain("quota_balancer");
    for (const name of SETTING_NAMES.filter((key) => key !== "quota_balancer")) expect(EMPTY).toMatch(new RegExp(`^(?:# )?\\[?${name}(?:[.\\]]| = )`, "m"));
    for (const name of Object.keys(WRITTEN_DEFAULTS)) expect(EMPTY).not.toMatch(new RegExp(`^# ${name} = `, "m"));
    expect(readSettings(store)).toEqual({ ...defaultSettings(), ...WRITTEN_DEFAULTS });
  });

  test.each(Object.keys(VALID) as (keyof typeof VALID)[])("%s, uncommented with a valid value, is read", (name) => {
    const line = new RegExp(`^# (${name} = ).*$`, "m");
    expect(EMPTY).toMatch(line);
    expect(read(EMPTY.replace(line, (_, key: string) => `${key}${inline(VALID[name])}`))[name]).toEqual(VALID[name]!);
  });

  test("pr_tests and a repo, uncommented with valid values, are read", () => {
    const tests = EMPTY.replace('# pr_tests.command = ""', 'pr_tests.command = "bun test"').replace('# pr_tests.report = ""', 'pr_tests.report = "r.xml"').replace('# pr_tests.retry = ""', 'pr_tests.retry = "bun test {files}"');
    expect(read(tests).pr_tests).toEqual({ command: "bun test", report: "r.xml", retry: "bun test {files}" });
    expect(read(EMPTY.replace("# [repos.<name>]", '[repos.web]\nbase_branch = "main"')).repos).toEqual({ web: { base_branch: "main" } });
  });

  test("each key of sync, uncommented as it stands, is read with the value in force, unset or set in part", () => {
    for (const settings of [{ account: ["octo"] }, { account: ["octo"], sync: { enabled: true, issues: { state: "all" } } }] as Partial<Settings>[]) {
      const text = configFileContents(settings);
      const keys = [...text.matchAll(/^# (sync\.\S+) = /gm)].map((match) => match[1]!);
      expect(keys.length).toBeGreaterThan(15);
      for (const key of keys) {
        const read_ = read(text.replace(`# ${key} = `, `${key} = `)).sync as Record<string, unknown>;
        const [, first, second] = key.split(".");
        const value = second === undefined ? read_[first!] : (read_[first!] as Record<string, unknown>)[second];
        expect(value).toBeDefined();
        expect(text).toContain(`# ${key} = ${inline(value)}`);
      }
    }
  });

  test("a repo's own table shows only what it sets, also after a later write", () => {
    writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", sync: { issues: { state: "all" } } } });
    writeSetting(store, HUMAN, "account", ["octo"]);
    expect(configText()).toEndWith('\n# Repos\n[repos.web]\nbase_branch = "main" # a branch name\n\n# The preset never changes the keys in this group.\nsync.issues.state = "all" # open | closed | all\n');
  });

  test("taken back out, it is written with its default or as a comment again", () => {
    writeSetting(store, HUMAN, "pr_merger", "planner");
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    unsetSetting(store, HUMAN, "pr_merger");
    unsetSetting(store, HUMAN, "checks");
    expect(configText()).toBe(EMPTY);
  });
});

describe("the dropped table of BoToB's switches", () => {
  const edit = (text: string): void => writeFileSync(configFilePath(tmbDir), text);
  const TABLES = [
    "[botob]\n",
    "[botob]\nenabled = false\ndeliver_requests = true\n",
    '[botob]\nenabled = "no"\ndeliver_requests = 3\n',
    "botob = false\n",
    'botob = "off"\n',
  ];

  test.each(TABLES)("%j opens and reads as if it was not there", (table) => {
    edit("");
    const without = [readSettings(store), readProjectSettings(projectDir)];
    edit(table);
    expect([readSettings(store), readProjectSettings(projectDir)]).toEqual(without);
  });

  test("doctor does not take it for a key nobody knows", () => {
    expect([isKnownKey("botob"), isKnownKey("botobs")]).toEqual([true, false]);
  });

  test.each(TABLES)("%j goes at the next write, and the file then says nothing of it", (table) => {
    edit(table);
    writeSetting(store, HUMAN, "base_branch", "main");
    const written = configText();
    expect(written.toLowerCase()).not.toContain("botob");
    rmSync(configFilePath(tmbDir));
    writeSetting(store, HUMAN, "base_branch", "main");
    expect(written).toBe(configText());
  });

  test("any other unknown setting is refused beside it, and so is botob where it never was a setting", () => {
    for (const [text, named] of [
      ["[botob]\nenabled = true\n\n[botobs]\nenabled = true\n", "botobs"],
      ["[repo_defaults.botob]\nenabled = true\n", "botob"],
      ['[repos.web]\nbase_branch = "main"\nbotob = { enabled = true }\n', "botob"],
    ] as const) {
      edit(text);
      expect(() => readSettings(store)).toThrow(named);
    }
  });

  test("a stored value of a record from before the config file is not read, and not moved into the file", () => {
    store.recordSettingChange(HUMAN, { key: "botob", oldValue: null, newValue: '{"enabled":false}' });
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: '"main"' });
    expect(readSettings(store)).not.toHaveProperty("botob");
    writeSetting(store, HUMAN, "account", ["octo"]);
    expect(configText()).toContain('base_branch = "main"');
    expect(configText()).not.toContain("botob");
  });
});

describe("completing the file of an earlier tmb", () => {
  const OLD = `${CONFIG_FILE_HEADER}\nreview_mode = "strict" # mine\n\n# Workflow\nbase_branch = "main" # a branch name\n\n# Remote\nsync.preset = "ignore"\n\n[dashboard]\nfont = "geist"\n\n[repo_defaults]\nbranching_strategy = "trunk"\n\n[repos.web]\nbase_branch = "main"\nreview_mode = "agile"\n`;

  test("adds every line it lacks, changes no value, drops the retired keys and records nothing", () => {
    writeFileSync(configFilePath(tmbDir), OLD);
    const before = readSettings(store);
    expect(completeConfigFile(store)).toBe(true);
    expect(readSettings(store)).toEqual(readBack(before));
    expect(store.listSettingChanges()).toEqual([]);
    expect(configText()).not.toMatch(/review_mode|branching_strategy|mine/);
    expect(Bun.TOML.parse(configText())).toMatchObject({ repos: { web: { base_branch: "main" } } });
  });

  test("writes nothing when no line is missing, whatever else a hand edit changed", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const edited = `${configText().replace('base_branch = "main" # a branch name', "base_branch='main'")}# the user's note\n`;
    writeFileSync(configFilePath(tmbDir), edited);
    expect(completeConfigFile(store)).toBe(false);
    expect(configText()).toBe(edited);
  });

  test.each(["# checks = [] # not set: commands run at each task's close\n", 'pr_merger = "human" # human | planner\n', 'docks = "shown" # hide | shown\n', "# sync.enabled = true # not set: true | false\n", "# [repos.<name>]\n"])("a file that lacks only %j gets it back", (line) => {
    writeSetting(store, HUMAN, "base_branch", "main");
    const whole = configText();
    expect(whole).toContain(line);
    writeFileSync(configFilePath(tmbDir), whole.replace(line, ""));
    expect(completeConfigFile(store)).toBe(true);
    expect(configText()).toBe(whole);
  });
});

describe("an existing project's settings move into the file once", () => {
  test("a read takes the newest rows and writes no file; the first write writes the file from them plus its own value", () => {
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: '"main"' });
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: '"main"', newValue: '"develop"' });
    store.recordSettingChange(HUMAN, { key: "repos", oldValue: null, newValue: JSON.stringify({ "apps/web": { base_branch: "main", checks: ["bun test"] } }) });

    const settings = readSettings(store);
    expect(settings.base_branch).toBe("develop");
    expect(settings.repos).toEqual({ "apps/web": { base_branch: "main", checks: ["bun test"] } });
    expect(existsSync(configFilePath(tmbDir))).toBe(false);

    writeSetting(store, HUMAN, "checks", ["bun test"]);
    expect(configText()).toContain('\nbase_branch = "develop" # a branch name\nchecks = ["bun test"] # commands run at each task\'s close\n');
    expect(configText()).toEndWith('\n# Repos\n[repos."apps/web"]\nbase_branch = "main" # a branch name\nchecks = ["bun test"] # commands run at each task\'s close\n');
    expect(store.listSettingChanges()).toHaveLength(4);
  });

  test("after that, the rows are never read", () => {
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: null, newValue: '"main"' });
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    store.recordSettingChange(HUMAN, { key: "base_branch", oldValue: '"main"', newValue: '"develop"' });
    expect(readSettings(store).base_branch).toBe("main");
  });
});

describe("a file that does not parse", () => {
  test("is refused, naming the file and the line, with no fallback to the record", () => {
    writeSetting(store, HUMAN, "base_branch", "main");
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\nbase_branch = "main"\nchecks = = ["x"]\n`);
    let refused: unknown;
    try {
      readSettings(store);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(SettingError);
    expect((refused as Error).message).toContain(configFilePath(tmbDir));
    expect((refused as Error).message).toContain("line 3");
    expect(() => readProjectSettings(projectDir)).toThrow(/config\.toml does not parse as TOML at line 3/);
    expect(() => writeSetting(store, HUMAN, "base_branch", "develop")).toThrow(SettingError);
  });

  test("a later fix to the file is read again", () => {
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), "base_branch = \n");
    expect(() => readSettings(store)).toThrow(/line 1/);
    writeFileSync(configFilePath(tmbDir), 'base_branch = "main"\n');
    expect(readSettings(store).base_branch).toBe("main");
  });
});

describe("a key pasted into the file by mistake (trustmybot/tmb#838)", () => {
  const KEY = "sk-made-up-0000";
  const refusalOf = (text: string): string => {
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), text);
    try {
      readSettings(store);
    } catch (error) {
      expect(error).toBeInstanceOf(SettingError);
      expect(JSON.stringify((error as SettingError).keyPath)).not.toContain(KEY);
      return (error as Error).message;
    }
    throw new Error(`the read was not refused: ${text}`);
  };

  test.each([
    [`role_hosts.worker = ${KEY}`, "a text must be in quotes"],
    [`role_hosts.worker = "${KEY}`, "Unterminated string; newlines must be escaped in basic strings"],
    [`role_hosts.worker = [${KEY}]`, "a text must be in quotes"],
    [KEY, "Expected '=' after a key"],
    [`${KEY} x`, "Expected '=' after a key"],
    [`[[${KEY}`, "Expected ']]' to close an array-of-tables header"],
    [`= ${KEY}`, "Expected a key"],
    [`role_hosts.worker = "\\q${KEY}"`, "Invalid escape sequence"],
    [`role_hosts.worker = "api" ${KEY}`, "Expected a newline or end of file after a key/value pair"],
    [`"${KEY}" = 1\n"${KEY}" = 2`, "Cannot redefine a key the file already sets"],
    [`[${KEY}]\n[${KEY}]`, "Cannot redefine a table the file already sets"],
    [`role_hosts.worker = """\n${KEY}\n`, "Unterminated string"],
  ])("a file that does not parse at %j says the line and the cause, not the text", (lines, reason) => {
    const message = refusalOf(`base_branch = "main"\n${lines}\n`);
    expect(message).not.toContain(KEY);
    expect(message).toMatch(/ does not parse as TOML at line \d+: /);
    expect(message).toContain(`: ${reason}; fix that line`);
  });

  test("a key where repos or a repo's policy should be a table is refused at its line, not shown (trustmybot/tmb#1048)", () => {
    for (const value of [`"${KEY}"`, `["${KEY}"]`]) {
      const repos = refusalOf(`base_branch = "main"\nrepos = ${value}\n`);
      expect(repos).toContain(":2: ");
      const policy = refusalOf(`[repos]\nweb = ${value}\n`);
      expect(policy).toContain(":2: the repo web's policy ");
      expect(repos + policy).not.toContain(KEY);
    }
  });

});

describe("a hand edit a write would refuse", () => {
  // The file's lines after the header, which is line 1.
  const handEdit = (...lines: string[]): void => {
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\n${lines.join("\n")}\n`);
  };
  const refusal = (): SettingError => {
    try {
      readSettings(store);
    } catch (error) {
      expect(error).toBeInstanceOf(SettingError);
      expect(() => readProjectSettings(projectDir)).toThrow((error as Error).message);
      return error as SettingError;
    }
    throw new Error("the read was not refused");
  };
  const file = (): string => configFilePath(tmbDir);

  test("a retired host line still loads, and its host counts as set up in the planner role when host_roles lacks it", () => {
    handEdit('base_branch = "main"', 'host = "claude-code"');
    expect(readSettings(store).host_roles).toEqual({ "claude-code": "planner" });
    expect(readProjectSettings(projectDir).host_roles).toEqual({ "claude-code": "planner" });
  });

  test("a retired host line beside host_roles keeps its role, lists the legacy host first and adds the others", () => {
    handEdit('base_branch = "main"', 'host = "claude-code"\n[host_roles]\ncodex = "planner"\nclaude-code = "reviewer"');
    expect(Object.entries(readSettings(store).host_roles!)).toEqual([["claude-code", "reviewer"], ["codex", "planner"]]);
  });

  test("a retired host line that is empty is refused, naming its line", () => {
    handEdit('base_branch = "main"', 'host = ""');
    expect(refusal().message).toContain(":3: host must be");
  });

  test("a write for another reason drops the retired host line once the host is in host_roles", () => {
    handEdit('base_branch = "main"', 'host = "claude-code"');
    expect(configText()).toContain('host = "claude-code"');
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    expect(configText()).not.toContain('host = ');
    expect(configText()).toContain('claude-code = "planner"');
    expect(readSettings(store).host_roles).toEqual({ "claude-code": "planner" });
  });

  test("an unknown key is refused, naming the file, its line and the known keys", () => {
    handEdit('base_branch = "main"', 'reveiw_mode = "agile"');
    expect(refusal().message).toBe(`${file()}:3: unknown setting "reveiw_mode"; the settings are ${SETTING_NAMES.join(", ")}`);
  });

  test("a value of the wrong type is refused", () => {
    handEdit('base_branch = "main"', 'checks = "bun test"');
    expect(refusal().message).toBe(`${file()}:3: checks must be a list of commands, got "bun test"`);
  });

  test("a bad dotted sync key is refused at its own line, as a key in a table is", () => {
    handEdit('account = "octo"', 'sync.issues.state = "all"', 'sync.issues.filter = ["nobody"]');
    expect(refusal().message).toBe(`${file()}:4: sync.issues.filter takes a list of assigned, authored, commented, mentioned and team-mentioned, got "nobody"`);
    handEdit('sync.issues.state = "all"', 'sync.issues.filter = ["assigned"]');
    expect(refusal().message).toStartWith(`${file()}:3: sync.issues.filter needs the account setting`);
    handEdit('sync.preset = "ignore"', "sync.issues.colour = 1");
    expect(refusal().message).toStartWith(`${file()}:3: sync.issues takes enabled, filter, state, direction and push, not colour`);
    handEdit('sync.preset = "ignore"', "sync.wikis.enabled = true");
    expect(refusal().message).toMatch(/config\.toml:3: sync takes .*, not wikis$/);
  });

  test("a table added by hand under the dotted keys tmb wrote is refused, naming the table's line", () => {
    for (const [sync, table] of [[{ issues: { state: "all" } }, "[sync.issues]"], [{ preset: "ignore" }, "[sync]"], [{ labels: {} }, "[sync.labels]"], [{}, "[sync.issues]"]] as const) {
      const text = configFileContents({ ...defaultSettings(), sync, tmb_files: "private" } as Settings);
      mkdirSync(tmbDir, { recursive: true });
      writeFileSync(configFilePath(tmbDir), `${text}\n${table}\nenabled = true\n`);
      const line = text.split("\n").length + 1;
      expect(refusal().message).toStartWith(`${file()} does not parse as TOML at line ${line}: Cannot `);
    }
  });

  test("a blank text is refused", () => {
    handEdit('base_branch = "  "');
    expect(refusal().message).toBe(`${file()}:2: base branch must be a non-empty text, got "  "`);
  });

  test("a value not allowed is refused", () => {
    handEdit('base_branch = "main"', 'checks = ["bun test"]', "", 'pr_merger = "nobody"');
    expect(refusal().message).toBe(`${file()}:5: pr_merger must be human or planner, got "nobody"`);
  });

  test("a bad repos policy field is refused at the field's own dotted line", () => {
    handEdit('repos.api.base_branch = "main"', 'repos."apps/web".base_branch = "main"', 'repos."apps/web".checks = "bun test"');
    const error = refusal();
    expect(error.message).toBe(`${file()}:4: checks must be a list of commands, got "bun test"`);
    expect(error.keyPath).toEqual(["repos", "apps/web", "checks"]);
  });

  test("a field a repo's policy does not take is refused at its line, under a table header too", () => {
    handEdit('[repos."apps/web"]', 'base_branch = "main"', "# a comment", 'chekcs = ["bun test"]');
    expect(refusal().message).toMatch(new RegExp(`^${file().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:5: the repo apps/web's policy takes base_branch, .* not chekcs$`));
  });

  test("a repo without a base branch is named at the first line of the repo", () => {
    handEdit('base_branch = "main"', 'repos."apps/web".checks = ["bun test"]');
    expect(refusal().message).toBe(`${file()}:3: the repo apps/web needs a base_branch, or exempt: true`);
  });

  test("the first bad key in the file's order is the one named, and nothing reads past it", () => {
    handEdit('pr_merger = "nobody"', "checks = 1");
    expect(refusal().message).toStartWith(`${file()}:2: pr_merger`);
    expect(() => writeSetting(store, HUMAN, "base_branch", "main")).toThrow(SettingError);
  });

  test("a hand-edited labels list that breaks the list's rules is no refusal: it reads as the default list", () => {
    handEdit('base_branch = "main"', 'labels.groups.Bad.labels."x" = ""');
    const settings = readSettings(store);
    expect(settings.base_branch).toBe("main");
    const inForce = labelListInForce(settings);
    expect(inForce.default).toBe(true);
    expect(inForce.list).toEqual(DEFAULT_LABEL_LIST);
    expect(inForce.problem).toContain("Bad");
  });

  test("legacy values read as before: issue_sync on as all, the resolution strategy's old key and values", () => {
    handEdit('issue_sync = "on"', 'graph_links = "built-in"', 'repos.api.base_branch = "main"', 'repos.api.graph_links = "language-tool"');
    const settings = readSettings(store);
    expect(settings.sync).toEqual({ issues: { state: "all" } });
    expect(settings.graph_resolution).toBe("name-based");
    expect(settings.repos).toEqual({ api: { base_branch: "main", graph_resolution: "type-based" } });
  });

  test("a bad value under the resolution strategy's old key is named at that key's line", () => {
    handEdit('base_branch = "main"', 'graph_links = "guess"');
    expect(refusal().message).toBe(`${file()}:3: graph resolution must be name-based or type-based, got "guess"`);
  });

  test("repo defaults under [repo_defaults] read as the settings, and an old file's top-level keys still read", () => {
    handEdit('base_branch = "main"', "[repo_defaults]", 'graph_resolution = "type-based"', 'issue_remote = "upstream"', "pr_tests.command = \"bun test\"", 'pr_tests.report = "r.xml"');
    const settings = readSettings(store);
    expect([settings.graph_resolution, settings.issue_remote, settings.pr_tests]).toEqual(["type-based", "upstream", { command: "bun test", report: "r.xml" }]);
    handEdit('issue_remote = "origin"');
    expect(readSettings(store).issue_remote).toBe("origin");
  });

  test("a key set both at the top level and under [repo_defaults] reads from the table, in either order", () => {
    const table = ["[repo_defaults]", 'issue_remote = "table"', 'labels.groups.area.labels."area/table" = "T"'];
    const top = ['issue_remote = "top"', 'labels.groups.area.labels."area/top" = "T"'];
    const laterTop = ["[labels.groups.area.labels]", '"area/top" = "T"'];
    for (const lines of [[...top, ...table], [...table, ...laterTop]]) {
      handEdit(...lines);
      expect(readSettings(store).labels).toEqual({ groups: { area: { labels: { "area/table": "T" } } } });
      expect(readSettings(store).issue_remote).toBe("table");
    }
  });

  test("the next write moves an old file's top-level defaults under [repo_defaults]", () => {
    handEdit('base_branch = "main"', 'graph_resolution = "name-based"');
    writeSetting(store, HUMAN, "checks", ["bun test"]);
    expect(configText()).toContain('[repo_defaults]\ngraph_resolution = "name-based" # name-based | type-based\n');
    expect(configText().split("\n").filter((line) => line.startsWith("graph_resolution"))).toHaveLength(1);
  });

  test("a bad value under [repo_defaults] is named at its own line", () => {
    handEdit('base_branch = "main"', "[repo_defaults]", 'graph_resolution = "guess"');
    expect(refusal().message).toBe(`${file()}:4: graph resolution must be name-based or type-based, got "guess"`);
  });

  test("a key [repo_defaults] does not take is refused at its line", () => {
    handEdit("[repo_defaults]", 'checks = ["x"]');
    expect(refusal().message).toBe(`${file()}:3: repo_defaults takes graph_resolution, issue_remote, pr_tests, labels, types, fields, required, not checks`);
  });

  test("a valid file written by tmb reads back as written", () => {
    writeSetting(store, HUMAN, "repos", { "apps/web": { base_branch: "main", checks: ["bun test"] }, api: { exempt: true } });
    writeSetting(store, HUMAN, "role_models", { "host-a": { worker: { model: "opus", effort: "high" } } });
    expect(readSettings(store).repos).toEqual({ api: { exempt: true }, "apps/web": { base_branch: "main", checks: ["bun test"] } });
  });
});

describe("role_models, one table per host", () => {
  const OLD_FORM = 'role_models.worker = { model = "m-old", effort = "low" }\nrole_models.reviewer = { model = "m-rev" }\n';

  beforeEach(() => {
    const claimant = oldRoleModelsHost();
    if (claimant !== null) setHostModelRulesForTest(claimant, { ...modelRulesOf(claimant), readsOldRoleModels: false });
  });

  test("a file whose role_models maps roles straight to pairs reads as the map of the host that claimed it, and the next write moves it under that host's table", () => {
    setHostModelRulesForTest("host-old", { readsOldRoleModels: true });
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\n${OLD_FORM}base_branch = "main"\n`);
    expect(readSettings(store).role_models).toEqual({ "host-old": { worker: { model: "m-old", effort: "low" }, reviewer: { model: "m-rev" } } });
    expect(writeSetting(store, HUMAN, "checks", ["bun test"])).toBe(true);
    const text = configText();
    expect(text).toContain('[role_models.host-old]\nworker = { model = "m-old", effort = "low" }\nreviewer = { model = "m-rev" }\n');
    expect(text).not.toContain("role_models.worker");
    expect(readSettings(store).role_models).toEqual({ "host-old": { worker: { model: "m-old", effort: "low" }, reviewer: { model: "m-rev" } } });
    expect(readSettings(store).base_branch).toBe("main");
  });

  test("an old role-to-pair map beside a host's own table keeps the table's pair for a role both name", () => {
    setHostModelRulesForTest("host-old", { readsOldRoleModels: true });
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\nrole_models.worker = { model = "m-old" }\nrole_models.reviewer = { model = "m-rev" }\nrole_models.host-other.worker = { model = "m-other" }\nrole_models.host-old.worker = { model = "m-new" }\n`);
    expect(readSettings(store).role_models).toEqual({ "host-old": { worker: { model: "m-new" }, reviewer: { model: "m-rev" } }, "host-other": { worker: { model: "m-other" } } });
  });

  test("an old role-to-pair map is refused, naming the roles, while no host claims it", () => {
    mkdirSync(tmbDir, { recursive: true });
    writeFileSync(configFilePath(tmbDir), `${CONFIG_FILE_HEADER}\n${OLD_FORM}`);
    expect(() => readSettings(store)).toThrow(/role_models maps roles straight to pairs.*worker, reviewer/);
  });

  test("reads existing full IDs, local servers and session models without rewriting the file", () => {
    setHostModelRulesForTest("host-listed", { knownModels: ["gpt-6.2-sol"], takesServer: true });
    mkdirSync(tmbDir, { recursive: true });
    const text = [CONFIG_FILE_HEADER, "[role_models.host-listed]", 'reviewer = { model = "session" }', 'worker = { model = "gpt-6.3-astra", effort = "low" }', 'designer = { model = "qwen3:8b", server = "http://127.0.0.1:11434" }', ""].join("\n");
    writeFileSync(configFilePath(tmbDir), text);
    expect(readSettings(store).role_models).toEqual({
      "host-listed": {
        reviewer: { model: "session" },
        worker: { model: "gpt-6.3-astra", effort: "low" },
        designer: { model: "qwen3:8b", server: "http://127.0.0.1:11434" },
      },
    });
    expect(configText()).toBe(text);
  });

  test("reports a malformed range at the role's TOML line", () => {
    mkdirSync(tmbDir, { recursive: true });
    const lines = [CONFIG_FILE_HEADER, "[role_models.host-listed]", 'reviewer = { model = "session" }', 'worker = { model = "opus", range = [{ model = "opus-5" }, { model = "fable" }] }', ""];
    writeFileSync(configFilePath(tmbDir), lines.join("\n"));
    expect(() => readSettings(store)).toThrow(`${configFilePath(tmbDir)}:4: the role worker's range's minimum's model must be a family keyword with no version`);
  });
});

describe("TOML key lines", () => {
  test("names each key's line: plain, dotted, quoted, under a header, and the tables they pass through", () => {
    const lineOf = tomlKeyLines(['# header', 'base_branch = "main" # note', "checks = [", '  "a = b",', '  """x', 'y = z""",', "]", 'repos."apps/web".checks = []', "[role_models.'my-role']", 'model = "opus"', ""].join("\n"));
    expect(lineOf(["base_branch"])).toBe(2);
    expect(lineOf(["checks"])).toBe(3);
    expect(lineOf(["y"])).toBeNull();
    expect(lineOf(["repos"])).toBe(8);
    expect(lineOf(["repos", "apps/web", "checks"])).toBe(8);
    expect(lineOf(["role_models", "my-role"])).toBe(9);
    expect(lineOf(["role_models", "my-role", "model"])).toBe(10);
    expect(lineOf(["nowhere"])).toBeNull();
  });

  test("a key in an inline table has no line of its own", () => {
    const lineOf = tomlKeyLines('repos = { api = { exempt = true } }\n');
    expect(lineOf(["repos"])).toBe(1);
    expect(lineOf(["repos", "api"])).toBeNull();
  });
});

describe("TOML", () => {
  const roundTrip = (table: TomlTable): unknown => Bun.TOML.parse(emitToml(table));

  test("every shape tmb's settings take round-trips through the emitter and Bun's parser", () => {
    const settings: Settings = {
      host_roles: { "claude-code": "planner", "other host": "reviewer" },
      role_hosts: { worker: "other host" },
      quota_balancer: { enabled: false },
      base_branch: "release/1.0",
      checks: ["bun run lint", 'echo "quoted" \\ back', "tab\there", "line\nbreak", "ünïcode", "del\x7f", ""],
      shared_folders: [],
      graph_resolution: "type-based",
      repos: {
        "apps/web": { base_branch: "main", checks: ["bun test"], shared_folders: ["node_modules"], graph_resolution: "name-based", issue_remote: "octo/shop", types: { "Tech Debt": "Old." }, fields: { "Start date": [] }, required: { labels: ["theme"], type: false } },
        api: { exempt: true },
        "docs folder": { git: false },
        "empty.policy": {},
      },
      sync: { issues: { enabled: true, direction: "bidirectional", push: ["fields"], state: "closed", filter: ["assigned"] }, pull_requests: { filter: ["assigned", "review-requested"] }, labels: { enabled: false }, milestones: {} },
      role_models: { "claude-code": { worker: { model: "opus", effort: "high", range: [{ model: "haiku" }, { model: "opus", effort: "high" }] }, "my-role": { model: "session" } }, codex: {} },
      labels: {
        groups: {
          status: { at_most: 1, labels: { "status/triage": "Not triaged yet." } },
          area: { labels: {} },
          "big-group": { at_most: 12, labels: { "big-group/a.b_c": 'quoted "text" \\ and ünïcode' } },
        },
        mapping: { "Bug Report": "status/triage", "needs/triage": "status/triage" },
      },
      account: ["octo-cat"],
      wake_from: ["octo-cat"],
      attribution: false,
      issue_remote: "upstream",
      pr_merger: "planner",
      tmb_files: "shared",
      pr_tests: { command: "bun test --reporter=junit --reporter-outfile=.tmb-pr-tests.xml", report: ".tmb-pr-tests.xml" },
      types: { Bug: "Broken." },
      fields: { Priority: ["High", "Low"], "Start date": [] },
      required: { assignees: true, fields: ["Priority"] },
      dashboard: { color_mode: "dark", background: "aurora", font: "geist", docks: "shown", identity: "hidden" },
    };
    const table = settings as unknown as TomlTable;
    expect(roundTrip(table)).toEqual(table);
    for (const name of SETTING_NAMES) expect(roundTrip({ [name]: table[name]! })).toEqual({ [name]: table[name]! });
  });

  test("empty tables round-trip", () => {
    expect(roundTrip({ host_roles: {}, repos: {}, role_models: {} })).toEqual({ host_roles: {}, repos: {}, role_models: {} });
  });

  test("keys are bare where they can be and quoted where they must be", () => {
    expect(emitToml({ repos: { "apps/web": { exempt: true }, api: { exempt: false } } })).toBe('repos."apps/web".exempt = true\nrepos.api.exempt = false\n');
  });

  test("a shape the settings never take is refused", () => {
    expect(() => emitToml({ n: Number.NaN })).toThrow(/n cannot be written as TOML/);
    expect(() => emitToml({ n: [1, 2] as unknown as string })).toThrow(/n cannot be written as TOML/);
    expect(() => emitToml({ n: null as unknown as string })).toThrow(/n cannot be written as TOML/);
  });

  test("an empty table is an empty file", () => {
    expect(emitToml({})).toBe("");
  });
});

describe("the retired keys", () => {
  const SECRET = "made-up-secret";
  const NONE: ReadonlySet<string> = new Set();
  const PAIR = '{ model = "opus", effort = "high" }';
  const namesIn = (text: string, created: ReadonlySet<string> | null = NONE): string[] => retiredSettings(text, created).map(({ name }) => name);
  const createCurator = () => store.createRole(HUMAN, { name: "curator", purpose: "Keeps the graph.", prompt: "Keep it." });

  /** Each form: what the file holds besides `base_branch`, the names found, and the lines left of it. */
  const FORMS: [string, string, string[], string][] = [
    ["a text at the top", `branching_strategy = "${SECRET}" # a # note`, ["branching_strategy"], ""],
    ["a list over several lines", 'review_mode = [\n  1, # "one"\n  "]",\n]\npr_merger = "planner"', ["review_mode"], 'pr_merger = "planner"'],
    ["dotted keys", `host_billing.claude-code = "${SECRET}"\nhost_billing.codex = "api"`, ["host_billing"], ""],
    ["a table between others", `[role_hosts]\nworker = "codex"\n[host_billing] # mine\ncodex = "api"\n# a note\n[host_billing.x]\ny = 1\n[dashboard]\nfont = "geist"`, ["host_billing"], '[role_hosts]\nworker = "codex"\n# a note\n[dashboard]\nfont = "geist"'],
    ["BoToB's old table", '[botob]\nenabled = false # mine\n\n[dashboard]\nfont = "geist"', ["botob"], '\n[dashboard]\nfont = "geist"'],
    ["an inline table", 'host_billing = { codex = "unknown" }', ["host_billing"], ""],
    ["a date in a list", "host_billing = [1, 2026-12-01]", ["host_billing"], ""],
    ["the repo defaults", '[repo_defaults]\nbranching_strategy = "trunk"\nissue_remote = "up"\nreview_mode = true\nhost_billing = 1', ["repo_defaults.branching_strategy", "repo_defaults.review_mode", "repo_defaults.host_billing"], '[repo_defaults]\nissue_remote = "up"'],
    ["two repos' tables", '[repos.app]\nbase_branch = "main"\nbranching_strategy = "x"\n\n[repos."apps/web"]\nreview_mode = "agile"\nhost_billing = 1\nexempt = true', ["repos.app.branching_strategy", 'repos."apps/web".review_mode', 'repos."apps/web".host_billing'], '[repos.app]\nbase_branch = "main"\n\n[repos."apps/web"]\nexempt = true'],
    ["a pair as dotted keys at the top", 'role_models.codex.curator.model = "a"\nrole_models.codex.curator.effort = "b"', ["role_models.codex.curator"], "role_models.codex = {}"],
    ["repos as inline tables", 'repos = { a = { review_mode = "x", base_branch = "main" }, b = { base_branch = "dev", branching_strategy = "y" }, c = { exempt = true, review_mode = "z" } } # mine', ["repos.b.branching_strategy", "repos.a.review_mode", "repos.c.review_mode"], 'repos = { a = { base_branch = "main" }, b = { base_branch = "dev" }, c = { exempt = true } } # mine'],
    ["a pair alone in an inline table", 'role_models = { codex = { curator = { model = "a" } } }', ["role_models.codex.curator"], "role_models = { codex = {} }"],
    ["a pair under two hosts", `[role_models.claude-code]\ncurator = ${PAIR}\nworker = ${PAIR}\n[role_models.codex]\ncurator = ${PAIR}`, ["role_models.claude-code.curator", "role_models.codex.curator"], `[role_models.claude-code]\nworker = ${PAIR}\n[role_models.codex]`],
    ["a pair as its own table", '[role_models.claude-code.curator]\nmodel = "opus"\neffort = "high"', ["role_models.claude-code.curator"], "[role_models.claude-code]"],
    ["a pair as dotted keys", '[role_models.claude-code]\ncurator.model = "opus"\ncurator.effort = "high"', ["role_models.claude-code.curator"], "[role_models.claude-code]"],
    ["a pair beside another in an old file", `[role_models]\nworker = ${PAIR}\ncurator = ${PAIR}`, ["role_models.curator"], `[role_models]\nworker = ${PAIR}`],
    ["a host of the curator", '[role_hosts]\nworker = "codex"\ncurator = "codex" # old', ["role_hosts.curator"], '[role_hosts]\nworker = "codex"'],
    ["a host of the curator as a dotted key", 'role_hosts.curator = "codex"', ["role_hosts.curator"], "role_hosts = {}"],
    ["graph_links", 'graph_links = "built-in"', ["graph_links"], 'graph_resolution = "name-based"'],
    ["graph_links in a repo", '[repos.app]\nbase_branch = "main"\ngraph_links = "language-tool"', ["repos.app.graph_links"], '[repos.app]\nbase_branch = "main"\ngraph_resolution = "type-based"'],
    ["graph_links in an inline repo", 'repos.app = { graph_links = "language-tool", base_branch = "main" }', ["repos.app.graph_links"], 'repos.app = { graph_resolution = "type-based", base_branch = "main" }'],
    ["graph_links beside the new name", 'graph_links = "built-in"\n[repo_defaults]\ngraph_resolution = "type-based"', ["graph_links"], '[repo_defaults]\ngraph_resolution = "type-based"'],
    ["graph_links twice", 'graph_links = "built-in"\n[repo_defaults]\ngraph_links = "language-tool"', ["graph_links", "repo_defaults.graph_links"], '[repo_defaults]\ngraph_resolution = "type-based"'],
    ["issue_sync", 'issue_sync = "on"', ["issue_sync"], 'sync.issues.state = "all"'],
    ["issue_sync off", 'issue_sync = "off"', ["issue_sync"], "sync.issues.enabled = false\nsync.pull_requests.enabled = false\nsync.labels.enabled = false\nsync.milestones.enabled = false"],
    ["issue_sync beside sync", 'issue_sync = "off"\nsync.issues.state = "open"', ["issue_sync"], 'sync.issues.state = "open"'],
    ["host", 'host = "codex"', ["host"], 'host_roles.codex = "planner"'],
    ["host beside an inline host_roles", 'host = "codex"\nhost_roles = { claude-code = "reviewer" }', ["host"], 'host_roles = { codex = "planner", claude-code = "reviewer" }'],
    ["host beside an empty host_roles", 'host = "codex"\nhost_roles = {}', ["host"], 'host_roles = { codex = "planner" }'],
  ];

  beforeEach(() => setHostModelRulesForTest("claude-code", { ...modelRulesOf("claude-code"), readsOldRoleModels: true }));

  /** `settings` without the curator's pairs and host, which a read still gives. */
  const withoutCurator = (settings: Settings): Settings => ({
    ...settings,
    role_models: settings.role_models && Object.fromEntries(Object.entries(settings.role_models).map(([host, { curator: _, ...pairs }]) => [host, pairs])),
    role_hosts: settings.role_hosts && Object.fromEntries(Object.entries(settings.role_hosts).filter(([role]) => role !== "curator")),
  });

  test.each(FORMS)("%s: is found by its path, and removed with every other line and value kept", (_form, lines, names, left) => {
    const text = `# my note\nbase_branch = "main" # mine\n${lines}\n`;
    writeFileSync(configFilePath(tmbDir), text);
    const before = readSettings(store);
    expect(namesIn(text).toSorted()).toEqual(names.toSorted());
    expect(JSON.stringify([namesIn(text), before])).not.toContain(SECRET);

    expect(removeRetiredSettings(store).toSorted()).toEqual(names.toSorted());
    expect(configText()).toBe(`# my note\nbase_branch = "main" # mine\n${left}${left === "" ? "" : "\n"}`);
    expect(readSettings(store)).toEqual(withoutCurator(before));
    expect(store.listSettingChanges()).toEqual([]);

    const cleaned = configText();
    expect(removeRetiredSettings(store)).toEqual([]);
    expect(configText()).toBe(cleaned);
  });

  test.each(FORMS)("%s: a write of another setting leaves it out and keeps every value", (_form, lines) => {
    writeFileSync(configFilePath(tmbDir), `base_branch = "main"\n${lines}\n`);
    const before = readSettings(store);
    writeSetting(store, HUMAN, "base_branch", "develop");
    expect(namesIn(configText())).toEqual([]);
    expect(configText()).not.toContain(SECRET);
    expect(readSettings(store)).toEqual({ ...readBack(withoutCurator(before)), base_branch: "develop" });
  });

  test.each(FORMS)("%s: a file with CRLF line ends keeps them on every line, a replaced key's too", (_form, lines, _names, left) => {
    const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
    writeFileSync(configFilePath(tmbDir), crlf(`base_branch = "main"\n${lines}\n`));
    removeRetiredSettings(store);
    expect(configText()).toBe(crlf(`base_branch = "main"\n${left}${left === "" ? "" : "\n"}`));
  });

  test("a host folded in after a last line with no line end goes on a line of its own", () => {
    for (const end of ["\n", "\r\n"]) {
      writeFileSync(configFilePath(tmbDir), `host = "codex"${end}host_roles.claude-code = "reviewer"`);
      removeRetiredSettings(store);
      expect(configText()).toBe(`host_roles.claude-code = "reviewer"${end}host_roles.codex = "planner"`);
    }
  });

  test("a role named curator the project created keeps its pair and its host, through the removal and a write", () => {
    createCurator();
    const kept = `role_hosts.curator = "codex"\n[role_models.claude-code]\ncurator = ${PAIR}\n`;
    const text = `review_mode = "agile"\n${kept}`;
    writeFileSync(configFilePath(tmbDir), text);
    expect(removeRetiredSettings(store)).toEqual(["review_mode"]);
    expect(configText()).toBe(kept);
    writeSetting(store, HUMAN, "base_branch", "main");
    expect(readSettings(store).role_models).toEqual({ "claude-code": { curator: { model: "opus", effort: "high" } } });
    expect(readSettings(store).role_hosts).toEqual({ curator: "codex" });
    expect(namesIn(text, null)).toEqual(["review_mode"]);
  });

  test("a host named curator is no pair of that role", () => {
    expect(namesIn(`[role_models.curator]\nworker = ${PAIR}\n`)).toEqual([]);
  });

  test("a key tmb never had is not one of them, and is no known key", () => {
    expect(namesIn('nope = 1\n[repo_defaults]\ncurator = 1\n[repos.app]\nhost = "x"\nissue_sync = "on"\n')).toEqual([]);
    expect(["host_billing", "issue_sync", "base_branch", "repo_defaults"].every(isKnownKey)).toBe(true);
    expect(["curator", "nope"].some(isKnownKey)).toBe(false);
  });

  test("a removal undone with the transaction around it puts the file back", () => {
    const text = 'review_mode = "agile"\n';
    writeFileSync(configFilePath(tmbDir), text);
    expect(() => store.transaction(() => {
      removeRetiredSettings(store);
      throw new Error("undone");
    })).toThrow("undone");
    expect(configText()).toBe(text);
  });

  test("a setting record that holds them still reads", () => {
    store.recordSettingChange(HUMAN, { key: "branching_strategy", oldValue: null, newValue: '"github-flow"', how: "planner" });
    store.recordSettingChange(HUMAN, { key: "repos", oldValue: null, newValue: '{"app":{"base_branch":"main","review_mode":"truest"}}' });
    expect(readSettings(store).repos).toEqual({ app: { base_branch: "main" } });
  });
});

describe("a repo's own sync, account, attribution and pr_merger in the file (trustmybot/tmb#1048)", () => {
  const BLOCK = `[repos."apps/web.v2"]
base_branch = "main" # a branch name
account = ["bob"] # your logins on the remote
# Ends each issue, comment and pull request body posted to the remote
# with a line saying whose decision it was.
# RISK when false: the user and the planner share one remote account,
# so a reader cannot tell which of them a post speaks for.
attribution = false # true | false
pr_merger = "planner" # human | planner

sync.enabled = true # true | false

# The preset sets the keys in this group.
# Change one of them and the preset becomes custom.
# ignore still brings in your own pull requests and the issues tmb works on.
sync.preset = "participating" # all-activity | participating | ignore | custom

# The preset never changes the keys in this group.
sync.issues.state = "all" # open | closed | all
`;
  const POLICY: RepoPolicy = { base_branch: "main", account: ["bob"], attribution: false, pr_merger: "planner", sync: { enabled: true, preset: "participating", issues: { state: "all" } } };

  test("each is a dotted key in the repo's table with the workspace's comments, a repo's name with a slash and a dot quoted; a read then a write changes nothing", () => {
    writeSetting(store, HUMAN, "repos", { "apps/web.v2": POLICY, zoo: { base_branch: "main" } });
    const written = configText();
    expect(written).toContain(`\n# Repos\n${BLOCK}\n[repos.zoo]\nbase_branch = "main" # a branch name\n`);
    expect(readSettings(store).repos).toEqual({ "apps/web.v2": POLICY, zoo: { base_branch: "main" } } as RepoPolicies);
    writeConfigFile(tmbDir, readSettings(store));
    expect(configText()).toBe(written);
  });

  test("a hand edit reads one login as a list and a covered key beside a preset as custom, for the repo as for the workspace", () => {
    writeFileSync(configFilePath(tmbDir), '[repos."apps/web"]\nbase_branch = "main"\naccount = "bob"\n[repos."apps/web".sync]\npreset = "ignore"\nlabels.enabled = true\n');
    const { account, sync } = readSettings(store).repos!["apps/web"]!;
    expect(account).toEqual(["bob"]);
    expect(sync).toMatchObject({ preset: "custom", issues: { enabled: false }, pull_requests: { filter: ["authored"] }, labels: { enabled: true }, milestones: { enabled: false } });
    writeConfigFile(tmbDir, readSettings(store));
    expect(readSettings(store).repos!["apps/web"]).toEqual({ base_branch: "main", account, sync });
  });

  test("a hand edit that breaks what is in force for a repo is refused at its line, naming the repo", () => {
    const refusalOf = (...lines: string[]): string => {
      writeFileSync(configFilePath(tmbDir), `${lines.join("\n")}\n`);
      try {
        readSettings(store);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    const file = configFilePath(tmbDir);
    const web = ['[repos."apps/web"]', 'base_branch = "main"'];
    expect(refusalOf(...web, 'sync.issues.push = ["fields"]')).toStartWith(`${file}:3: in the repo apps/web, sync.issues.push needs sync.issues.direction = "bidirectional"`);
    expect(refusalOf(...web, 'sync.preset = "participating"')).toStartWith(`${file}:3: in the repo apps/web, sync.preset = "participating" needs the account setting`);
    expect(refusalOf(...web, 'pr_merger = "nobody"')).toBe(`${file}:3: in the repo apps/web, pr_merger must be human or planner, got "nobody"`);
    expect(refusalOf('account = "ann"', 'sync.issues.direction = "bidirectional"', ...web, 'sync.issues.push = ["fields"]', "sync.issues.filter = [\"assigned\"]")).toBe("");
  });
});

test("exempt = true added by hand beside a repo's own four settings leaves the file readable, keeps them and takes them out of force (trustmybot/tmb#1048)", () => {
  // Its sync leans on an account and a direction that nothing sets, which only a repo in force is refused for.
  const own = ['account = "bob"', "attribution = false", 'pr_merger = "planner"', 'sync.preset = "participating"', 'sync.issues.push = ["fields"]'];
  writeFileSync(configFilePath(tmbDir), `${['account = "ann"', "[repos.web]", 'base_branch = "main"', ...own, "exempt = true"].join("\n")}\n`);
  const settings = readSettings(store);
  expect(settings.repos!.web).toMatchObject({ exempt: true, account: ["bob"], attribution: false, pr_merger: "planner", sync: { preset: "participating", issues: { push: ["fields"] } } });
  expect(settingsOf(settings, "web")).toBe(settings);
  writeSetting(store, HUMAN, "base_branch", "main");
  expect(readSettings(store).repos).toEqual(settings.repos);
});
