// Install smoke test: runs the published installer of a channel into a throwaway home, then
// checks the installed binary end to end. Never touches the real home. One driver for every
// OS: install.sh under sh on macOS and Linux, install.ps1 under PowerShell on Windows.
//   bun tests/install/smoke.ts [channel] [expected-version]
// channel defaults to TMB_CHANNEL, then dev; with an expected version (or TMB_EXPECTED_VERSION),
// `tmb --version` must report it. The rc channel needs the expected version, to find that
// release's installer.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Channel, CHANNELS, programName } from "../../src/engine/platform/program.ts";
import { codexNotInstalledFolder, fakeClaudeFolder } from "../lib/fake-host.ts";
import { askToolServer } from "../lib/tool-server.ts";
import { IS_WINDOWS, pathOf, run, runToFile, tempDir, withEnv } from "../lib/driver.ts";
import { BUILD_GRAPHS } from "../lib/first-graph.ts";

const channel = process.argv[2] || process.env.TMB_CHANNEL || "dev";
const expectedVersion = process.argv[3] || process.env.TMB_EXPECTED_VERSION || "";
const releasesUrl = "https://github.com/trustmybot/tmb-releases";
const installerName = IS_WINDOWS ? "install.ps1" : "install.sh";
let installerUrl: string;
if (channel === "stable") installerUrl = `${releasesUrl}/releases/latest/download/${installerName}`;
else if (channel === "rc") {
  if (!expectedVersion) {
    console.log("FAIL the rc channel needs an expected version");
    process.exit(1);
  }
  installerUrl = `${releasesUrl}/releases/download/v${expectedVersion}/${installerName}`;
} else installerUrl = `${releasesUrl}/releases/download/${channel}/${installerName}`;

let failures = 0;
const pass = (message: string) => console.log(`PASS ${message}`);
const fail = (message: string) => {
  console.log(`FAIL ${message}`);
  failures++;
};
const showLog = (file: string) => {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").replace(/\r?\n$/, "").split(/\r?\n/)) console.log(`  | ${line}`);
};

const work = tempDir("tmb-smoke");
const home = path.join(work, "home");
const project = path.join(work, "project");
mkdirSync(home, { recursive: true });
mkdirSync(project, { recursive: true });
// Each channel installs under its own name: tmb, tmb-rc or tmb-dev.
const name = CHANNELS.includes(channel as Channel) ? programName(channel as Channel) : "tmb";
const tmb = path.join(home, ".local", "bin", IS_WINDOWS ? `${name}.exe` : name);
const where = IS_WINDOWS ? `%USERPROFILE%\\.local\\bin\\${name}.exe` : `$HOME/.local/bin/${name}`;

// Every run sees the throwaway home: HOME, and on Windows the USERPROFILE and LOCALAPPDATA the
// installer and tmb read. ZDOTDIR would point zsh's profile outside it.
const homeEnv = withEnv({
  HOME: home,
  ZDOTDIR: undefined,
  CLAUDE_CONFIG_DIR: home,
  CODEX_HOME: path.join(home, ".codex"),
  ...(IS_WINDOWS ? { USERPROFILE: home, LOCALAPPDATA: path.join(home, "AppData", "Local") } : {}),
});

/** The steps in order; returning early skips the later ones but still reaches the summary. */
async function smoke(): Promise<void> {
  // Downloaded to a file and run from there, so a download failure is told apart from an install failure.
  const installer = path.join(work, installerName);
  try {
    const response = await fetch(installerUrl);
    if (!response.ok) throw new Error(`answered ${response.status}`);
    writeFileSync(installer, Buffer.from(await response.arrayBuffer()));
    pass(`download installer from ${installerUrl}`);
  } catch (error) {
    fail(`download installer from ${installerUrl}: ${error instanceof Error ? error.message : String(error)}`);
    return;
  }

  // TMB_NO_MODIFY_PATH keeps the installer away from shell profiles and the user Path in the registry.
  const installLog = path.join(work, "install.log");
  const installEnv = withEnv({ TMB_CHANNEL: channel, TMB_NO_MODIFY_PATH: "1" }, homeEnv);
  // On Windows a child PowerShell, because the installer ends with `exit` on failure.
  const shell = IS_WINDOWS ? (Bun.which("pwsh") ?? "powershell") : "sh";
  const shellArgs = IS_WINDOWS ? ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", installer] : [installer];
  const installStatus = runToFile(shell, shellArgs, installLog, { cwd: work, env: installEnv });
  if (installStatus === 0 && existsSync(tmb)) {
    pass(`installer put tmb at ${where}`);
  } else {
    showLog(installLog);
    fail(`installer put tmb at ${where} (exit ${installStatus})`);
    return;
  }

  // The installer leaves tmb installed when code-graph could not be brought, and says why in its last lines.
  const codeGraph = path.join(path.dirname(tmb), IS_WINDOWS ? "code-graph.cmd" : "code-graph");
  const help = existsSync(codeGraph) ? (IS_WINDOWS ? run("cmd", ["/d", "/c", codeGraph, "--help"], { env: homeEnv }) : run(codeGraph, ["--help"], { env: homeEnv })) : null;
  if (help?.status === 0) pass("installer put code-graph beside tmb, and it runs");
  else {
    showLog(installLog);
    fail(`installer put code-graph beside tmb: ${help === null ? `there is no ${codeGraph}` : `code-graph --help exited ${help.status}: ${help.output.trim()}`}`);
  }

  const version = run(tmb, ["--version"], { env: homeEnv });
  const versionLine = version.output.trim();
  const installedVersion = versionLine.split(/\s+/)[1];
  if (version.status !== 0) fail(`tmb --version exited ${version.status}: ${versionLine}`);
  else if (expectedVersion && installedVersion !== expectedVersion) fail(`tmb --version: expected ${expectedVersion}, got '${versionLine}'`);
  else if (!versionLine.includes(`on the ${channel} channel`)) fail(`${name} --version names the ${channel} channel: '${versionLine}'`);
  else pass(`tmb --version: ${versionLine}`);

  // Init needs an installed host, and a clean machine has none: the tests' fake claude stands in,
  // which answers its version and keeps the tool servers init adds in the throwaway home. A Codex
  // that is not installed comes next, so init never runs a real Codex on the machine.
  const fakeHost = fakeClaudeFolder(work);
  const initLog = path.join(work, "init.log");
  const gitInit = run("git", ["init", "-q"], { cwd: project, env: homeEnv });
  const initStatus =
    gitInit.status === 0 ? runToFile(tmb, ["init"], initLog, { cwd: project, env: withEnv({ PATH: [fakeHost, codexNotInstalledFolder(work), pathOf(homeEnv)].join(path.delimiter) }, homeEnv) }) : -1;
  // A session start is two hooks, the role and then the project's state, and init wires both.
  const settings = path.join(project, ".claude", "settings.local.json");
  const wired = initStatus === 0 && existsSync(settings) ? sessionStartHooks(readFileSync(settings, "utf8")) : [];
  const missing = SESSION_START_HOOKS.filter((hook) => !wired.includes(hook));
  if (initStatus === 0 && missing.length === 0) {
    pass("tmb init wired both SessionStart hooks in a fresh git repo");
  } else {
    if (gitInit.status !== 0) console.log(`  | git init: ${gitInit.output.trim()}`);
    showLog(initLog);
    fail(`tmb init wired both SessionStart hooks in a fresh git repo${initStatus === 0 ? ` (missing: ${missing.join(", ")})` : ""}`);
  }

  const role = sessionStartText("session-start-role");
  if ("problem" in role) fail(`tmb hook session-start-role: ${role.problem}`);
  else if (!role.text.includes("You are bro")) fail('tmb hook session-start-role: additionalContext lacks "You are bro"');
  else pass("tmb hook session-start-role answers as bro");

  const state = sessionStartText("session-start");
  if ("problem" in state) fail(`tmb hook session-start: ${state.problem}`);
  else if (state.text.trim() === "") fail("tmb hook session-start: additionalContext is empty");
  else pass("tmb hook session-start answers with the project's state");

  // The first build, as init starts it, then an agent's lookup: tmb loads its code-graph and answers from the project's graph.
  writeFileSync(path.join(project, "smoke.ts"), "export function smokeGreeting(): string {\n  return \"hello\";\n}\n");
  run("git", ["add", "smoke.ts"], { cwd: project, env: homeEnv });
  const committed = run("git", ["-c", "user.name=smoke", "-c", "user.email=smoke@localhost", "commit", "-q", "-m", "smoke"], { cwd: project, env: homeEnv });
  const built = run(tmb, [...BUILD_GRAPHS], { cwd: project, env: homeEnv });
  const [lookup] = await askToolServer(tmb, project, homeEnv, [{ name: "code_graph_find", args: { query: "smokeGreeting" } }]);
  if (committed.status === 0 && lookup!.ok && lookup!.text.includes("smoke.ts")) pass("a code graph lookup through tmb's tool server finds a function of the project");
  else fail(`a code graph lookup through tmb's tool server finds a function of the project: ${committed.output.trim()} ${built.output.trim()} ${lookup!.text}`);
}

const SESSION_START_HOOKS = ["session-start-role", "session-start"] as const;

/** The `tmb hook` names the settings file runs at a session start, in order; none when the file is not the settings JSON. */
function sessionStartHooks(settingsText: string): string[] {
  try {
    const groups: unknown = JSON.parse(settingsText)?.hooks?.SessionStart;
    if (!Array.isArray(groups)) return [];
    return groups
      .flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks : []))
      .map((hook) => /\shook\s+(\S+)$/.exec(String(hook?.command ?? ""))?.[1] ?? "")
      .filter(Boolean);
  } catch {
    return [];
  }
}

/** The text one session-start hook adds to the session, or why its answer is not Claude Code's SessionStart JSON. */
function sessionStartText(hookName: (typeof SESSION_START_HOOKS)[number]): { text: string } | { problem: string } {
  const hook = run(tmb, ["hook", hookName], { cwd: project, env: homeEnv, input: "{}" });
  let problem: string;
  try {
    const answer = JSON.parse(hook.stdout).hookSpecificOutput;
    if (answer?.hookEventName === "SessionStart") return { text: String(answer.additionalContext ?? "") };
    problem = `hookEventName is ${JSON.stringify(answer?.hookEventName)}, not SessionStart`;
  } catch (error) {
    problem = `output is not the hook JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  for (const line of hook.stderr.split(/\r?\n/).filter(Boolean)) console.log(`  | ${line}`);
  return { problem };
}

try {
  await smoke();
} catch (error) {
  fail(`unexpected error: ${error instanceof Error ? error.message : String(error)}`);
}
if (failures === 0) {
  console.log("install smoke: all checks passed");
  process.exit(0);
}
console.error(`install smoke: ${failures} check(s) failed`);
process.exit(1);
