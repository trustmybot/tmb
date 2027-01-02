// A run's effort: its start's request, from the call or else its role's on the host, until the stop's transcript
// says what it ran at.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { configFilePath, decide, registerFamilyOrder, registerHostModels, SESSION_MODEL, type TmbEvent, writeSetting } from "../../../../src/engine/index.ts";
import type { Run } from "../../../../src/engine/record/index.ts";
import { setHostModelRulesForTest } from "../../../lib/host-model-rules.ts";
import { createRecord, event, project, useDecideProject, withStore } from "./decide-fixtures.ts";

setDefaultTimeout(30_000);
registerFamilyOrder(["allowed"]);
registerFamilyOrder(["small", "large"]);

useDecideProject();

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;
const COST = [{ model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }];

function openTask(): string {
  createRecord();
  return withStore((store) =>
    store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree: mkdtempSync(path.join(project, "wt-")) }),
  );
}

const start = (task: string, effort?: string) => decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${task}`, ...(effort === undefined ? {} : { effort }) }));
const stop = (task: string, effort?: string) =>
  decide(event({ type: "after-agent-stop", role: "worker", action: "worker", prompt: `task_id=${task}`, cost: COST, usageSource: "transcript", ...(effort === undefined ? {} : { effort }) }));
const runOf = (task: string): Run => withStore((store) => store.listTaskRuns(task)[0]!);
const setModels = (models: unknown) => withStore((store) => writeSetting(store, PLANNER, "role_models", models));

describe("the effort a start asks for", () => {
  test("is the call's own, over the role's", () => {
    const task = openTask();
    start(task, "max");
    expect(runOf(task)).toMatchObject({ effort: "max", effortSource: "asked" });
  });

  test("is else the project's pair for the role on that host, over its header's", () => {
    const task = openTask();
    setModels({ "host-a": { worker: { model: "x", effort: "high" } }, "host-b": { worker: { model: "x", effort: "low" } } });
    start(task);
    expect(runOf(task)).toMatchObject({ effort: "high", effortSource: "asked" });
  });

  test("is else the role's header's", () => {
    const task = openTask();
    start(task);
    expect(runOf(task)).toMatchObject({ effort: "medium", effortSource: "asked" });
  });

  test("is none for a role on the session's model, or a pair with no effort", () => {
    for (const pair of [{ model: SESSION_MODEL }, { model: "x" }]) {
      const task = openTask();
      setModels({ "host-a": { worker: pair } });
      start(task);
      expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
    }
  });

  test("is none on a host that takes no effort, whatever the role's header or pair names", () => {
    registerHostModels("host-a", { takesNoEffort: true });
    try {
      for (const models of [{}, { "host-a": { worker: { model: "x", effort: "high" } } }]) {
        const task = openTask();
        setModels(models);
        start(task);
        expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
        stop(task, "low");
        expect(runOf(task)).toMatchObject({ effort: "low", effortSource: "transcript" });
      }
    } finally {
      registerHostModels("host-a", {});
    }
  });

  test("is none when the settings file cannot be read, and the start goes on", () => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), "not = [toml");
    expect(start(task).decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
  });

  test.each([
    { fromLocalSession: true },
    { billing: "api" },
  ] satisfies Partial<TmbEvent>[])("refuses a constrained native start with unreadable settings (%j)", (context) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), "not = [toml");
    expect(decide(event({ type: "before-agent-start", role: "worker", action: `task_id=${task}`, ...context }))).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("does not parse as TOML"),
    });
    expect(runOf(task)).toBeUndefined();
  });

  test.each([
    ["literal", "'''", "cat <<TOML"],
    ["basic", '"""', String.raw`cat <<TOML # \"""`],
  ].flatMap(([style, quote, command]) => [
    [style, "on its own line", quote, command, ""],
    [style, "following a nested array", quote, command, '["x"], '],
  ]))("allows an ordinary native start with a role model example in a multiline %s string %s", (_style, _placement, quote, command, precedingItem) => {
    const task = openTask();
    const checks = [
      "checks = [",
      precedingItem + quote,
      command,
      "[role_models.host-a.worker]",
      'model = "example"',
      "TOML",
      `${quote}]`,
      '# role_models = {} "',
    ].join("\n");
    expect(Bun.TOML.parse(checks)).toHaveProperty("checks");
    writeFileSync(configFilePath(withStore((store) => store.folder)), checks + '\nbase_branch = "unterminated\n');

    expect(start(task).decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
  });

  test.each([
    ["basic string", '"role_models",'],
    ["literal string", "'role_models'"],
    ["basic string containing an assignment", '"role_models = {}",'],
    ["literal string containing a header", "'[role_models.host-a.worker]',"],
    ["inline table", '{ role_models = { model = "example" } },'],
    ["array with multiple values", '["role_models", "example"],'],
    ["table-like array with a trailing comma", '["role_models"], # example'],
    ["table-like array without a trailing comma", '["role_models"]'],
    ["array-of-tables-like value", '[["role_models"]]'],
    ["multiline inline table", '{\nrole_models = { model = "example" }\n}'],
  ])("allows an ordinary native start with a value after a syntax error (%s)", (_kind, item) => {
    const task = openTask();
    const checks = ["[repos.app]", "checks = [", item, "]", "# role_models = {}"].join("\n");
    expect(Bun.TOML.parse(checks)).toHaveProperty("repos.app.checks");
    writeFileSync(configFilePath(withStore((store) => store.folder)), 'base_branch = "unterminated\n' + checks);

    expect(start(task).decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
  });

  test("allows explicit array values even when the outer array is incomplete", () => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), [
      'base_branch = "unterminated',
      "checks = [",
      '["role_models"],',
      '[["role_models"]],',
    ].join("\n"));

    expect(start(task).decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ effort: null, effortSource: null });
  });

  test("refuses a native start when the supplied role model configuration is invalid", () => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), '[role_models.host-a.worker]\nmodel = 1\n');
    expect(start(task)).toMatchObject({ decision: "deny", reason: expect.stringContaining("model") });
    expect(runOf(task)).toBeUndefined();
  });
});

describe("a native start and the role's range", () => {
  const ADVISER = "adviser";
  const startAs = (role: string, task: string, over: Partial<TmbEvent> = {}) => decide(event({ type: "before-agent-start", role, action: `task_id=${task}`, ...over }));
  const latestRun = (role: string) => withStore((store) => store.pageRuns({ role, limit: 1, offset: 0 }).runs[0]);

  test.each(["worker", "reviewer", ADVISER])("records the %s's agent file pair when the file wins and the role has no range", (role) => {
    const task = openTask();
    if (role === ADVISER) withStore((store) => store.createRole(PLANNER, { name: ADVISER, purpose: "advise", prompt: "You advise." }));
    setModels({ "host-a": { [role]: { model: "configured", effort: "medium" } } });
    const file = { model: "file-model", effort: "low" };
    setHostModelRulesForTest("host-a", { agentFileWins: true, nativeModelPair: () => file });

    expect(startAs(role, task, { requestedModel: "call-model", effort: "high" }).decision).toBe("allow");
    expect(latestRun(role)).toMatchObject({ requestedModel: "file-model", effort: "low" });
  });

  test.each([
    ["file names a model alone", true, { model: "file-model" }, "file-model", "high"],
    ["file names an effort alone", true, { effort: "low" }, "call-model", "low"],
    ["file is missing", true, undefined, "call-model", "high"],
    ["call wins", false, { model: "file-model", effort: "low" }, "call-model", "high"],
  ] as const)("records the pair for a role with no range when the %s", (_state, agentFileWins, file, model, effort) => {
    const task = openTask();
    setHostModelRulesForTest("host-a", { agentFileWins, nativeModelPair: () => file });

    expect(startAs("worker", task, { requestedModel: "call-model", effort: "high" }).decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ requestedModel: model, effort });
  });

  test.each(["worker", "reviewer", ADVISER])("bounds the %s, a created role included", (role) => {
    const task = openTask();
    if (role === ADVISER) withStore((store) => store.createRole(PLANNER, { name: ADVISER, purpose: "advise", prompt: "You advise." }));
    const pair = { model: "allowed", effort: "high" };
    setModels({ "host-a": { [role]: { ...pair, range: [pair, pair] } } });
    for (const [over, why] of [[{ requestedModel: "wrong", effort: "high" }, "does not know where the model \"wrong\" stands"], [{ requestedModel: "allowed", effort: "low" }, "outside its range"]] as const) {
      expect(startAs(role, task, over)).toMatchObject({ decision: "deny", reason: expect.stringContaining(why) });
    }
    expect(latestRun(role)).toBeUndefined();
    expect(startAs(role, task, { requestedModel: "allowed", effort: "high" }).decision).toBe("allow");
    expect(latestRun(role)).toMatchObject({ requestedModel: "allowed", effort: "high" });
  });

  describe("when the call and the agent file name models", () => {
    const pair = { model: "small", effort: "high" };
    const judge = (agentFileWins: boolean, file: { model?: string; effort?: string }, requestedModel: string) => {
      setHostModelRulesForTest("host-a", { nativeModelPair: () => file, ...(agentFileWins ? { agentFileWins } : {}) });
      const task = openTask();
      setModels({ "host-a": { worker: { ...pair, range: [pair, { model: "large", effort: "high" }] } } });
      return { task, answer: startAs("worker", task, { requestedModel }) };
    };

    test("a host whose agent file wins refuses a call that names another model, and says how to start it", () => {
      const { task, answer } = judge(true, { model: "large", effort: "high" }, "small");
      expect(answer.decision).toBe("deny");
      for (const part of ['agent file names "large"', "tmb role start worker --host host-a"]) expect(answer.reason).toContain(part);
      expect(runOf(task)).toBeUndefined();
    });

    test.each([
      ["a call that agrees with the file starts", { model: "large", effort: "high" }, "large"],
      ["a call starts on its own model when the file names none", { effort: "high" }, "small"],
    ])("there %s", (_what, file, model) => {
      const { task, answer } = judge(true, file, model);
      expect(answer.decision).toBe("allow");
      expect(runOf(task)).toMatchObject({ requestedModel: model, effort: "high" });
    });

    test("there a file outside the range is refused though the call agrees with it", () => {
      const { task, answer } = judge(true, { model: "small", effort: "low" }, "small");
      expect(answer).toMatchObject({ decision: "deny", reason: expect.stringContaining("outside its range") });
      expect(runOf(task)).toBeUndefined();
    });

    test("any other host runs the call's model, whatever its file names", () => {
      const { task, answer } = judge(false, { model: "large", effort: "high" }, "small");
      expect(answer.decision).toBe("allow");
      expect(runOf(task)).toMatchObject({ requestedModel: "small", effort: "high" });
    });
  });

  test.each([
    ["missing", undefined],
    ["edited", { model: "another", effort: "low" }],
  ])("a role with no range starts with its agent file %s, whatever its catalog lists", (_state, file) => {
    setHostModelRulesForTest("host-a", { nativeModelPair: () => file, modelCatalog: () => ({ provider: "maker", models: [], origin: "configured" }), needsCommandForModel: () => true });
    const task = openTask();
    setModels({ "host-a": { worker: { model: "x", effort: "high" } } });
    expect(startAs("worker", task).decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ requestedModel: null, effort: "high", effortSource: "asked" });
    expect(startAs("worker", task, { requestedModel: "y" }).decision).toBe("allow");
  });
});

describe("native role model bounds when another setting is invalid", () => {
  const startRole = (role: "worker" | "reviewer", task: string, model: string, effort: string) =>
    decide(event({ type: "before-agent-start", role, action: `task_id=${task}`, requestedModel: model, effort }));

  test.each(["worker", "reviewer"] as const)("applies the %s's configured model and effort", (role) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), [
      "base_branch = 17",
      `[role_models.host-a.${role}]`,
      'model = "allowed"',
      'effort = "high"',
      'range = [{ model = "allowed", effort = "high" }, { model = "allowed", effort = "high" }]',
    ].join("\n"));

    for (const [model, effort, why] of [["wrong", "high", "does not know where the model \"wrong\" stands"], ["allowed", "low", "outside its range"]] as const) {
      expect(startRole(role, task, model, effort)).toMatchObject({
        decision: "deny",
        reason: expect.stringContaining(why),
      });
    }
    expect(runOf(task)).toBeUndefined();
    expect(startRole(role, task, "allowed", "high").decision).toBe("allow");
    expect(runOf(task)).toMatchObject({ role, requestedModel: "allowed", effort: "high" });
  });

  const malformedPrefixes = [
    ["open array", "bad = [toml"],
    ["open array with a nested array", 'bad = [\n["x"],'],
    ["closed nested array", 'bad = [\n["x"]\n]'],
    ["apparent table header", "[unrelated]"],
  ] as const;
  const modelDeclarations = [
    ["table", '[role_models.host-a.worker]\nmodel = "allowed"'],
    ["dotted key", 'role_models.host-a.worker.model = "allowed"'],
    ["quoted dotted key", '"role_models".host-a.worker = { model = "allowed" }'],
    ["inline table", 'role_models = { host-a = { worker = { model = "allowed" } } }'],
    ["inline repo defaults", 'repo_defaults = { "role_models" = {} }'],
    ["quoted table", "['role_models'.host-a.worker] # configured model"],
    ["ambiguous quoted table", '["role_models"]'],
    ["unterminated table", "[role_models.host-a.worker"],
    ["unterminated model value", 'role_models.host-a.worker.model = "unterminated'],
    ["unterminated quoted model value", '"role_models".host-a.worker.model = "unterminated'],
  ] as const;

  test.each(malformedPrefixes.flatMap(([prefixName, prefix]) =>
    modelDeclarations.map(([declarationName, declaration]) => [prefixName, declarationName, prefix, declaration] as const),
  ))("refuses a start when %s precedes the role model %s", (_prefixName, _declarationName, prefix, declaration) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), [prefix, "# [unrelated-comment]", declaration, 'base_branch = "unterminated'].join("\n"));

    expect(startRole("worker", task, "wrong", "high")).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("does not parse as TOML"),
    });
    expect(runOf(task)).toBeUndefined();
  });

  test.each([
    ["literal", "'''"],
    ["basic", '"""'],
  ].flatMap(([style, quote]) =>
    ["before", "after"].map((order) => [order, style, quote]),
  ))("refuses real model declarations %s a complete multiline %s string", (order, _style, quote) => {
    const task = openTask();
    const checks = ["checks = [", quote, "[role_models.example.worker]", quote, "]"].join("\n");
    const declaration = '"role_models".host-a.worker = { model = "allowed" }';
    const settings = order === "before" ? [declaration, checks] : [checks, declaration];
    writeFileSync(configFilePath(withStore((store) => store.folder)), [...settings, 'base_branch = "unterminated'].join("\n"));

    expect(startRole("worker", task, "wrong", "high")).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("does not parse as TOML"),
    });
    expect(runOf(task)).toBeUndefined();
  });

  test.each([
    'bad = "unterminated\\',
    'bad = """unterminated',
    "bad = '''unterminated",
  ])("refuses a start when an unclosed value could hide role models (%s)", (badValue) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), [badValue, "[repo_defaults]", 'role_models.host-a.worker.model = "allowed"'].join("\n"));

    expect(startRole("worker", task, "wrong", "high")).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("does not parse as TOML"),
    });
    expect(runOf(task)).toBeUndefined();
  });

  test("recovers past a multiline basic string with an invalid escape", () => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), [
      String.raw`checks = ["""\q`,
      "[role_models.host-a.worker]",
      'model = "allowed"',
      '"""]',
    ].join("\n"));

    expect(startRole("worker", task, "wrong", "high")).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining("does not parse as TOML"),
    });
    expect(runOf(task)).toBeUndefined();
  });

  test.each(["worker", "reviewer"] as const)("refuses an invalid %s role model", (role) => {
    const task = openTask();
    writeFileSync(configFilePath(withStore((store) => store.folder)), `base_branch = 17\n[role_models.host-a.${role}]\nmodel = 1\n`);

    expect(startRole(role, task, "wrong", "high")).toMatchObject({
      decision: "deny",
      reason: expect.stringContaining(`the role ${role}'s model`),
    });
    expect(runOf(task)).toBeUndefined();
  });
});

describe("the effort a stop's transcript shows", () => {
  test("replaces what the start asked for, and a stop that shows none leaves it", () => {
    const shown = openTask();
    start(shown);
    stop(shown, "low");
    expect(runOf(shown)).toMatchObject({ endedAt: expect.any(String), effort: "low", effortSource: "transcript" });
    const silent = openTask();
    start(silent);
    stop(silent);
    expect(runOf(silent)).toMatchObject({ endedAt: expect.any(String), effort: "medium", effortSource: "asked" });
  });

  test("lands on a run that ended with its task before the stop came", () => {
    const task = openTask();
    start(task);
    withStore((store) => {
      store.updateTask(PLANNER, task, { state: "done", move: { cause: "checks_passed", causeRef: null } });
      store.endRun(PLANNER, runOf(task).id, { outcome: "finished" });
    });
    const { endedAt } = runOf(task);
    stop(task, "high");
    expect(runOf(task)).toMatchObject({ endedAt, outcome: "finished", effort: "high", effortSource: "transcript" });
  });
});
