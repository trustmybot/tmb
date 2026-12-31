// What the planner's session start says is left from setting tmb up, on each host: the problems of the last init, and
// what that host alone still needs from the user, looked up anew at each start.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById, writeInitProblems } from "../../../src/adapters/index.ts";
import { leftoversTexts } from "../../../src/adapters/common/index.ts";
import { handleEvent } from "../../../src/engine/index.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { restoreEnv, setEnv } from "../../lib/env.ts";
import { git } from "../../lib/git.ts";
import { existingRecord, openRecord } from "../../lib/record.ts";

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

function tightCodexState(budget: number, doctor: () => string): string {
  const text = handleEvent({
    type: "session-start",
    projectDir: project,
    unattended: false,
    host: "codex",
    doctor,
    // This budget applies to the state after the role and opening have taken their space.
    texts: { withRole: false, budget, budgetUnit: "bytes", hostFamily: "Codex", leftovers: () => leftoversTexts(project, false) },
  }).context;
  expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(budget);
  expect(text).toContain("cut to fit");
  return text;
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
    const { store, close } = existingRecord(project);
    store.createIssue({ kind: "human" }, { title: "Keep the export work visible" });
    close();
    const text = sessionStart("codex");
    const { budget } = adapterById("codex").sessionText!;
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(budget);
    expect(text).toContain("Keep the export work visible");
    expect(text).toContain(HEADING);
    expect(text).toMatch(/- and \d more: read them in \.tmb\/init-problems\.json now and name them to the user\./);
  });

  test("Codex preserves the first diagnosis and its stored fix with the project frozen, including in a local session", () => {
    const diagnosis = `0 Could not update the worker configuration. ${"long ".repeat(200)}Retry requires write access.`;
    const fix = "Get the user's approval for write access, then run `tmb init --host codex`.";
    writeInitProblems(project, [{ problem: diagnosis, fix }, ...Array.from({ length: 4 }, (_, at) => ({ problem: `${at + 1} ${"long ".repeat(200)}`, fix: "Run the checks again." }))]);
    const { store, close } = existingRecord(project);
    store.recordFreeze({ kind: "human" }, { reason: "Blocked by setup" });
    close();
    const input = JSON.stringify({ session_id: "s", cwd: project, hook_event_name: "SessionStart", source: "startup" });
    const doctor = () => "1 thing needs a look";
    for (const localSession of [undefined, { server: "http://127.0.0.1:11434", model: "gpt-oss:20b" }]) {
      const text = adapterById("codex").answerHook("session-start", input, { unattended: false, localSession, doctor }) as string;
      expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(adapterById("codex").sessionText!.budget);
      expect(text).toContain("The project is frozen");
      expect(text).toContain("refused until the user lifts the freeze");
      expect(text).toMatch(/- 0 Could not update the worker configuration\. .*….*Retry requires write access\./);
      expect(text).toContain(`(whole line: .tmb/init-problems.json) Fix: ${fix}\n`);
      const named = text.match(/^- [0-4] /gm)?.length ?? 0;
      const more = text.match(/- and (\d+) more: read them in \.tmb\/init-problems\.json/);
      expect(named + Number(more?.[1])).toBe(localSession === undefined ? 6 : 5);
    }

    const tight = tightCodexState(1_050, doctor);
    expect(tight).toContain("The project is frozen");
    expect(tight).toContain("refused until the user lifts the freeze");
    expect(tight).toContain(`(whole line: .tmb/init-problems.json) Fix: ${fix}\n`);
    const named = tight.match(/^- [0-4] /gm)?.length ?? 0;
    const more = tight.match(/- and (\d+) more: read them in \.tmb\/init-problems\.json/);
    expect(named + Number(more?.[1])).toBe(5);
  });

  test("a long first problem leaves room for attribution and abbreviated doctor, settings and graph guidance when the state is tight", () => {
    const fix = "Restore write access and run `tmb init`.";
    writeInitProblems(project, Array.from({ length: 3 }, (_, at) => ({ problem: `${at} ${"long ".repeat(200)}write access denied.`, fix })));
    writeFileSync(path.join(project, "main.ts"), "export const one = 1;\n");
    git(project, "init", "-q", "-b", "main");
    git(project, "add", "main.ts");
    git(project, "commit", "-q", "-m", "first");
    const finding = "the push gate is off ".repeat(20).trim();
    const text = tightCodexState(1_050, () => finding);
    expect(text).toContain(`write access denied. (whole line: .tmb/init-problems.json) Fix: ${fix}\n`);
    expect(text).toContain("Posted by Codex via [Trust My Bot](https://trustmy.bot)");
    expect(text).toMatch(/## What `tmb doctor` finds\n\nThings need a look/);
    expect(text).not.toContain(finding);
    expect(text).toMatch(/Unset:.*base branch.*checks.*issue sync/);
    expect(text).toMatch(/Code graph incomplete .*tell the user/);
  });

  const DEEP = `/Users/someone/${"a long folder name/".replaceAll(" ", "-").repeat(12)}shop`;
  test.each([
    ["a config.toml that is not valid TOML", `tmb could not set up Codex: ${DEEP}/.codex/config.toml is not valid TOML (TOML Parse error: Expected a value but found '='); fix it, then run tmb again.`, "config.toml is not valid TOML (TOML Parse error: Expected a value but found '=')"],
    ["an agent file that cannot be written", `the change is recorded, but Codex's agent files were not rewritten: EACCES: permission denied, open '${DEEP}/.codex/agents/worker.toml'. Run \`tmb init\` to write them again.`, "EACCES: permission denied, open '…/agents/worker.toml'"],
  ])("%s gives the full diagnosis when there is room and retains its file, reason, log and fix when tight", (_, problem, shown) => {
    const fix = "settle what it names, then run `tmb init --host codex`.";
    writeInitProblems(project, [{ problem, fix, host: "codex" }, { problem: "another.", fix: "fix." }]);
    writeFileSync(path.join(project, ".tmb", "init.log"), "log\n");
    writeFileSync(path.join(project, "main.ts"), "export const one = 1;\n");
    git(project, "init", "-q", "-b", "main");
    git(project, "add", "main.ts");
    git(project, "commit", "-q", "-m", "first");
    const codex = sessionStart("codex");
    expect(Buffer.byteLength(codex, "utf8")).toBeLessThanOrEqual(adapterById("codex").sessionText!.budget);
    expect(codex).toContain(`- ${problem} Fix: ${fix}\n`);
    expect(JSON.parse(sessionStart("claude-code")).hookSpecificOutput.additionalContext).toContain(`- ${problem} Fix: ${fix}\n`);
    const tight = tightCodexState(920, () => "the push gate is off ".repeat(30));
    const line = tight.split("\n").find((entry) => entry.includes(shown));
    expect(line).toContain(`(whole line: .tmb/init.log) Fix: ${fix}`);
    expect(line).not.toContain(DEEP);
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
