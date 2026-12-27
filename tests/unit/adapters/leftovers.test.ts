// What the planner's session start says is left from setting tmb up, on each host: the problems of the last init, and
// what that host alone still needs from the user, looked up anew at each start.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById, readInitProblems, writeInitProblems } from "../../../src/adapters/index.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { restoreEnv, setEnv } from "../../lib/env.ts";
import { git } from "../../lib/git.ts";
import { existingRecord, openRecord } from "../../lib/record.ts";
import type { Leftover } from "../../../src/adapters/host-adapter.ts";

setDefaultTimeout(30_000);
isolateCodexHome();

const HEADING = "## Left from setting tmb up";
const RULE = "mcp(tmb/*)";
const HOSTS = ["claude-code", "codex", "antigravity"];

let project: string;
let home: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-leftovers-")));
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-leftovers-home-")));
  setEnv("HOME", home);
  setEnv("CLAUDE_PROJECT_DIR", "");
  openRecord({}, project).store.close();
  // Claude Code's role hook, as init wires it, so the state's text is not cut to make room for the role.
  mkdirSync(path.join(project, ".claude"));
  const hooks = { SessionStart: [{ hooks: [{ type: "command", command: '"tmb" hook session-start-role' }] }] };
  writeFileSync(path.join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks }));
});

afterEach(() => {
  restoreEnv();
  rmSync(project, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** The text a planner's session start gives on `host`. */
function sessionStart(host: string, unattended = false): string {
  const input = { session_id: "s", conversationId: "s", rootConversationId: "s", transcript_path: "/none/rollout.jsonl", cwd: project, workspacePaths: [project], hook_event_name: "SessionStart", source: "startup" };
  const answer = adapterById(host).answerHook("session-start", JSON.stringify(input), { unattended });
  return typeof answer === "string" ? answer : answer.stdout;
}

const agySettings = () => path.join(home, ".gemini", "antigravity-cli", "settings.json");
function writeAgySettings(text: string): void {
  mkdirSync(path.dirname(agySettings()), { recursive: true });
  writeFileSync(agySettings(), text);
}

describe("a problem of the last init", () => {
  for (const host of HOSTS) {
    test(`is named with its fix by ${host}'s session start until an init has none`, () => {
      writeInitProblems(project, [{ problem: "tmb could not set up Codex.", fix: "repair its config." }]);
      for (const unattended of [false, true]) expect(sessionStart(host, unattended)).toContain("tmb could not set up Codex. Fix: repair its config.");
      writeInitProblems(project, []);
      expect(sessionStart(host)).not.toContain("tmb could not set up Codex.");
    });
  }
});

describe("what a host still needs", () => {
  test("Claude Code needs nothing, and names no other host's needs", () => {
    expect(sessionStart("claude-code")).not.toContain(HEADING);
  });

  test("Codex names the sandbox folders only while the user's config lacks them, and never in an unattended run", () => {
    const text = sessionStart("codex");
    expect(text).toContain(HEADING);
    expect(text).toContain("`writable_roots`");
    expect(text).not.toContain(RULE);
    expect(sessionStart("codex", true)).not.toContain("writable_roots");
    const roots = ["objects", "refs", "logs", "worktrees"].map((folder) => JSON.stringify(path.join(project, ".git", folder))).join(", ");
    writeFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), `[sandbox_workspace_write]\nwritable_roots = [${roots}]\n`);
    expect(sessionStart("codex")).not.toContain(HEADING);
  });

  test("a folder with no record has nothing left", () => {
    rmSync(path.join(project, ".tmb"), { recursive: true });
    for (const host of HOSTS) expect(sessionStart(host)).not.toContain(HEADING);
  });

  test("many long problems stay within Codex's budget, beside the open work, and are counted when not named", () => {
    writeInitProblems(project, Array.from({ length: 6 }, (_, at) => ({ problem: `${at} ${"long ".repeat(200)}`, fix: "fix ".repeat(200) })));
    const text = sessionStart("codex");
    const { budget } = adapterById("codex").sessionText!;
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(budget);
    expect(text).toContain(HEADING);
    expect(text).toMatch(/- and \d more: read them in \.tmb\/init-problems\.json now and name them to the user\./);
  });

  test("the first of them is named with its whole fix on Codex however little room is left, in a local session with the project frozen too", () => {
    writeInitProblems(project, Array.from({ length: 3 }, (_, at) => ({ problem: `${at} ${"long ".repeat(200)}long.`, fix: "fix ".repeat(200) })));
    const [{ fix }] = readInitProblems(project) as [Leftover];
    const { store, close } = existingRecord(project);
    store.recordFreeze({ kind: "human" }, { reason: "a long reason ".repeat(40) });
    close();
    const input = JSON.stringify({ session_id: "s", cwd: project, hook_event_name: "SessionStart", source: "startup" });
    // A local planner's command gives Codex the sandbox folders itself, so there that is not left.
    for (const [localSession, more] of [[undefined, 3], [{ server: "http://127.0.0.1:11434", model: "gpt-oss:20b" }, 2]] as const) {
      const text = adapterById("codex").answerHook("session-start", input, { unattended: false, localSession, doctor: () => "1 thing needs a look" }) as string;
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(adapterById("codex").sessionText!.budget);
      const [, first] = text.split(`${HEADING}\n\nSettle these with the user; never ask them to debug.\n\n`);
      expect(first).toMatch(/^- 0 long .+…/);
      expect(first).toContain(`long. (whole line: .tmb/init-problems.json) Fix: ${fix}\n- and ${more} more: read them in `);
    }
  });

  test("the longest first problem leaves room on Codex for the attribution lines and for a short line of each section that does not fit", () => {
    writeInitProblems(project, Array.from({ length: 3 }, (_, at) => ({ problem: `${at} ${"long ".repeat(200)}long.`, fix: "fix ".repeat(200) })));
    const [{ fix }] = readInitProblems(project) as [Leftover];
    writeFileSync(path.join(project, "main.ts"), "export const one = 1;\n");
    git(project, "init", "-q", "-b", "main");
    git(project, "add", "main.ts");
    git(project, "commit", "-q", "-m", "first");
    const input = JSON.stringify({ session_id: "s", cwd: project, hook_event_name: "SessionStart", source: "startup" });
    const text = adapterById("codex").answerHook("session-start", input, { unattended: false, doctor: () => "the push gate is off ".repeat(20) }) as string;
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(adapterById("codex").sessionText!.budget);
    expect(text).toContain(`long. (whole line: .tmb/init-problems.json) Fix: ${fix}\n`);
    expect(text).toContain("Posted by Codex via [Trust My Bot](https://trustmy.bot)\n");
    expect(text).toContain("## What `tmb doctor` finds\n\nThings need a look.\n");
    expect(text).toContain("Unset: base branch, checks. Unanswered: issue sync");
    expect(text).toContain("Code graph incomplete (`tmb doctor`): tell the user.\n");
  });

  const DEEP = `/Users/someone/${"a long folder name/".replaceAll(" ", "-").repeat(9)}shop`;
  test.each([
    ["a config.toml that is not valid TOML", `tmb could not set up Codex: ${DEEP}/.codex/config.toml is not valid TOML (TOML Parse error: Expected a value but found '='); fix it, then run tmb again.`, "config.toml is not valid TOML (TOML Parse error: Expected a value but found '=')"],
    ["an agent file that cannot be written", `the change is recorded, but Codex's agent files were not rewritten: EACCES: permission denied, open '${DEEP}/.codex/agents/worker.toml'. Run \`tmb init\` to write them again.`, "EACCES: permission denied, open '…/agents/worker.toml'"],
  ])("%s is named with its file, its reason and init's log on Codex, whose start is nearly full, and whole on a host with room", (_, problem, shown) => {
    const fix = "settle what it names, then run `tmb init --host codex`.";
    writeInitProblems(project, [{ problem, fix, host: "codex" }, { problem: "another.", fix: "fix." }]);
    writeFileSync(path.join(project, ".tmb", "init.log"), "log\n");
    writeFileSync(path.join(project, "main.ts"), "export const one = 1;\n");
    git(project, "init", "-q", "-b", "main");
    git(project, "add", "main.ts");
    git(project, "commit", "-q", "-m", "first");
    const codex = sessionStart("codex");
    expect(Buffer.byteLength(codex, "utf8")).toBeLessThanOrEqual(adapterById("codex").sessionText!.budget);
    expect(codex).toContain(shown);
    expect(codex).toContain(` (whole line: .tmb/init.log) Fix: ${fix}\n`);
    expect(JSON.parse(sessionStart("claude-code")).hookSpecificOutput.additionalContext).toContain(`- ${problem} Fix: ${fix}\n`);
  });

  test("Antigravity has the planner offer the rule for tmb's tools, writes no settings itself, and leaves it out of an unattended run", () => {
    const text = sessionStart("antigravity");
    expect(text).toContain(`offer to add the rule \`${RULE}\` under \`permissions.allow\` in ~/.gemini/antigravity-cli/settings.json`);
    expect(text).toContain("keep everything else in it");
    expect(existsSync(agySettings())).toBe(false);
    expect(sessionStart("antigravity", true)).not.toContain(HEADING);

    const mine = '{"permissions": {"allow": ["command(ls)", "mcp(other/*)"]}}';
    writeAgySettings(mine);
    expect(sessionStart("antigravity")).toContain(RULE);
    expect(readFileSync(agySettings(), "utf8")).toBe(mine);
  });

  test.each([[RULE], ["mcp(*)"], ["mcp(*/*)"]])("Antigravity says nothing once the user's settings allow %s", (rule) => {
    writeAgySettings(JSON.stringify({ permissions: { allow: ["command(ls)", rule] } }));
    expect(sessionStart("antigravity")).not.toContain(HEADING);
  });

  test("a rule under another key does not count, and one in a file with comments does", () => {
    writeAgySettings(JSON.stringify({ permissions: { deny: [RULE] } }));
    expect(sessionStart("antigravity")).toContain(HEADING);
    writeAgySettings(`{\n  // mine\n  "permissions": { "allow": ["${RULE}"] }\n}\n`);
    expect(sessionStart("antigravity")).not.toContain(HEADING);
  });
});
