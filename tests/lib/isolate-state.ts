// Loaded before every test file (bunfig.toml): each tmb the tests run, in this process or as a
// child, keeps its machine-wide state (the updater's, the feedback setting, the last error) in a
// folder of its own, never in the person's real state folder. A test that names its own state
// folder still does, and turns installs off in it (tools.json) itself. The feedback program is off for them too, so a fresh state folder does not
// add the first run's notice or question to every session start; the feedback tests give their
// own environment.
//
// The folder is removed by a global afterAll, which bun runs once after the last test file. bun
// test does not fire process "exit" handlers, so an exit handler alone left every folder behind.
import { afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { refusingGh } from "./fake-gh.ts";
import { fakeClaudeFolder } from "./fake-host.ts";
import { NO_CODE_GRAPH_RELEASES } from "./no-code-graph-releases.ts";

if (process.env.TMB_STATE_DIR === undefined) {
  const stateDir = mkdtempSync(path.join(tmpdir(), "tmb-test-state-"));
  process.env.TMB_STATE_DIR = stateDir;
  // Installs off: init and the dashboard's build make the code graph with `installTools: true`, and a repo
  // with a .ts file would download the TypeScript compiler from npm. A test that wants a tool calls
  // installPinnedTools or installTool directly, which this setting does not touch.
  writeFileSync(path.join(stateDir, "tools.json"), JSON.stringify({ install: false }));
  afterAll(() => rmSync(stateDir, { recursive: true, force: true }));
}
// Setting up Claude Code runs `claude mcp add`, which writes the user's .claude.json: every test, and
// every tmb it starts, finds a fake claude first on PATH and a scratch config folder instead of the
// developer's own.
const claudeDir = mkdtempSync(path.join(tmpdir(), "tmb-test-claude-"));
process.env.CLAUDE_CONFIG_DIR = path.join(claudeDir, "config");
mkdirSync(process.env.CLAUDE_CONFIG_DIR);
process.env.PATH = `${fakeClaudeFolder(claudeDir)}${path.delimiter}${process.env.PATH ?? ""}`;
afterAll(() => rmSync(claudeDir, { recursive: true, force: true }));
// Setting up Codex writes tmb's entry into the user's Codex folder, which holds the developer's own config.
const codexHome = mkdtempSync(path.join(tmpdir(), "tmb-test-codex-"));
process.env.CODEX_HOME = codexHome;
afterAll(() => rmSync(codexHome, { recursive: true, force: true }));
process.env.TMB_NO_FEEDBACK ??= "1";
// No tmb a test starts looks for code-graph releases on the network: nothing listens on this port. A test
// that wants a release serves its own (code-graph-release.ts), and one that hands a tmb an environment of its own names this too.
process.env.TMB_CODE_GRAPH_RELEASES_URL = NO_CODE_GRAPH_RELEASES;
// A test run looks for a project's record only in the folder it names, never in its parents, so a
// test started inside a real tmb project cannot reach that project's record (trustmybot/tmb#444).
process.env.TMB_TEST ??= "1";
// The tool server and the hooks name the host session from CLAUDE_CODE_SESSION_ID (trustmybot/tmb#63),
// so a test run started inside a host session would stamp that session on every agent write; a
// test that wants a session sets the variable itself.
delete process.env.CLAUDE_CODE_SESSION_ID;
// A task's close runs its checks with tmb's environment: CLAUDE_PROJECT_DIR names the real project,
// and the Claude Code hook takes it before its stdin cwd, so a test that spawned `tmb hook` with
// process.env opened, and upgraded, the project's real record; a handed-over tmb's TMB_HANDED_OVER
// and TMB_INSTALLED_FILE point at the Human's install the same way. No test process or child
// inherits them; a test that needs one sets it itself, as the hook fixture does.
delete process.env.CLAUDE_PROJECT_DIR;
delete process.env.TMB_HANDED_OVER;
delete process.env.TMB_INSTALLED_FILE;
// A worker that tmb started on another host runs these tests with its own start in the environment.
delete process.env.TMB_START_LINE;
delete process.env.TMB_START_ID;
delete process.env.TMB_START_MODEL;
delete process.env.TMB_START_EFFORT;
delete process.env.TMB_START_LOCAL;
// No test reaches the developer's real gh, which holds their login: a gh that refuses every call is
// first on PATH, and one call to it fails the run, also when the code under test took the refusal in
// its stride. Registered last, so its error cannot stop another cleanup.
const ghDir = mkdtempSync(path.join(tmpdir(), "tmb-test-gh-"));
const gh = refusingGh(ghDir);
process.env.PATH = `${gh.bin}${path.delimiter}${process.env.PATH}`;
afterAll(() => {
  const calls = existsSync(gh.log) ? readFileSync(gh.log, "utf8").trim() : "";
  rmSync(ghDir, { recursive: true, force: true });
  if (calls !== "") throw new Error(`a test ran gh without a stand-in (see tests/README.md):\n${calls}`);
});
