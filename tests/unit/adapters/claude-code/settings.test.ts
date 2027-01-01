// The Claude Code settings file tmb wires: its hooks and enabled server set up, recognised and removed.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { settingsFile } from "../../../../src/adapters/claude-code/index.ts";
import { hookCommand, isTmbHookCommand } from "../../../../src/adapters/claude-code/settings.ts";
import { ALL_HOOKS, BINARY, EXE, GUARDED_MATCHER, project, readJson, SOURCE, tmbHooks, tmbSettings, useTempProject } from "./adapter-fixture.ts";

setDefaultTimeout(30_000);

useTempProject();

describe("settings: setup", () => {
  test("on a fresh project creates the settings file with tmb's hooks and the enabled server", () => {
    const result = settingsFile.install(project, BINARY);
    expect(result).toMatchObject({ hooksAdded: ALL_HOOKS, serverEnabled: true });
    expect(readJson(settingsFile.path(project))).toEqual(tmbSettings);
    expect(hookCommand(BINARY, "session-start")).toBe(`"${EXE}" hook session-start`);
    expect(hookCommand(BINARY, "pre-tool-use")).toBe(`"${EXE}" hook pre-tool-use`);
    expect(hookCommand(BINARY, "subagent-stop")).toBe(`"${EXE}" hook subagent-stop`);
  });

  test("the PreToolUse matcher covers the subagent starts, the tools a worker names its task with and those that need a run open, change_claim, tool_call, which may run one of them, and no file write", () => {
    settingsFile.install(project, BINARY);
    const [group] = (readJson(settingsFile.path(project)) as { hooks: { PreToolUse: { matcher: string }[] } }).hooks.PreToolUse;
    expect(group!.matcher.split("|").sort()).toEqual(["Agent", "Task", "mcp__tmb__change_claim", "mcp__tmb__feature_brief", "mcp__tmb__feature_review", "mcp__tmb__task_brief", "mcp__tmb__task_close", "mcp__tmb__tool_call"]);
  });

  test("a project an older tmb wired with the file-write matcher loses it on the next init, and doctor and init agree on the gap", () => {
    const old = tmbHooks(BINARY);
    old.PreToolUse[0]!.matcher = `Write|Edit|MultiEdit|NotebookEdit|${GUARDED_MATCHER}`;
    mkdirSync(path.dirname(settingsFile.path(project)), { recursive: true });
    writeFileSync(settingsFile.path(project), JSON.stringify({ hooks: old, enabledMcpjsonServers: ["tmb"] }));

    expect(settingsFile.gaps(project, BINARY)).toEqual([".claude/settings.local.json lacks tmb's current PreToolUse hook"]);
    expect(settingsFile.install(project, BINARY).hooksAdded).toEqual(["PreToolUse"]);
    expect(readJson(settingsFile.path(project))).toEqual(tmbSettings);
    expect(settingsFile.gaps(project, BINARY)).toEqual([]);
  });

  test("a project whose matcher names session_message gets change_claim in the matcher at its refresh", () => {
    const old = tmbHooks(BINARY);
    old.PreToolUse[0]!.matcher = "Agent|Task|mcp__tmb__task_brief|mcp__tmb__task_close|mcp__tmb__feature_brief|mcp__tmb__feature_review|mcp__tmb__session_message|mcp__tmb__tool_call";
    mkdirSync(path.dirname(settingsFile.path(project)), { recursive: true });
    writeFileSync(settingsFile.path(project), JSON.stringify({ hooks: old, enabledMcpjsonServers: ["tmb"] }));

    expect(settingsFile.gaps(project, BINARY)).toEqual([".claude/settings.local.json lacks tmb's current PreToolUse hook"]);
    expect(settingsFile.install(project, BINARY).hooksAdded).toEqual(["PreToolUse"]);
    expect(readJson(settingsFile.path(project))).toEqual(tmbSettings);
    expect(settingsFile.gaps(project, BINARY)).toEqual([]);
  });

  test("merges into an existing file, keeping other keys, hooks and enabled servers", () => {
    const prior = {
      permissions: { allow: ["Bash(ls)"] },
      enabledMcpjsonServers: ["other"],
      hooks: {
        SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo hi" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard.sh" }] }],
        SubagentStop: [{ hooks: [{ type: "command", command: "notify.sh" }] }],
        Stop: [{ hooks: [{ type: "command", command: "done.sh" }] }],
      },
    };
    mkdirSync(path.join(project, ".claude"));
    writeFileSync(settingsFile.path(project), JSON.stringify(prior));

    settingsFile.install(project, BINARY);

    const ours = tmbHooks(BINARY);
    expect(readJson(settingsFile.path(project))).toEqual({
      permissions: prior.permissions,
      enabledMcpjsonServers: ["other", "tmb"],
      hooks: {
        SessionStart: [...prior.hooks.SessionStart, ...ours.SessionStart],
        PreToolUse: [...prior.hooks.PreToolUse, ...ours.PreToolUse],
        PostToolUseFailure: ours.PostToolUseFailure,
        SubagentStop: [...prior.hooks.SubagentStop, ...ours.SubagentStop],
        UserPromptSubmit: ours.UserPromptSubmit,
        Stop: [...prior.hooks.Stop, ...ours.Stop],
        SessionEnd: ours.SessionEnd,
      },
    });
  });

  test("a tmb hook under an event no version wires any more goes; the Human's hook there stays", () => {
    const file = settingsFile.path(project);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ hooks: { Notification: [{ hooks: [{ type: "command", command: hookCommand(BINARY, "session-end") }, { type: "command", command: "echo stop" }] }] } }));
    expect(settingsFile.install(project, BINARY).hooksRemoved).toEqual(["Notification"]);
    expect(JSON.parse(readFileSync(file, "utf8")).hooks.Notification).toEqual([{ hooks: [{ type: "command", command: "echo stop" }] }]);
    expect(settingsFile.install(project, BINARY).hooksRemoved).toEqual([]);
  });

  test("is idempotent", () => {
    settingsFile.install(project, BINARY);
    const first = readFileSync(settingsFile.path(project), "utf8");
    const second = settingsFile.install(project, BINARY);
    expect(second).toMatchObject({ hooksAdded: [], serverEnabled: false });
    expect(readFileSync(settingsFile.path(project), "utf8")).toBe(first);
  });

  test("replaces a tmb hook that points at another executable", () => {
    settingsFile.install(project, [path.join(project, "old", "tmb")]);
    settingsFile.install(project, BINARY);
    expect(readJson(settingsFile.path(project))).toEqual(tmbSettings);
  });

  test("replaces a source-run hook with a binary one", () => {
    settingsFile.install(project, SOURCE);
    settingsFile.install(project, BINARY);
    expect(readJson(settingsFile.path(project))).toEqual(tmbSettings);
  });

  test("replaces only the stale kind, and a PreToolUse hook whose matcher is out of date", () => {
    settingsFile.install(project, BINARY);
    const settings = readJson(settingsFile.path(project)) as { hooks: Record<string, { matcher?: string; hooks: { command: string }[] }[]> };
    settings.hooks.SubagentStop![0]!.hooks[0]!.command = hookCommand([path.join(project, "old", "tmb")], "subagent-stop");
    settings.hooks.PreToolUse![0]!.matcher = "Write|Bash";
    writeFileSync(settingsFile.path(project), JSON.stringify(settings));

    expect(settingsFile.install(project, BINARY).hooksAdded).toEqual(["PreToolUse", "SubagentStop"]);
    expect(readJson(settingsFile.path(project))).toEqual(tmbSettings);
  });

  test.each([["a binary", `"${EXE}"`], ["source", `"${SOURCE[0]}" "${SOURCE[1]}"`]])("the two hooks an earlier tmb wired from %s to wake a session are a gap that init closes, and remove takes them out; the Human's hook there stays", (_, program) => {
    const mine = { matcher: ".env", hooks: [{ type: "command", command: "direnv.sh" }] };
    const old = JSON.stringify({
      ...tmbSettings,
      hooks: {
        ...tmbHooks(BINARY),
        FileChanged: [mine, { matcher: "tmb-wake", hooks: [{ type: "command", command: `${program} hook wake`, asyncRewake: true }] }],
        CwdChanged: [{ hooks: [{ type: "command", command: `${program} hook cwd-changed` }] }],
      },
    });
    mkdirSync(path.dirname(settingsFile.path(project)), { recursive: true });
    writeFileSync(settingsFile.path(project), old);

    expect(settingsFile.gaps(project, BINARY)).not.toEqual([]);
    expect(settingsFile.install(project, BINARY).hooksRemoved).toEqual(["FileChanged", "CwdChanged"]);
    expect(readJson(settingsFile.path(project))).toEqual({ ...tmbSettings, hooks: { ...tmbHooks(BINARY), FileChanged: [mine] } });
    expect(settingsFile.gaps(project, BINARY)).toEqual([]);

    writeFileSync(settingsFile.path(project), old);
    settingsFile.remove(project);
    expect(readJson(settingsFile.path(project))).toEqual({ hooks: { FileChanged: [mine] } });
  });

  test("only the SessionEnd hook, of 10 seconds, and the BoToB hooks, of 5 and of 20, carry a timeout", () => {
    settingsFile.install(project, BINARY);
    const { hooks } = readJson(settingsFile.path(project)) as { hooks: Record<string, { hooks: { timeout?: number }[] }[]> };
    const timeouts = Object.entries(hooks).flatMap(([event, groups]) => groups.flatMap((group) => group.hooks.filter((hook) => "timeout" in hook).map((hook) => [event, hook.timeout])));
    expect(timeouts).toEqual([["SessionStart", 5], ["UserPromptSubmit", 5], ["UserPromptSubmit", 20], ["SessionEnd", 10]]);
  });

  test.each([["SessionStart", 2, "botob-enroll"], ["UserPromptSubmit", 1, "botob-enroll-prompt"], ["UserPromptSubmit", 2, "botob-posts"]] as const)("a %s without its BoToB hook at %i, %s, is a gap that init closes, as a session start's refresh does", (event, at, name) => {
    settingsFile.install(project, BINARY);
    const old = tmbHooks(BINARY);
    expect(old[event][at]!.hooks[0]!.command).toBe(hookCommand(BINARY, name));
    writeFileSync(settingsFile.path(project), JSON.stringify({ ...tmbSettings, hooks: { ...old, [event]: old[event].toSpliced(at, 1) } }));
    expect(settingsFile.gaps(project, BINARY)).toEqual([`.claude/settings.local.json lacks tmb's current ${event} hook`]);
    expect(settingsFile.install(project, BINARY).hooksAdded).toEqual([event]);
    expect(readJson(settingsFile.path(project))).toEqual({ ...tmbSettings, hooks: { ...old, [event]: [...old[event].toSpliced(at, 1), old[event][at]!] } });
  });

  test("the hook of the group posts that an earlier tmb wired with 12 seconds is a gap that init closes", () => {
    settingsFile.install(project, BINARY);
    const file = settingsFile.path(project);
    writeFileSync(file, readFileSync(file, "utf8").replace('"timeout": 20', '"timeout": 12'));
    expect(settingsFile.gaps(project, BINARY)).toEqual([".claude/settings.local.json lacks tmb's current UserPromptSubmit hook"]);
    expect(settingsFile.install(project, BINARY).hooksAdded).toEqual(["UserPromptSubmit"]);
    expect(readJson(file)).toEqual(tmbSettings);
  });

  test.each([undefined, 5])("a SessionEnd hook wired with timeout %p is a gap that init closes, and another program's hook there stays", (timeout) => {
    const other = { hooks: [{ type: "command", command: "bye.sh" }] };
    const old = { hooks: [{ type: "command", command: hookCommand(BINARY, "session-end"), timeout }] };
    const current = tmbHooks(BINARY);
    mkdirSync(path.dirname(settingsFile.path(project)), { recursive: true });
    writeFileSync(settingsFile.path(project), JSON.stringify({ ...tmbSettings, hooks: { ...current, SessionEnd: [old, other] } }));

    expect(settingsFile.gaps(project, BINARY)).toEqual([".claude/settings.local.json lacks tmb's current SessionEnd hook"]);
    expect(settingsFile.install(project, BINARY).hooksAdded).toEqual(["SessionEnd"]);
    expect(readJson(settingsFile.path(project))).toEqual({ ...tmbSettings, hooks: { ...current, SessionEnd: [other, ...current.SessionEnd] } });
    expect(settingsFile.gaps(project, BINARY)).toEqual([]);
  });

  test("quotes a Windows executable path", () => {
    const winExe = "C:\\Users\\Jo Doe\\AppData\\Local\\tmb\\bin\\tmb.exe";
    settingsFile.install(project, [winExe]);
    expect(readJson(settingsFile.path(project))).toMatchObject({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: `"${winExe}" hook session-start-role` }] }, { hooks: [{ type: "command", command: `"${winExe}" hook session-start` }] }, { hooks: [{ type: "command", command: `"${winExe}" hook botob-enroll` }] }],
        PreToolUse: [{ hooks: [{ type: "command", command: `"${winExe}" hook pre-tool-use` }] }],
        SubagentStop: [{ hooks: [{ type: "command", command: `"${winExe}" hook subagent-stop` }] }],
      },
    });
    expect(settingsFile.remove(project).hooksRemoved).toEqual(ALL_HOOKS);
  });

  test("refuses to overwrite a settings file that is not valid JSON", () => {
    mkdirSync(path.join(project, ".claude"));
    writeFileSync(settingsFile.path(project), "{ not json");
    expect(() => settingsFile.install(project, BINARY)).toThrow();
    expect(readFileSync(settingsFile.path(project), "utf8")).toBe("{ not json");
  });
});

describe("hook commands", () => {
  test("quotes the source run's Bun and entry file", () => {
    expect(hookCommand(SOURCE, "session-start")).toBe(`"${SOURCE[0]}" "${SOURCE[1]}" hook session-start`);
  });

  test("recognises each of tmb's hooks from a binary and from source, quoted or not", () => {
    for (const name of ["session-start", "pre-tool-use", "post-tool-use-failure", "subagent-stop", "user-prompt-submit", "stop", "session-end", "botob-posts"] as const) {
      expect(isTmbHookCommand(hookCommand(BINARY, name))).toBe(true);
      expect(isTmbHookCommand(hookCommand(SOURCE, name), name)).toBe(true);
      expect(isTmbHookCommand(`"/opt/bun/bin/bun" /srv/code/tmb/src/cli.ts hook ${name}`)).toBe(true);
      expect(isTmbHookCommand(`"C:\\bun\\bun.exe" "C:\\code\\tmb\\src\\cli.ts" hook ${name}`)).toBe(true);
    }
    expect(isTmbHookCommand(hookCommand(BINARY, "pre-tool-use"), "session-start")).toBe(false);
  });

  test("leaves other commands alone", () => {
    expect(isTmbHookCommand(`"/bin/other" hook session-start`)).toBe(false);
    expect(isTmbHookCommand(`"/opt/bun/bin/bun" /srv/code/app/src/main.ts hook pre-tool-use`)).toBe(false);
    expect(isTmbHookCommand(`"${EXE}" hook session-stop`)).toBe(false);
  });

  test("remove finds the hooks a source-run setup wrote", () => {
    settingsFile.install(project, SOURCE);
    expect(settingsFile.remove(project)).toMatchObject({ hooksRemoved: ALL_HOOKS, serverDisabled: true, fileDeleted: true });
  });
});

describe("settings: remove", () => {
  test("restores the prior content of an existing file", () => {
    const prior = {
      model: "x",
      enabledMcpjsonServers: ["other"],
      hooks: {
        SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo hi" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard.sh" }] }],
        SubagentStop: [{ hooks: [{ type: "command", command: "notify.sh" }] }],
      },
    };
    mkdirSync(path.join(project, ".claude"));
    writeFileSync(settingsFile.path(project), JSON.stringify(prior));

    settingsFile.install(project, BINARY);
    expect(settingsFile.remove(project)).toMatchObject({ hooksRemoved: ALL_HOOKS, serverDisabled: true, fileDeleted: false });
    expect(readJson(settingsFile.path(project))).toEqual(prior);
  });

  test("keeps the Human's hooks that share a group with tmb's", () => {
    settingsFile.install(project, BINARY);
    const settings = readJson(settingsFile.path(project)) as { hooks: Record<string, { hooks: unknown[] }[]> };
    settings.hooks.PreToolUse![0]!.hooks.push({ type: "command", command: "guard.sh" });
    writeFileSync(settingsFile.path(project), JSON.stringify(settings));

    settingsFile.remove(project);
    expect(readJson(settingsFile.path(project))).toEqual({
      hooks: { PreToolUse: [{ matcher: GUARDED_MATCHER, hooks: [{ type: "command", command: "guard.sh" }] }] },
    });
  });

  test("drops the containers it emptied and keeps other keys", () => {
    mkdirSync(path.join(project, ".claude"));
    writeFileSync(settingsFile.path(project), JSON.stringify({ permissions: { allow: [] } }));
    settingsFile.install(project, BINARY);
    settingsFile.remove(project);
    expect(readJson(settingsFile.path(project))).toEqual({ permissions: { allow: [] } });
  });

  test("deletes the file it created on a fresh project", () => {
    settingsFile.install(project, BINARY);
    expect(settingsFile.remove(project).fileDeleted).toBe(true);
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
  });

  test("changes nothing when no tmb hook or server is present", () => {
    mkdirSync(path.join(project, ".claude"));
    const text = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: '"/bin/other" hook session-start' }] }] } });
    writeFileSync(settingsFile.path(project), text);
    expect(settingsFile.remove(project)).toMatchObject({ hooksRemoved: [], serverDisabled: false });
    expect(readFileSync(settingsFile.path(project), "utf8")).toBe(text);
  });
});

describe("settings: tmbHooks", () => {
  test("returns only tmb's own hook groups with their matchers and commands, leaving out env, permissions and user hooks", () => {
    settingsFile.install(project, BINARY);
    const settings = readJson(settingsFile.path(project)) as { hooks: Record<string, { matcher?: string; hooks: unknown[] }[]>; [key: string]: unknown };
    settings.env = { API_KEY: "secret" };
    settings.permissions = { allow: ["Bash(ls)"] };
    settings.hooks.SessionStart!.unshift({ matcher: "startup", hooks: [{ type: "command", command: "echo hi" }] });
    settings.hooks.PreToolUse![0]!.hooks.push({ type: "command", command: "guard.sh" });
    settings.hooks.Notification = [{ hooks: [{ type: "command", command: "notify.sh" }] }];
    writeFileSync(settingsFile.path(project), JSON.stringify(settings));

    expect(settingsFile.tmbHooks(project)).toEqual(tmbHooks(BINARY));
  });

  test("returns null and writes nothing when the file is absent, has no tmb hooks, or is not valid JSON", () => {
    expect(settingsFile.tmbHooks(project)).toBeNull();
    expect(existsSync(settingsFile.path(project))).toBe(false);

    mkdirSync(path.join(project, ".claude"));
    writeFileSync(settingsFile.path(project), JSON.stringify({ env: { FOO: "bar" }, hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo hi" }] }] } }));
    expect(settingsFile.tmbHooks(project)).toBeNull();

    writeFileSync(settingsFile.path(project), "{ not json");
    expect(settingsFile.tmbHooks(project)).toBeNull();
  });
});
