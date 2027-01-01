// tmb's hooks in the project's .codex/hooks.json: setup adds them beside the Human's, a second setup
// changes nothing, and remove takes out exactly tmb's, with the file and folder tmb created and left empty.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CODEX_POSTS_HOOK, CodexHooksFile, hookCommand, HooksJson, isTmbHookCommand } from "../../../../src/adapters/codex/hooks-json.ts";

setDefaultTimeout(30_000);

const COMMAND = ["/opt/tmb/bin/tmb"];
const SOURCE = ["/opt/bun", "/home/me/tmb/src/cli/index.ts"];
const hooksFile = new CodexHooksFile();

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-codex-hooks-")));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

const file = () => path.join(project, ".codex", "hooks.json");
const read = () => JSON.parse(readFileSync(file(), "utf8")) as { hooks: Record<string, { hooks: { type: string; command: string }[] }[]> } & Record<string, unknown>;

const postsGroup = (command: readonly string[], shared = false) => ({ hooks: [{ type: "command", command: hookCommand(command, CODEX_POSTS_HOOK, shared), timeout: 20 }] });

/** tmb's hooks as setup writes them with `command`, one group for each. */
function tmbHooks(command: readonly string[]) {
  const group = (name: Parameters<typeof hookCommand>[1]) => [{ hooks: [{ type: "command", command: hookCommand(command, name) }] }];
  return { SessionStart: group("session-start"), UserPromptSubmit: [...group("user-prompt-submit"), postsGroup(command)], PreToolUse: group("pre-tool-use"), SubagentStart: group("subagent-start"), SubagentStop: group("subagent-stop"), SessionEnd: group("session-end"), Stop: group("stop") };
}

/** The Human's own hooks file. */
const HUMAN = {
  note: "mine",
  hooks: {
    SessionStart: [{ hooks: [{ type: "command", command: "echo hello" }] }],
    Stop: [{ hooks: [{ type: "command", command: "notify.sh" }] }],
  },
};

function writeHuman(content: unknown = HUMAN): string {
  mkdirSync(path.dirname(file()), { recursive: true });
  const text = JSON.stringify(content, null, 2) + "\n";
  writeFileSync(file(), text);
  return text;
}

describe("the hook lines", () => {
  test("each runs the tmb command, quoted, then `hook --host codex` and the hook's name", () => {
    expect(hookCommand(COMMAND, "session-start")).toBe(`"/opt/tmb/bin/tmb" hook --host codex session-start`);
    expect(hookCommand(SOURCE, "pre-tool-use")).toBe(`"/opt/bun" "/home/me/tmb/src/cli/index.ts" hook --host codex pre-tool-use`);
  });

  test("tmb's own lines are told from the Human's and from Claude Code's", () => {
    expect(isTmbHookCommand(hookCommand(COMMAND, "session-end"))).toBe(true);
    expect(isTmbHookCommand(hookCommand(SOURCE, "user-prompt-submit"), "user-prompt-submit")).toBe(true);
    expect(isTmbHookCommand(hookCommand(SOURCE, "user-prompt-submit"), "session-end")).toBe(false);
    expect(isTmbHookCommand(`"/opt/tmb/bin/tmb" hook session-start`)).toBe(false);
    expect(isTmbHookCommand("echo hello")).toBe(false);
    expect(isTmbHookCommand(undefined)).toBe(false);
  });
});

describe("setup", () => {
  test("on a project with no hooks file creates it with tmb's eight hooks, and a second setup changes nothing", () => {
    const result = hooksFile.install(project, COMMAND);
    expect(result).toMatchObject({ hooksAdded: ["SessionStart", "UserPromptSubmit", "PreToolUse", "SubagentStart", "SubagentStop", "SessionEnd", "Stop"], created: true });
    expect(read()).toEqual({ hooks: tmbHooks(COMMAND) });
    expect(hooksFile.wiresTmb(project)).toBe(true);

    const before = readFileSync(file(), "utf8");
    expect(hooksFile.install(project, COMMAND)).toMatchObject({ hooksAdded: [], created: false });
    expect(readFileSync(file(), "utf8")).toBe(before);
  });

  test("keeps the Human's own hooks and keys, adding tmb's after theirs", () => {
    writeHuman();
    expect(hooksFile.install(project, COMMAND)).toMatchObject({ created: false });
    const content = read();
    expect(content.note).toBe("mine");
    expect(content.hooks.Stop).toEqual([...HUMAN.hooks.Stop, ...tmbHooks(COMMAND).Stop]);
    expect(content.hooks.SessionStart).toEqual([...HUMAN.hooks.SessionStart, ...tmbHooks(COMMAND).SessionStart]);
  });

  test("the shared form is one of tmb's too: it replaces the project's form in the user's file, and removal takes both out and leaves other hooks", () => {
    const own = hookCommand(COMMAND, "session-start");
    const shared = hookCommand(COMMAND, "session-start", true);
    expect(shared).toBe(own.replace("--host codex session-start", "--host codex --shared session-start"));
    for (const line of [own, shared]) {
      expect(isTmbHookCommand(line, "session-start")).toBe(true);
      expect(isTmbHookCommand(line, "session-end")).toBe(false);
    }
    expect(isTmbHookCommand(own.replace("session-start", "--other session-start"))).toBe(false);

    const mine = { type: "command", command: "echo --shared session-start" };
    const human = { hooks: { SessionStart: [{ hooks: [mine] }] } };
    writeHuman({ hooks: { SessionStart: [{ hooks: [mine, { type: "command", command: own }] }] } });
    const userFile = new HooksJson(file(), true);
    expect([userFile.wiresTmb(), userFile.wiresUnshared()]).toEqual([true, true]);
    userFile.put(COMMAND);
    expect([userFile.wiresTmb(), userFile.wiresUnshared(), userFile.missing()]).toEqual([true, false, []]);
    expect(userFile.put(COMMAND).hooksAdded).toEqual([]);

    writeFileSync(file(), readFileSync(file(), "utf8").replace("--shared session-end", "session-end"));
    userFile.takeOut(true);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual(human);
  });

  test("a tmb hook wired by another tmb command is replaced, not added twice", () => {
    hooksFile.install(project, SOURCE);
    expect(hooksFile.install(project, COMMAND).hooksAdded).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse", "SubagentStart", "SubagentStop", "SessionEnd", "Stop"]);
    expect(read()).toEqual({ hooks: tmbHooks(COMMAND) });
  });

  test("a file wired by a tmb without the hook of the group posts lacks it, and a refresh adds that one alone, with its timeout", () => {
    for (const shared of [false, true]) {
      const hooks = new HooksJson(file(), shared);
      const earlier = { hooks: { ...tmbHooks(COMMAND), UserPromptSubmit: tmbHooks(COMMAND).UserPromptSubmit.slice(0, 1) } };
      writeHuman(JSON.parse(JSON.stringify(earlier).replaceAll("--host codex ", shared ? "--host codex --shared " : "--host codex ")));
      expect(hooks.missing()).toEqual(["UserPromptSubmit"]);
      expect(hooks.missingNames()).toEqual([CODEX_POSTS_HOOK]);
      expect(hooks.put(COMMAND).hooksAdded).toEqual(["UserPromptSubmit"]);
      expect(hooks.missing()).toEqual([]);
      expect(read().hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: "command", command: hookCommand(COMMAND, "user-prompt-submit", shared) }] }, postsGroup(COMMAND, shared)]);
    }
  });

  test.each([12, 600])("the hook of the group posts is put right when its timeout is another, such as %i, and is at no other event", (timeout) => {
    hooksFile.install(project, COMMAND);
    writeFileSync(file(), readFileSync(file(), "utf8").replace('"timeout": 20', `"timeout": ${timeout}`));
    expect(hooksFile.install(project, COMMAND).hooksAdded).toEqual(["UserPromptSubmit"]);
    expect(read()).toEqual({ hooks: tmbHooks(COMMAND) });
    expect(readFileSync(file(), "utf8").split(CODEX_POSTS_HOOK)).toHaveLength(2);
  });

  test("a tmb hook under an event it does not belong to is taken out", () => {
    writeHuman({ hooks: { PostToolUse: [{ hooks: [{ type: "command", command: "notify.sh" }, { type: "command", command: hookCommand(COMMAND, "session-end") }] }] } });
    hooksFile.install(project, COMMAND);
    expect(read().hooks.PostToolUse).toEqual([{ hooks: [{ type: "command", command: "notify.sh" }] }]);
  });

  test("refuses a file whose event is not a list, or that is not JSON, naming it, and leaves it as it is", () => {
    const text = writeHuman({ hooks: { SessionStart: "mine" } });
    expect(() => hooksFile.install(project, COMMAND)).toThrow(`hooks.SessionStart in ${file()} is not a list`);
    expect(readFileSync(file(), "utf8")).toBe(text);
    writeFileSync(file(), "{ not json");
    expect(() => hooksFile.install(project, COMMAND)).toThrow(`${file()} is not a JSON object`);
    expect(readFileSync(file(), "utf8")).toBe("{ not json");
  });

  test("refuses a file whose hooks are not an object, and leaves it as it is", () => {
    const text = writeHuman({ hooks: ["not", "an", "object"] });
    expect(() => hooksFile.install(project, COMMAND)).toThrow("hooks in");
    expect(readFileSync(file(), "utf8")).toBe(text);
  });
});

describe("remove", () => {
  test("gives the Human's file back byte for byte", () => {
    const text = writeHuman();
    hooksFile.install(project, COMMAND);
    expect(hooksFile.remove(project)).toEqual({ file: file(), hooksRemoved: ["SessionStart", "Stop", "UserPromptSubmit", "PreToolUse", "SubagentStart", "SubagentStop", "SessionEnd"], fileDeleted: false });
    expect(readFileSync(file(), "utf8")).toBe(text);
    expect(hooksFile.wiresTmb(project)).toBe(false);
  });

  test("keeps a Human's file that held only tmb's hooks, as an empty object", () => {
    writeHuman({});
    hooksFile.install(project, COMMAND);
    expect(hooksFile.remove(project).fileDeleted).toBe(false);
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({});
  });

  test("deletes the file tmb created once its hooks are out, and keeps it when the Human added to it", () => {
    hooksFile.install(project, COMMAND);
    expect(hooksFile.remove(project).fileDeleted).toBe(true);
    expect(existsSync(file())).toBe(false);

    hooksFile.install(project, COMMAND);
    const content = read();
    content.hooks.Stop!.push(...HUMAN.hooks.Stop);
    writeFileSync(file(), JSON.stringify(content));
    expect(hooksFile.remove(project).fileDeleted).toBe(false);
    expect(read()).toEqual({ hooks: { Stop: HUMAN.hooks.Stop } });
  });

  test("with no file or no tmb hook changes nothing", () => {
    expect(hooksFile.remove(project)).toEqual({ file: file(), hooksRemoved: [], fileDeleted: false });
    const text = writeHuman();
    expect(hooksFile.remove(project).hooksRemoved).toEqual([]);
    expect(readFileSync(file(), "utf8")).toBe(text);
  });
});
