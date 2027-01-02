// `tmb role start` as a planner's shell runs it: the real command starts a host, whose stand-in raises its hooks
// through the real `tmb hook` and writes a recorded run, and the record then holds what the host reported.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapterById, HOST_ADAPTERS, type HostAdapter, type HostRunReader, roleFilesFailures, writeRoleFiles } from "../../../src/adapters/index.ts";
import { FeatureCommand } from "../../../src/cli/commands/feature.ts";
import { RoleStarter } from "../../../src/cli/commands/role-start.ts";
import { handleEvent, type HostCommand, type HostRunReading, type HostStart, localSessionEnvironment, localSessionOf, readSettings, recordHostRun, registerHostModels, registerResume, registerSubscriptionHost, registerRoleCommand, type RoleRun, roleStartEnvironment, roleStartOf, SUBAGENT_ROLES, writeSetting } from "../../../src/engine/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { appendOpenTask } from "../../lib/task-fixtures.ts";
import { git } from "../../lib/git.ts";
import { hostRunFile, hostRunSession } from "../../lib/host-runs/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { gitRepo, OWN_IDENTITY } from "../../lib/project.ts";
import { workIn } from "../../lib/model-requests.ts";
import { withRecordAt } from "../../lib/record.ts";
import { type Replay, type ReplayedStart, withReplayingHost } from "./replaying-host.ts";
import { withParentClimb } from "../../lib/test-flag.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const ANSWER = "<final answer>\n";
const PROJECT_ROOT = 'project_root_markers=[".tmb"]';
/** The stand-in is a shell script, which Windows does not run. */
const POSIX = process.platform !== "win32";

let project: string;
beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-start-")));
});
afterEach(() => rmSync(project, { recursive: true, force: true }));

type Host = { id: string; program: string; start: Replay["hooks"][number]; stop: Replay["hooks"][number]; model: string | null };
const sessionOf = (id: string, event: string) => ({ session_id: hostRunSession(id), cwd: "<cwd>", hook_event_name: event, transcript_path: "/none" });
const agy = (event: string) => ({ conversationId: hostRunSession("antigravity"), rootConversationId: hostRunSession("antigravity"), hookEventName: event, cwd: "<cwd>", workspacePaths: ["<cwd>"] });
const HOSTS: Host[] = [
  { id: "claude-code", program: "claude", start: ["session-start", { ...sessionOf("claude-code", "SessionStart"), source: "startup" }], stop: ["stop", sessionOf("claude-code", "Stop")], model: "claude-haiku-5-5" },
  { id: "codex", program: "codex", start: ["session-start", { ...sessionOf("codex", "SessionStart"), source: "startup" }], stop: ["stop", sessionOf("codex", "Stop")], model: null },
  { id: "antigravity", program: "agy", start: ["session-start", { ...agy("SessionStart"), lastUserInput: "Hi." }], stop: ["stop", { ...agy("Stop"), fullyIdle: true, transcriptPath: "/none" }], model: "gemini-4-hydrogen-low" },
];

const withStore = <T>(use: Parameters<typeof withRecordAt<T>>[1]): T => withRecordAt(project, use);
const settings = (hosts: Record<string, string>) => writeSettings(project, { host_roles: Object.fromEntries(HOSTS.map(({ id }) => [id, "planner"])), role_hosts: hosts });

/** What a planner's shell may leave on the command's stdin, which no worker or reviewer is told. */
const PIPED = "words the planner's shell pipes";

function roleStart(args: string[], env: Record<string, string | undefined>, input = PIPED) {
  const result = spawnSync(process.execPath, [CLI_ENTRY, "role", "start", ...args], { cwd: project, encoding: "utf8", env: withParentClimb(env) as NodeJS.ProcessEnv, input });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function installedAgyModels(): void {
  const file = path.join(project, "replaying-host", "agy");
  const script = readFileSync(file, "utf8");
  writeFileSync(file, script.replace("#!/bin/sh\n", `#!/bin/sh
if [ "$1" = models ]; then
  printf '%s\\n' gemini-4-hydrogen-low gemini-4-neon-low gemini-4-neon-medium gemini-helium-medium gemini-helium-xhigh
  exit 0
fi
`));
}

/** Runs the role on the stand-in of `host`; returns the command's end and what the stand-in saw. */
function onHost({ id, program, start, stop }: Host, args: string[], over: Partial<Replay> = {}, input = PIPED) {
  const told = path.join(project, "told.json");
  const env = withReplayingHost(project, program, { host: id, output: readFileSync(hostRunFile(id), "utf8"), hooks: [start, stop], exitCode: 0, told, ...over }, { ...process.env, HOME: project, CODEX_HOME: path.join(project, ".codex") });
  if (id === "antigravity") installedAgyModels();
  const ended = roleStart(args, env, input);
  if (!existsSync(told)) throw new Error(ended.stderr);
  return { ...ended, seen: JSON.parse(readFileSync(told, "utf8")) as ReplayedStart };
}

for (const host of HOSTS) {
  describe.skipIf(!POSIX)(`a worker on ${host.id}`, () => {
    test("runs in its worktree, claims its task from the environment, and leaves the host's report on its run", () => {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      settings({ worker: host.id });
      const { status, stdout, stderr, seen } = onHost(host, ["worker", `task_id=${task}`]);
      expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
      expect(seen).toMatchObject({ cwd: path.join(project, ".tmb", "worktrees", "a"), stdin: host.id === "codex" ? `task_id=${task}` : "" });
      if (host.id !== "codex") expect(seen.args).toContain(`task_id=${task}`);
      // Codex finds the project folder's own config and hooks from the worktree only by this mark of its project root.
      if (host.id === "codex") expect(seen.args.slice(-3)).toEqual(["-c", PROJECT_ROOT, "-"]);
      expect(seen.answers[0]).toContain("You are a worker");

      withStore((store) => {
        const [run, ...others] = store.listTaskRuns(task);
        expect(others).toEqual([]);
        expect(run).toMatchObject({ role: "worker", host: host.id, outcome: "stopped", stopCause: "stuck", stopDetail: ANSWER.trim(), model: host.model, endedAt: expect.any(String) });
        // The recorded Codex run names no model, and with no transcript nothing says which one its tokens are of.
        if (host.model !== null) expect(run).toMatchObject({ usageSource: "host_report", cost: [{ model: host.model }] });
        expect(run!.toolCalls).toBeGreaterThan(0);
        expect(store.sessionOf(host.id, hostRunSession(host.id))).toMatchObject({ role: "worker", endedAt: expect.any(String) });
      });
    });

    test("that fails passes its exit code on, and its cut output still ends the run", () => {
      const task = withStore((store) => appendOpenTask(store, project, PLANNER));
      settings({ worker: host.id });
      const [first] = readFileSync(hostRunFile(host.id), "utf8").split("\n");
      const { status, stdout, stderr } = onHost(host, ["worker", `task_id=${task}`], { hooks: [host.start], output: `Loading\n${first}\n`, exitCode: 7 });
      expect({ status, stdout }).toEqual({ status: 7, stdout: "" });
      expect(stderr).toContain("Loading");
      withStore((store) => {
        const [run] = store.listTaskRuns(task);
        expect(run).toMatchObject({ outcome: "stopped", stopCause: "failed", stopDetail: "the host exited with code 7", endedAt: expect.any(String) });
      });
    });
  });
}

describe.skipIf(!POSIX)("a created role in the main folder", () => {
  test("gets its own prompt and none of the planner's session start", () => {
    withStore((store) => store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." }));
    settings({ designer: "claude-code" });
    const { status, seen } = onHost(HOSTS[0]!, ["designer", "agent=designer\nDraw it."], {}, "");
    expect(status).toBe(0);
    expect(seen.cwd).toBe(project);
    expect(seen.answers[0]).toContain("You draw screens.");
    for (const planners of ["You are bro", "Open work in the record", "tmb's files in this project"]) expect(seen.answers[0]).not.toContain(planners);
  });

  test("on Codex, runs there with no other mark of Codex's project root: Codex finds the folder's own files by itself", () => {
    withStore((store) => store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." }));
    settings({ designer: "codex" });
    const { status, seen } = onHost(HOSTS[1]!, ["designer", "agent=designer\nDraw it."], {}, "");
    expect(status).toBe(0);
    expect(seen.cwd).toBe(project);
    expect(seen.args).not.toContain(PROJECT_ROOT);
  });
});

describe.skipIf(!POSIX)("a created role's own session", () => {
  test("cannot start a role: the start is refused in one line, runs no host and records nothing", () => {
    withStore((store) => {
      store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
      store.openSession({ host: "claude-code", hostSessionId: "designer-session", role: "designer" });
    });
    settings({ designer: "claude-code" });
    const told = path.join(project, "told.json");
    const { program, start, stop, id } = HOSTS[0]!;
    const env = withReplayingHost(project, program, { host: id, output: readFileSync(hostRunFile(id), "utf8"), hooks: [start, stop], exitCode: 0, told }, { ...process.env, HOME: project, CLAUDE_CODE_SESSION_ID: "designer-session" });
    const { status, stdout, stderr } = roleStart(["designer", "agent=designer", "Draw", "it."], env, "");
    expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
    expect(stderr.trim().split("\n")).toHaveLength(1);
    expect(stderr).toContain("this command runs in a designer's session");
    expect(stderr).toContain("task.start");
    expect(existsSync(told)).toBe(false);
    expect(withStore((store) => store.pageRuns({ role: "designer", limit: 10, offset: 0 }).runs)).toEqual([]);
  });
});

describe.skipIf(!POSIX)("a role's turn limit on Claude Code", () => {
  test("is on the worker's command, and a run that reaches it is recorded as stopped at max_turns and fails with one line", () => {
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    settings({ worker: "claude-code" });
    const detail = "Reached maximum number of turns (150)";
    const output = `${JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true, num_turns: 150, session_id: hostRunSession("claude-code"), errors: [detail] })}\n`;
    const { status, stdout, stderr, seen } = onHost(HOSTS[0]!, ["worker", `task_id=${task}`], { output, exitCode: 1 }, "");
    expect({ status, stdout, stderr }).toEqual({ status: 1, stdout: "", stderr: `tmb role start: Claude Code reported: ${detail}\n` });
    expect(seen.args[seen.args.indexOf("--max-turns") + 1]).toBe(String(SUBAGENT_ROLES.find(({ name }) => name === "worker")!.maxTurns));
    withStore((store) => expect(store.pageRuns({ role: "worker", limit: 10, offset: 0 }).runs).toMatchObject([{ outcome: "stopped", stopCause: "max_turns", stopDetail: detail }]));
  });
});

describe.skipIf(!POSIX)("a created role and the agent files of the host that starts it", () => {
  const COUNTER = { name: "counter", purpose: "Counts lines.", prompt: "You count lines.", permissions: [] };
  const hostsSetUp = () => writeSettings(project, { host_roles: { codex: "planner", "claude-code": "planner" }, role_hosts: { counter: "claude-code" } });
  /** Claude Code as it ends when it knows no agent of the name: an error, a failing exit and no hook. */
  const noAgent = { hooks: [], output: "", exitCode: 1 };

  test("created from a session on Codex, it has its agent file on Claude Code, whose start names it and is recorded", async () => {
    withStore(() => {});
    hostsSetUp();
    // The same listener `tmb mcp` hands the tool server, whichever host's session it serves.
    const session = new ToolSession(project, "codex", false, undefined, undefined, (dir, store) => roleFilesFailures(writeRoleFiles(store, dir, HOST_ADAPTERS)));
    try {
      const created = await session.call("team_role_create", COUNTER);
      expect(created.isError).toBeFalsy();
      const listed = JSON.parse(((await session.call("team_role_list", {})).content[0] as { text: string }).text) as { role: string; startOn?: { host: string; argv: string[]; instructions: string } }[];
      const { startOn } = listed.find(({ role }) => role === "counter")!;
      expect(startOn).toMatchObject({ host: "claude-code" });
      expect(startOn!.argv.slice(-3)).toEqual(["start", "counter", "agent=counter"]);
      expect(startOn!.instructions).toContain("as further words");
      expect(JSON.stringify(startOn)).not.toMatch(/\$'|same word/u);
    } finally {
      session.close();
    }
    expect(readFileSync(path.join(project, ".claude", "agents", "counter.md"), "utf8")).toContain("You count lines.");

    const { status, stderr, seen } = onHost(HOSTS[0]!, ["counter", "agent=counter\nCount them."], {}, "");
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(seen.args.slice(seen.args.indexOf("--agent"), seen.args.indexOf("--agent") + 2)).toEqual(["--agent", "counter"]);
    expect(seen.args).toContain("agent=counter\nCount them.");
  });

  describe("told what to do after its start line", () => {
    const START = ["counter", "agent=counter"];
    const WORDS = ["Count", "the", "lines", "of", "lines.txt."];
    const TOLD = "agent=counter\nCount the lines of lines.txt.";
    const prompted = (args: string[], input: string) => {
      const { status, stderr, seen } = onHost(HOSTS[0]!, args, {}, input);
      expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
      return seen.args;
    };

    beforeEach(() => {
      withStore((store) => {
        store.createRole(PLANNER, COUNTER);
        hostsSetUp();
        writeRoleFiles(store, project, HOST_ADAPTERS);
      });
    });

    test("in words typed with no quoting, gets them on the line after its start line", () => {
      expect(prompted([...START, ...WORDS], "")).toContain(TOLD);
    });

    test("with a lone - argument, gets what standard input holds after its start line, in the place the - stands", () => {
      expect(prompted([...START, "-"], "Count the lines of lines.txt.\n")).toContain(TOLD);
      expect(prompted([...START, ...WORDS, "-"], "Answer with one number.\n")).toContain(`${TOLD}\nAnswer with one number.`);
      expect(prompted([...START, ...WORDS, "-", "Then", "stop."], "Answer with one number.\n")).toContain(`${TOLD}\nAnswer with one number.\nThen stop.`);
    });

    test("with no - argument, gets nothing of what standard input holds", () => {
      expect(prompted(START, PIPED)).toContain("agent=counter");
      expect(prompted([...START, ...WORDS], PIPED)).toContain(TOLD);
      expect(JSON.stringify(prompted([...START, ...WORDS], PIPED))).not.toContain(PIPED);
    });

    test("with no - argument, returns while its standard input is a pipe that stays open", async () => {
      const told = path.join(project, "told.json");
      const { program, start, stop } = HOSTS[0]!;
      const env = withReplayingHost(project, program, { host: HOSTS[0]!.id, output: readFileSync(hostRunFile(HOSTS[0]!.id), "utf8"), hooks: [start, stop], exitCode: 0, told }, process.env);
      const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", ...START, ...WORDS], { cwd: project, env: withParentClimb(env) as Record<string, string>, stdin: "pipe", stdout: "ignore", stderr: "pipe" });
      try {
        expect({ status: await child.exited, stderr: await new Response(child.stderr).text() }).toEqual({ status: 0, stderr: "" });
        expect((JSON.parse(readFileSync(told, "utf8")) as ReplayedStart).args).toContain(TOLD);
      } finally {
        child.kill();
        void child.stdin.end();
      }
    });

    test("with nothing after its start line, gets its start line alone", () => {
      expect(prompted(START, "")).toContain("agent=counter");
    });

    test("is not started by a start line of no known form, and is told what was given and the forms one takes", () => {
      const { status, stdout, stderr } = roleStart(["counter", "agent=counternCount", "the", "lines", "of", "lines.txt."], process.env, "");
      expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
      expect(stderr).toContain('the counter starts with the line agent=counter, got "agent=counternCount"');
      expect(stderr).toContain("A start line is task_id=<id> for a worker, feature=<name> for the reviewer, agent=<role> for a role the project created");
    });
  });

  test("a start that fails on a host with no agent file for the role names that cause and its fix, and no hooks", () => {
    withStore((store) => store.createRole(PLANNER, COUNTER));
    hostsSetUp();
    const { status, stderr } = onHost(HOSTS[0]!, ["counter", "agent=counter"], noAgent);
    expect(status).toBe(1);
    expect(stderr).toContain("Claude Code has no agent file for the counter in this project");
    expect(stderr).toMatch(/Run `\S+ init` to write the agent files/u);
    expect(stderr).not.toContain("hook");
  });

  test("a start that fails on a host that holds the role's agent file does not blame the file", () => {
    withStore((store) => {
      store.createRole(PLANNER, COUNTER);
      hostsSetUp();
      writeRoleFiles(store, project, HOST_ADAPTERS);
    });
    const { stderr } = onHost(HOSTS[0]!, ["counter", "agent=counter"], noAgent);
    expect(stderr).toContain("so nothing was recorded of it");
    expect(stderr).not.toContain("agent file");
  });
});

test.skipIf(!POSIX)("a worker on Codex whose worktree is outside the project folder runs with no mark of Codex's project root, after a line that says why", () => {
  const elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-start-out-")));
  try {
    const task = withStore((store) => store.appendTask(PLANNER, { issueId: store.createIssue(PLANNER, { title: "goal" }), title: "task", spec: "{}", state: "in_progress", worktree: elsewhere }));
    settings({ worker: "codex" });
    const { status, stderr, seen } = onHost(HOSTS[1]!, ["worker", `task_id=${task}`], { output: `Loading\n${readFileSync(hostRunFile("codex"), "utf8")}` });
    expect(status).toBe(0);
    expect(seen.cwd).toBe(elsewhere);
    expect(seen.args).not.toContain(PROJECT_ROOT);
    const [first, ...rest] = stderr.trim().split("\n");
    expect(first).toBe(
      `tmb role start: Codex will not load the project's own .codex config and hooks in ${elsewhere}: that folder is outside the project folder ${project}, and Codex loads them only from its project root down to the folder it runs in, so tmb's tool server and hooks reach this run only when the user's own Codex folder wires them`,
    );
    expect(rest.join("\n")).toContain("Loading");
  } finally {
    rmSync(elsewhere, { recursive: true, force: true });
  }
});

test.skipIf(!POSIX)("a host that runs no hook of tmb's leaves its answer, and says that nothing was recorded", () => {
  const task = withStore((store) => appendOpenTask(store, project, PLANNER));
  settings({ worker: "codex" });
  const { status, stdout, stderr } = onHost(HOSTS[1]!, ["worker", `task_id=${task}`], { hooks: [] });
  expect({ status, stdout }).toEqual({ status: 0, stdout: ANSWER });
  expect(stderr).toContain("so nothing was recorded of it");
});

test.skipIf(!POSIX)("a start ends as soon as its host ended and closed its output, with no wait after the answer", async () => {
  const task = withStore((store) => appendOpenTask(store, project, PLANNER));
  settings({ worker: "codex" });
  const { id, program } = HOSTS[1]!;
  const env = withReplayingHost(project, program, { host: id, output: readFileSync(hostRunFile(id), "utf8"), hooks: [], exitCode: 0, told: path.join(project, "told.json") }, { ...process.env, HOME: project });
  const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", "worker", `task_id=${task}`], { cwd: project, env: withParentClimb(env) as Record<string, string>, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const first = await child.stdout.getReader().read();
  const answeredAt = performance.now();
  expect(await child.exited).toBe(0);
  const heldMs = performance.now() - answeredAt;
  expect(new TextDecoder().decode(first.value)).toBe(ANSWER);
  // The wait for a host whose output stays open is two seconds, and the command answers once its host's output is read.
  expect(heldMs).toBeLessThan(1_500);
});

test("a host that is not installed is one error that names it and the reason, and opens no run", () => {
  const task = withStore((store) => appendOpenTask(store, project, PLANNER));
  settings({ worker: "antigravity" });
  const empty = path.join(project, "empty");
  const { status, stdout, stderr } = roleStart(["worker", `task_id=${task}`], { ...process.env, PATH: empty });
  expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  expect(stderr.trim().split("\n")).toHaveLength(1);
  expect(stderr).toMatch(/Antigravity could not start: .*agy/u);
  expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
});

test("a start the record refuses says why, and a call with a word missing is a usage error", () => {
  withStore(() => {});
  settings({});
  const refused = roleStart(["worker", "task_id=01MAB0000000000000000000AB"], process.env);
  expect(refused).toMatchObject({ status: 1, stdout: "" });
  expect(refused.stderr).toContain("role_hosts names no host for the worker");
  expect(refused.stderr).toContain("pass --host <id> to name one for this start");
  expect(roleStart(["worker"], process.env).status).toBe(2);
  const extra = roleStart(["worker", "task_id=01MAB0000000000000000000AB", "and", "more"], process.env);
  expect(extra.status).toBe(2);
  expect(extra.stderr).toContain('the worker starts with its start line alone, as its brief holds its work, got "and more" after it');
  expect(roleStart(["reviewer", "feature=x", "--review", "light"], process.env).stderr).toContain("--review takes standard or deep");
  expect(roleStart(["worker", "task_id=01MAB0000000000000000000AB", "--server", "http://127.0.0.1:11434"], process.env)).toMatchObject({ status: 2, stderr: expect.stringContaining("--server <url> and --model <name> must be given together") });
  expect(roleStart(["worker", "task_id=01MAB0000000000000000000AB", "--server", "http://127.0.0.1:11434", "--effort", "low"], process.env)).toMatchObject({ status: 2, stderr: expect.stringContaining("--effort needs --server <url> and --model <name>") });
});

describe.skipIf(!POSIX)("a host named with --host for one start", () => {
  const host = HOSTS[0]!;
  const noRoleHosts = () => writeSettings(project, { host_roles: Object.fromEntries(HOSTS.map(({ id }) => [id, "planner"])) });

  test("with role_hosts unset, runs a worker in its worktree, records the host, model and report, and leaves settings unchanged", () => {
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    noRoleHosts();
    const { status, stdout, stderr, seen } = onHost(host, ["worker", `task_id=${task}`, "--host", host.id]);
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
    expect(seen.cwd).toBe(path.join(project, ".tmb", "worktrees", "a"));
    expect(seen.answers[0]).toContain("You are a worker");
    withStore((store) => {
      expect(readSettings(store).role_hosts).toEqual({});
      const [run, ...others] = store.listTaskRuns(task);
      expect(others).toEqual([]);
      expect(run).toMatchObject({ role: "worker", host: host.id, model: host.model, usageSource: "host_report", cost: [{ model: host.model }], endedAt: expect.any(String) });
      expect(run!.toolCalls).toBeGreaterThan(0);
      expect(store.sessionOf(host.id, hostRunSession(host.id))).toMatchObject({ role: "worker", endedAt: expect.any(String) });
    });
  });

  for (const reviewerHost of [host, HOSTS[1]!]) test(`with role_hosts unset, runs a reviewer in its review worktree on ${reviewerHost.id}, leaving settings unchanged`, async () => {
    const host = reviewerHost;
    gitRepo(project, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
    const baseCommit = git(project, "rev-parse", "main");
    git(project, "checkout", "-b", "feat/x");
    git(project, "commit", "--allow-empty", "-m", "work");
    const tip = git(project, "rev-parse", "feat/x");
    git(project, "checkout", "main");
    withStore((store) => {
      noRoleHosts();
      const featureId = store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit });
      const issue = store.createIssue(PLANNER, { title: "goal" });
      store.appendTask(PLANNER, { issueId: issue, featureId, title: "done", spec: "{}", state: "done", commitSha: tip, baseCommit });
    });
    if (host.id === "codex") {
      writeSettings(project, { host_roles: { codex: "planner" }, role_models: { codex: { reviewer: { model: "astra", effort: "medium", range: [{ model: "astra", effort: "medium" }, { model: "astra", effort: "medium" }] } } } });
      mkdirSync(path.join(project, ".codex"), { recursive: true });
      writeFileSync(path.join(project, ".codex", "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-6.3-astra", supported_reasoning_levels: [{ effort: "medium" }] }] }));
    }
    const briefOut: string[] = [];
    expect(await new FeatureCommand({ output: { out: (text) => briefOut.push(text), err: () => {} }, cwd: () => project }).run(["brief", "feat/x", "--json"])).toBe(0);
    const reviewWorktree = (JSON.parse(briefOut.join("\n")) as { worktree: string }).worktree;

    if (host.id === "codex") {
      const session = new ToolSession(project, host.id);
      try {
        const brief = await session.call("feature_brief", { feature: "feat/x", review: "standard" });
        expect(brief.isError).toBeFalsy();
        const shown = JSON.parse((brief.content[0] as { text: string }).text);
        const pair = { model: "astra", effort: "medium" };
        expect(shown.startOn).toMatchObject({ host: "codex", modelRange: { preferred: pair, minimum: pair, maximum: pair, between: [] } });
      } finally {
        session.close();
      }
    }
    const reviewed = onHost(host, ["reviewer", "feature=feat/x", "--review", "standard", "--host", host.id]);
    expect({ status: reviewed.status, stdout: reviewed.stdout, stderr: reviewed.stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
    if (host.id === "codex") expect(reviewed.seen.args.join(" ")).toContain("-m gpt-6.3-astra -c model_reasoning_effort=medium");
    expect(reviewed.seen.cwd).toBe(reviewWorktree);
    expect(reviewed.seen.answers[0]).toContain("You are the reviewer");
    withStore((store) => {
      expect(readSettings(store).role_hosts).toEqual({});
      const [run] = store.pageRuns({ role: "reviewer", limit: 10, offset: 0 }).runs;
      expect(run).toMatchObject({ role: "reviewer", host: host.id, model: host.model, endedAt: expect.any(String) });
      if (host.id === "codex") expect(run).toMatchObject({ requestedModel: "gpt-6.3-astra", effort: "medium" });
    });
  });

  test("with role_hosts unset, runs a created role in the project folder, leaving settings unchanged", () => {
    withStore((store) => store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." }));
    noRoleHosts();
    const designed = onHost(host, ["designer", "agent=designer", "Draw", "it.", "--host", host.id], {}, "");
    expect({ status: designed.status, stdout: designed.stdout, stderr: designed.stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
    expect(designed.seen.cwd).toBe(project);
    expect(designed.seen.answers[0]).toContain("You draw screens.");
    withStore((store) => {
      expect(readSettings(store).role_hosts).toEqual({});
      const [run] = store.pageRuns({ role: "designer", limit: 10, offset: 0 }).runs;
      expect(run).toMatchObject({ role: "designer", host: host.id, model: host.model, endedAt: expect.any(String) });
    });
  });

  test("with role_hosts naming another host, --host wins for that start and leaves role_hosts unchanged", () => {
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    settings({ worker: "codex" });
    const { status, stdout, stderr, seen } = onHost(host, ["worker", `task_id=${task}`, "--host", host.id]);
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
    expect(seen.args).toContain(`task_id=${task}`);
    withStore((store) => {
      expect(readSettings(store).role_hosts).toEqual({ worker: "codex" });
      const [run] = store.listTaskRuns(task);
      expect(run).toMatchObject({ role: "worker", host: host.id, model: host.model });
    });
  });

  test("refuses a host the project is not set up for before any process starts, naming the hosts it can use", () => {
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    noRoleHosts();
    const told = path.join(project, "told.json");
    const env = withReplayingHost(project, host.program, { host: host.id, output: "", hooks: [], exitCode: 0, told }, process.env);
    const { status, stdout, stderr } = roleStart(["worker", `task_id=${task}`, "--host", "cursor"], env);
    expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
    expect(stderr).toContain('--host: the role worker\'s host must be a host set up in the project, claude-code or codex or antigravity, got "cursor"');
    expect(existsSync(told)).toBe(false);
    expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
  });
});

describe.skipIf(!POSIX)("a hosted model named for one start", () => {
  const [claude, codex, antigravity] = HOSTS as [Host, Host, Host];
  const STORED = { "claude-code": { worker: { model: "opus", effort: "high" } }, codex: { worker: { model: "gpt-6-luna", effort: "high" } }, antigravity: { worker: { model: "pro", effort: "medium" } } };
  const setUp = () => {
    writeSettings(project, { host_roles: Object.fromEntries(HOSTS.map(({ id }) => [id, "planner"])), role_models: STORED });
    return withStore((store) => appendOpenTask(store, project, PLANNER));
  };
  const workerOn = (host: Host, task: string, flags: string[], over: Partial<Replay> = {}) => onHost(host, ["worker", `task_id=${task}`, "--host", host.id, ...flags], over);
  const NAMED: [Host, string, string, string[], string[]][] = [
    [claude, "claude-haiku-5-5", "low", ["--model", "claude-haiku-5-5", "--effort", "low"], ["--model", "opus", "--effort", "high"]],
    [codex, "gpt-6.2-sol", "low", ["-m", "gpt-6.2-sol", "-c", "model_reasoning_effort=low"], ["-m", "gpt-6-luna", "-c", "model_reasoning_effort=high"]],
    [antigravity, "gemini-4-hydrogen-low", "low", ["--model", "gemini-4-hydrogen-low", "--effort", "low"], ["--model", "gemini-helium-medium", "--effort", "medium"]],
  ];

  for (const [host, model, effort, passed, stored] of NAMED) {
    test(`runs on it on ${host.id}, is recorded with it as no local start, and leaves the next start on role_models`, () => {
      const task = setUp();
      const config = path.join(project, ".tmb", "config.toml");
      const before = readFileSync(config, "utf8");
      const { status, stdout, stderr, seen } = workerOn(host, task, ["--model", model, "--effort", effort]);
      expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
      expect(seen.args.join("\n")).toContain(passed.join("\n"));
      expect(readFileSync(config, "utf8")).toBe(before);
      withStore((store) => {
        const [run] = store.listTaskRuns(task);
        expect(run).toMatchObject({ requestedModel: model, effort, model: host.model, host: host.id });
        expect(run!.provider).not.toBe("local");
        expect(store.sessionOf(host.id, hostRunSession(host.id))!.provider).not.toBe("local");
      });
      expect(workerOn(host, task, []).seen.args.join("\n")).toContain(stored.join("\n"));
    });
  }

  test("starts on a discovered Codex model outside the recommendations and records the selected pair", () => {
    const task = setUp();
    mkdirSync(path.join(project, ".codex"), { recursive: true });
    writeFileSync(path.join(project, ".codex", "models_cache.json"), JSON.stringify({
      models: [{ slug: "gpt-6.3-astra", supported_reasoning_levels: [{ effort: "medium" }] }],
    }));
    const { status, seen } = workerOn(codex, task, ["--model", "gpt-6.3-astra", "--effort", "medium"]);
    expect(status).toBe(0);
    expect(seen.args.join(" ")).toContain("-m gpt-6.3-astra -c model_reasoning_effort=medium");
    expect(withStore((store) => store.listTaskRuns(task))[0]).toMatchObject({ requestedModel: "gpt-6.3-astra", effort: "medium" });
  });

  test("the planner's task brief carries the range and the command on its own host", async () => {
    const task = setUp();
    const range = [{ model: "luna", effort: "medium" }, { model: "astra", effort: "high" }] as const;
    writeSettings(project, { host_roles: { codex: "planner" }, role_models: { codex: { worker: { model: "astra", effort: "medium", range } } } });
    const session = new ToolSession(project, "codex");
    try {
      const brief = await session.call("task_brief", { id: task });
      expect(brief.isError).toBeFalsy();
      const shown = JSON.parse((brief.content[0] as { text: string }).text);
      expect(shown.title).toBe("task");
      expect(shown.startOn).toMatchObject({
        host: "codex",
        modelRange: { preferred: { model: "astra", effort: "medium" }, minimum: range[0], maximum: range[1], between: ["sol"] },
      });
      expect(shown.startOn.argv.slice(-3)).toEqual([`task_id=${task}`, "--host", "codex"]);
    } finally {
      session.close();
    }
  });

  test("resolves the newest available Opus on a configured OpenRouter catalog and refuses an out-of-range effort-only override", () => {
    const task = setUp();
    const range = [{ model: "sonnet", effort: "medium" }, { model: "opus", effort: "medium" }] as const;
    const role_models = { codex: { worker: { model: "opus", effort: "medium", range } } };
    writeSettings(project, { host_roles: { codex: "planner" }, role_models });
    const home = path.join(project, ".codex");
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, "config.toml"), 'model_provider = "openrouter"\nmodel_catalog_json = "catalog.json"\n');
    writeFileSync(path.join(home, "catalog.json"), JSON.stringify({ data: [
      { id: "opus", created: 10 },
      { id: "anthropic/claude-opus-4.6", created: 10 },
      { id: "anthropic/claude-sonnet-4.6", created: 15 },
      { id: "anthropic/claude-opus-4.7", created: 20 },
      { id: "anthropic/claude-opus-4.8", created: 30, supported_reasoning_levels: [{ effort: "low" }] },
    ] }));
    const { status, seen } = workerOn(codex, task, ["--model", "opus", "--effort", "medium"]);
    expect(status).toBe(0);
    expect(seen.args.join(" ")).toContain("-m anthropic/claude-opus-4.7 -c model_reasoning_effort=medium");
    expect(withStore((store) => store.listTaskRuns(task))[0]).toMatchObject({ requestedModel: "anthropic/claude-opus-4.7", effort: "medium" });
    expect(withStore((store) => readSettings(store).role_models)).toEqual(role_models);

    const env = { ...process.env, CODEX_HOME: home };
    expect(roleStart(["worker", `task_id=${task}`, "--host", "codex", "--effort", "high"], env)).toMatchObject({ status: 1, stderr: expect.stringContaining("outside its range") });
    expect(workerOn(codex, task, ["--model", "anthropic/claude-opus-4.5", "--effort", "medium"]).seen.args.join(" ")).toContain("-m anthropic/claude-opus-4.5 -c model_reasoning_effort=medium");
  });

  test("--model alone runs at the role's stored effort", () => {
    const task = setUp();
    expect(workerOn(claude, task, ["--model", "claude-haiku-5-5"]).seen.args.join(" ")).toContain("--model claude-haiku-5-5 --effort high");
    expect(withStore((store) => store.listTaskRuns(task))[0]).toMatchObject({ requestedModel: "claude-haiku-5-5", effort: "high" });
  });

  test("--effort alone runs on the role's stored model", () => {
    const task = setUp();
    expect(workerOn(claude, task, ["--effort", "max"]).seen.args.join(" ")).toContain("--model opus --effort max");
    expect(withStore((store) => store.listTaskRuns(task))[0]).toMatchObject({ requestedModel: "opus", effort: "max" });
  });

  test("a start made inside a started role's session passes none of that start's model on, and is not refused as a local one", () => {
    const task = setUp();
    const outer = roleStartEnvironment({ line: "task_id=01MAB0000000000000000000AB", id: "outer", requestedModel: "claude-opus-5-5", effort: "max" }, project);
    const told = path.join(project, "told.json");
    const env = withReplayingHost(project, claude.program, { host: claude.id, output: readFileSync(hostRunFile(claude.id), "utf8"), hooks: [claude.start, claude.stop], exitCode: 0, told }, { ...process.env, ...outer });
    expect(roleStart(["worker", `task_id=${task}`, "--host", claude.id], env)).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
    expect(withStore((store) => store.listTaskRuns(task))[0]).toMatchObject({ requestedModel: "opus", effort: "high" });
  });

  test("a pair the host is known not to take is refused before the host starts, with no run", () => {
    const task = setUp();
    const told = path.join(project, "told.json");
    const refused = (host: Host, ...flags: string[]) => {
      const env = withReplayingHost(project, host.program, { host: host.id, output: "", hooks: [], exitCode: 0, told }, { ...process.env, CODEX_HOME: path.join(project, ".codex") });
      if (host.id === "antigravity") installedAgyModels();
      const { status, stdout, stderr } = roleStart(["worker", `task_id=${task}`, "--host", host.id, ...flags], env);
      expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
      return stderr;
    };
    const home = path.join(project, ".codex");
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, "config.toml"), 'model_catalog_json = "catalog.json"\n');
    writeFileSync(path.join(home, "catalog.json"), JSON.stringify({ models: [{ slug: "gpt-6.2-sol" }] }));
    expect(refused(codex, "--model", "gpt-none")).toContain('openai does not list the model "gpt-none"');
    expect(refused(antigravity, "--model", "gemini-4-neon-low", "--effort", "high")).toContain('does not run "gemini-4-neon-low" at the effort "high"; it would run at "low"');
    expect(refused(claude, "--effort", "turbo")).toContain('does not take the effort "turbo"; it takes low, medium, high, xhigh, max');
    expect(existsSync(told)).toBe(false);
    expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);
  });

  test("a model the host itself refuses ends the run with the host's reason, which the command prints", () => {
    const task = setUp();
    const reason = "There's an issue with the selected model (claude-none-1).";
    const output = `${JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: 404, result: reason, session_id: hostRunSession("claude-code") })}\n`;
    const { status, stderr } = workerOn(claude, task, ["--model", "claude-none-1"], { output, exitCode: 1 });
    expect(status).toBe(1);
    expect(stderr).toBe(`tmb role start: Claude Code reported: API error 404: ${reason}\n`);
    expect(withStore((store) => store.listTaskRuns(task))[0]).toMatchObject({ requestedModel: "claude-none-1", outcome: "stopped", stopCause: "failed", endedAt: expect.any(String) });
  });

  test("a full id the host answers with another model for is told on stderr, naming both; an alias and a dated form are not", () => {
    const run = (model: string, output?: string) => workerOn(claude, setUp(), ["--model", model], output === undefined ? {} : { output }).stderr;
    expect(run("claude-opus-5-5")).toBe("tmb role start: this start named the model claude-opus-5-5, and Claude Code reports that it ran on claude-haiku-5-5\n");
    expect(run("opus")).toBe("");
    const dated = readFileSync(hostRunFile("claude-code"), "utf8").replaceAll("claude-haiku-5-5", "claude-haiku-5-5-20261001");
    expect(run("claude-haiku-5-5", dated)).toBe("");
  });

  test("on Codex, whose output names no model, the model its session's rollout names is compared", () => {
    const day = path.join(project, ".codex", "sessions", "2026", "12", "24");
    mkdirSync(day, { recursive: true });
    const at = "2026-12-24T02:34:10.000Z";
    const usage = { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0, total_tokens: 15 };
    const rollout = [
      { timestamp: at, type: "session_meta", payload: { id: hostRunSession("codex"), model_provider: "openai" } },
      { timestamp: at, type: "turn_context", payload: { model: "gpt-6-luna", effort: "low" } },
      { timestamp: at, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: usage, last_token_usage: usage } } },
    ];
    writeFileSync(path.join(day, `rollout-2026-12-24T02-34-10-${hostRunSession("codex")}.jsonl`), rollout.map((line) => JSON.stringify(line)).join("\n"));
    expect(workerOn(codex, setUp(), ["--model", "gpt-6.2-sol"]).stderr).toContain("this start named the model gpt-6.2-sol, and Codex reports that it ran on gpt-6-luna");
    expect(workerOn(codex, setUp(), ["--model", "gpt-6-luna"]).stderr).toBe("");
  });
});

describe.skipIf(!POSIX)("Claude Code in a workspace of several repos", () => {
  const claude = HOSTS[0]!;

  test("passes --add-dir, tmb's hooks alone in --settings and tmb's tool server in --mcp-config for a worker in a worktree, and none for a created role in the project folder or in a single-repo project", () => {
    const task = withStore((store) => {
      store.createRole(PLANNER, { name: "designer", purpose: "Draws screens.", prompt: "You draw screens." });
      return appendOpenTask(store, project, PLANNER);
    });
    settings({ worker: "claude-code", designer: "claude-code" });
    adapterById("claude-code").setup(project, [process.execPath, CLI_ENTRY]);

    // Add a user env block and a user hook to .claude/settings.local.json; neither may reach the command.
    const settingsPath = path.join(project, ".claude", "settings.local.json");
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: Record<string, { matcher?: string; hooks: unknown[] }[]>; [key: string]: unknown };
    raw.env = { PRIVATE_KEY: "user-only" };
    raw.hooks.SessionStart!.unshift({ matcher: "startup", hooks: [{ type: "command", command: "echo user-hook" }] });
    writeFileSync(settingsPath, JSON.stringify(raw, null, 2));

    // Worker in a worktree inside the workspace (project is in no git work tree).
    const workerRun = onHost(claude, ["worker", `task_id=${task}`]);
    expect({ status: workerRun.status, stderr: workerRun.stderr }).toEqual({ status: 0, stderr: "" });
    const args = workerRun.seen.args;
    expect(args[args.indexOf("--add-dir") + 1]).toBe(project);
    const settingsArg = args[args.indexOf("--settings") + 1]!;
    expect(settingsArg).not.toContain("PRIVATE_KEY");
    expect(settingsArg).not.toContain("user-hook");
    expect(Object.keys(JSON.parse(settingsArg) as Record<string, unknown>)).toEqual(["hooks"]);
    const mcpArg = args[args.indexOf("--mcp-config") + 1]!;
    expect(JSON.parse(mcpArg)).toEqual({
      mcpServers: { tmb: { command: process.execPath, args: [CLI_ENTRY, "mcp", "--host", "claude-code"] } },
    });

    // Created role in the project folder itself needs none of those flags.
    const createdRun = onHost(claude, ["designer", "agent=designer", "Draw", "it."], {}, "");
    expect({ status: createdRun.status, stderr: createdRun.stderr }).toEqual({ status: 0, stderr: "" });
    for (const flag of ["--add-dir", "--settings", "--mcp-config"]) expect(createdRun.seen.args).not.toContain(flag);

    // Once the project folder itself is a git repo (single-repo project), a worker in a worktree needs none of those flags.
    gitRepo(project, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
    const singleRepoRun = onHost(claude, ["worker", `task_id=${task}`]);
    expect({ status: singleRepoRun.status, stderr: singleRepoRun.stderr }).toEqual({ status: 0, stderr: "" });
    for (const flag of ["--add-dir", "--settings", "--mcp-config"]) expect(singleRepoRun.seen.args).not.toContain(flag);
  });
});

describe("a role on a local model server through RoleStarter", () => {
  const LOCAL_HOST = "stand-in-local";
  const NO_SERVER_HOST = "stand-in-cloud";
  const HUMAN = { kind: "human" } as const;
  let server: ReturnType<typeof Bun.serve> | null = null;

  beforeEach(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/v1/models" && request.method === "GET") {
          return Response.json({ data: [{ id: "qwen3:8b" }, { id: "qwen3:latest" }, { id: "embed-only:latest" }] });
        }
        if (url.pathname === "/api/show" && request.method === "POST") {
          const { model } = (await request.json()) as { model: string };
          if (model === "embed-only:latest") return Response.json({ capabilities: ["completion"] });
          if (model === "qwen3:8b" || model === "qwen3:latest") return Response.json({ capabilities: ["completion", "tools"] });
          return new Response(null, { status: 404 });
        }
        return new Response(null, { status: 404 });
      },
    });
    registerHostModels(LOCAL_HOST, { knownModels: ["cloud-only"], takesServer: true });
    registerHostModels(NO_SERVER_HOST, { knownModels: ["cloud-only"] });
  });

  afterEach(() => {
    server?.stop(true);
    server = null;
    registerHostModels(LOCAL_HOST, {});
    registerHostModels(NO_SERVER_HOST, {});
  });

  const serverUrl = () => `http://127.0.0.1:${server!.port}`;

  /** Expects a local planner's session to hold no usage while it did no tmb work, then gives it work and raises its end again, as the host does after a resume. */
  function endWithWork(host: string, session: string, transcriptFile: string): void {
    withStore((store) => {
      const { id, cost, amount } = store.sessionOf(host, session)!;
      expect([cost, amount, store.modelRequests.requestsOf({ of: "session", id })]).toEqual([null, null, []]);
      workIn(store, host, session);
    });
    const ended = spawnSync(process.execPath, [CLI_ENTRY, "hook", "session-end", "--host", host], {
      cwd: project,
      env: withParentClimb({ ...process.env, ...localSessionEnvironment({ server: serverUrl(), model: "qwen3:8b", effort: "medium" }) }),
      input: JSON.stringify({ session_id: session, cwd: project, hook_event_name: "SessionEnd", transcript_path: transcriptFile }),
      encoding: "utf8",
    });
    expect(ended.status).toBe(0);
  }

  function standInAdapter(id: string, buildCommand: (role: RoleRun, prompt: string, folder: string) => HostCommand, reading: HostRunReading): HostAdapter {
    registerRoleCommand(id, (role, prompt, folder) => buildCommand(role, prompt, folder));
    const reader = (): HostRunReader => ({ read: (line) => line.startsWith("EVENT:"), end: () => reading });
    return {
      id,
      name: `Host ${id}`,
      command: process.execPath,
      roleCommand: (role: RoleRun, prompt: string, folder: string) => buildCommand(role, prompt, folder),
      runReader: reader,
    } as unknown as HostAdapter;
  }

  function localReading(hostSessionId: string, usedAt: string): HostRunReading {
    return {
      report: {
        hostSessionId,
        vendorReportedCost: { amount: 0.42, currency: "USD" },
        isError: false,
        error: null,
      },
      answer: "Done locally.",
      model: "claude-sonnet-5-5",
      provider: "anthropic",
      usage: [
        {
          model: "claude-sonnet-5-5",
          inputTokens: 120,
          outputTokens: 45,
          cacheReadTokens: 10,
          cacheWriteTokens: 0,
          firstUsedAt: usedAt,
          lastUsedAt: usedAt,
          parts: [{ firstUsedAt: usedAt, inputTokens: 120, outputTokens: 45, cacheReadTokens: 10, cacheWriteTokens: 0, tier: "standard", region: null, promptOver: null, promptUpTo: null }],
        },
      ],
      tools: { toolCalls: 1, tools: { bash: { calls: 1, resultChars: 12 } } },
      nestedTools: null,
    };
  }

  test("refuses before the host runs and before the record changes: no answer, unlisted model, model without tools, host without takesServer", async () => {
    const marker = path.join(project, "host-ran");
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { [LOCAL_HOST]: "planner", [NO_SERVER_HOST]: "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    const script = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");`;
    const localAdapter = standInAdapter(LOCAL_HOST, () => ({ argv: [process.execPath, "-e", script] }), localReading("s-1", new Date().toISOString()));
    const cloudAdapter = standInAdapter(NO_SERVER_HOST, () => ({ argv: [process.execPath, "-e", script] }), localReading("s-2", new Date().toISOString()));

    const runCase = async (request: Parameters<RoleStarter["start"]>[1]) => {
      const out: string[] = [];
      const err: string[] = [];
      const starter = new RoleStarter({ out: (line) => out.push(line), err: (line) => err.push(line) }, [localAdapter, cloudAdapter], { env: process.env, stdin: {}, readStdin: async () => "", once: () => {} });
      return { code: await starter.start(project, request), out, err };
    };

    const dead = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
    const deadUrl = `http://127.0.0.1:${dead.port}`;
    dead.stop(true);

    const noAnswer = await runCase({ role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST, server: deadUrl, model: "qwen3:8b" });
    expect(noAnswer.code).toBe(1);
    expect(noAnswer.err).toHaveLength(1);
    expect(noAnswer.err[0]).toContain(deadUrl);
    expect(noAnswer.err[0]).toMatch(/start the server/i);

    const missingModel = await runCase({ role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST, server: serverUrl(), model: "missing:7b" });
    expect(missingModel.code).toBe(1);
    expect(missingModel.err).toHaveLength(1);
    expect(missingModel.err[0]).toContain("missing:7b");
    expect(missingModel.err[0]).toContain("qwen3:8b");

    const noTools = await runCase({ role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST, server: serverUrl(), model: "embed-only:latest" });
    expect(noTools.code).toBe(1);
    expect(noTools.err).toHaveLength(1);
    expect(noTools.err[0]).toMatch(/cannot call tools/i);

    const noServerHost = await runCase({ role: "worker", prompt: `task_id=${task}`, host: NO_SERVER_HOST, server: serverUrl(), model: "qwen3:8b" });
    expect(noServerHost.code).toBe(1);
    expect(noServerHost.err).toHaveLength(1);
    expect(noServerHost.err[0]).toContain(`${NO_SERVER_HOST} takes no local server`);

    expect(existsSync(marker)).toBe(false);
    withStore((store) => {
      expect(store.listTaskRuns(task)).toEqual([]);
      expect(readSettings(store).role_models).toBeNull();
    });
  });

  test("starts a stand-in host with HostCommand.env applied last, and records a finished local run with provider local, no reported cost, and amount missing with no_price", async () => {
    const seenFile = path.join(project, "seen-env.json");
    const hostSessionId = "local-session-1";
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { [LOCAL_HOST]: "planner" });
      writeSetting(store, HUMAN, "role_models", { [LOCAL_HOST]: { worker: { model: "qwen3:8b", effort: "low", server: serverUrl() } } });
      store.prices.addPrices({
        prices: [
          {
            vendor: "anthropic",
            model: "claude-sonnet-5-5",
            kind: "input",
            cacheTtl: null,
            tier: "standard",
            promptOver: null,
            promptUpTo: null,
            region: null,
            amount: 3,
            currency: "USD",
            validFrom: "2025-01-01T00:00:00Z",
            validFromBasis: "announced",
            fetchedAt: "2026-01-01T00:00:00Z",
            source: "test",
          },
        ],
        days: [],
      }, store.modelRequests.modelsByProvider());
      return appendOpenTask(store, project, PLANNER);
    });

    const planner = withStore((store) => store.openSession({ host: "claude-code", hostSessionId: "planner", role: "planner" }));

    const usedAt = new Date().toISOString();
    const seenRuns: RoleRun[] = [];
    const enginePath = path.resolve(import.meta.dir, "../../../src/engine/index.ts");
    const childScript = `
      import { writeFileSync } from "node:fs";
      import { handleEvent, roleStartOf } from ${JSON.stringify(enginePath)};
      const start = roleStartOf(process.env);
      writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
        start,
        added: process.env.LOCAL_URL ?? null,
        overridden: process.env.OVERRIDE_ME ?? null,
        removed: Object.hasOwn(process.env, "STRIP_ME"),
        planners: ["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_HOST_SESSION_ID"].filter((name) => Object.hasOwn(process.env, name)),
      }));
      handleEvent({ type: "session-start", projectDir: ${JSON.stringify(project)}, unattended: false, host: ${JSON.stringify(LOCAL_HOST)}, hostSessionId: ${JSON.stringify(hostSessionId)}, folder: process.cwd(), start, prompt: start.line, requestedModel: "claude-sonnet-5-5" });
      console.log("EVENT:done");
    `;

    const adapter = standInAdapter(
      LOCAL_HOST,
      (role) => {
        seenRuns.push(role);
        return { argv: [process.execPath, "-e", childScript], env: { LOCAL_URL: role.server, OVERRIDE_ME: "from-command", STRIP_ME: undefined } };
      },
      localReading(hostSessionId, usedAt),
    );

    const out: string[] = [];
    const err: string[] = [];
    const starter = new RoleStarter(
      { out: (line) => out.push(line), err: (line) => err.push(line) },
      [adapter, adapterById("claude-code")],
      { env: { ...process.env, OVERRIDE_ME: "from-parent", STRIP_ME: "secret", CLAUDE_CODE_SESSION_ID: "planner", CLAUDE_CODE_HOST_SESSION_ID: "local_planner" }, stdin: {}, readStdin: async () => "", once: () => {} },
    );

    const code = await starter.start(project, { role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST });
    expect({ code, out, err }).toEqual({ code: 0, out: ["Done locally."], err: [] });
    expect(seenRuns).toEqual([
      expect.objectContaining({
        name: "worker",
        model: "qwen3:8b",
        effort: "low",
        server: serverUrl(),
        capabilities: ["read-files", "edit-files", "run-commands"],
        permissions: expect.arrayContaining(["record.read", "task.close", "code_graph.read"]),
      }),
    ]);
    expect(JSON.parse(readFileSync(seenFile, "utf8"))).toEqual({
      start: { line: `task_id=${task}`, id: expect.any(String), requestedModel: "qwen3:8b", effort: "low", local: true, options: { server: serverUrl(), model: "qwen3:8b", effort: "low" }, parent: planner },
      added: serverUrl(),
      overridden: "from-command",
      removed: false,
      planners: [],
    });

    withStore((store) => {
      const [run] = store.listTaskRuns(task);
      expect(run).toMatchObject({ role: "worker", host: LOCAL_HOST, requestedModel: "qwen3:8b", model: "qwen3:8b", effort: "low", provider: "local", vendorReportedCost: null, amountSource: null });
      expect(run!.cost).toEqual([expect.objectContaining({ model: "qwen3:8b", inputTokens: 120, outputTokens: 45, cacheReadTokens: 10, cacheWriteTokens: 0 })]);
      expect(run!.amount).toEqual({ lines: [], missing: [{ model: "qwen3:8b", day: usedAt.slice(0, 10), why: "no_price" }] });
      expect(store.sessionOf(LOCAL_HOST, hostSessionId)?.provider).toBe("local");
      expect(store.sessionOf(LOCAL_HOST, hostSessionId)?.parentId).toBe(planner);
    });
  });

  /** Runs a worker on a stand-in Ollama that stops for good when the host asks it for `/die`; `script` is what the host does after it claimed its run. */
  async function onStandInOllama(script: string) {
    const ollama = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const answers: Record<string, unknown> = {
          "/v1/models": { data: [{ id: "qwen3:8b", owned_by: "library" }] },
          "/api/version": { version: "0.40.8" },
          "/api/tags": { models: [{ name: "qwen3:8b", digest: "aa11", size: 5_200_000_000, details: { format: "gguf", parameter_size: "8.2B", quantization_level: "Q4_K_M" } }] },
          "/api/show": { capabilities: ["completion", "tools"], license: "BULK", parameters: "top_k 20", model_info: { "general.architecture": "qwen3", "qwen3.context_length": 40_960 } },
          "/api/ps": { models: [{ name: "qwen3:8b", size: 6_000, size_vram: 6_000, context_length: 32_768 }] },
        };
        const { pathname } = new URL(request.url);
        if (pathname === "/die") void ollama.stop(true);
        return pathname in answers ? Response.json(answers[pathname]) : new Response(null, { status: 404 });
      },
    });
    const address = `http://127.0.0.1:${ollama.port}`;
    const hostSessionId = "local-details";
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { [LOCAL_HOST]: "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    const childScript = `
      import { handleEvent, roleStartOf } from ${JSON.stringify(path.resolve(import.meta.dir, "../../../src/engine/index.ts"))};
      const start = roleStartOf(process.env);
      handleEvent({ type: "session-start", projectDir: ${JSON.stringify(project)}, unattended: false, host: ${JSON.stringify(LOCAL_HOST)}, hostSessionId: ${JSON.stringify(hostSessionId)}, folder: process.cwd(), start, prompt: start.line, requestedModel: "claude-sonnet-5-5" });
      const server = ${JSON.stringify(address)};
      ${script}
    `;
    const adapter = standInAdapter(LOCAL_HOST, () => ({ argv: [process.execPath, "-e", childScript] }), localReading(hostSessionId, new Date().toISOString()));
    const out: string[] = [];
    const err: string[] = [];
    try {
      const starter = new RoleStarter({ out: (line) => out.push(line), err: (line) => err.push(line) }, [adapter], { env: process.env, stdin: {}, readStdin: async () => "", once: () => {} });
      const code = await starter.start(project, { role: "worker", prompt: `task_id=${task}`, host: LOCAL_HOST, server: address, model: "qwen3:8b" });
      const stored = withStore((store) => {
        const [run] = store.listTaskRuns(task);
        const details = store.localRuns.get(run!.id);
        return { run, details, build: details?.buildId == null ? null : store.models.getBuild(details.buildId) };
      });
      return { ended: { code, out, err }, address, ...stored };
    } finally {
      ollama.stop(true);
    }
  }

  test("a run stores the build, server, settings and computer that served it", async () => {
    const { ended, address, run, details, build } = await onStandInOllama("");
    expect(ended).toEqual({ code: 0, out: ["Done locally."], err: [] });
    expect(run).toMatchObject({ model: "qwen3:8b", provider: "local" });
    expect(build).toMatchObject({ modelId: "qwen3:8b", digest: "aa11", quantization: "Q4_K_M", format: "gguf", sizeBytes: 5_200_000_000, parameterSize: "8.2B", architecture: "qwen3", maxContext: 40_960 });
    expect(details).toMatchObject({
      server: "Ollama",
      serverVersion: "0.40.8",
      serverEngine: null,
      serverAddress: address,
      contextWindow: 32_768,
      sampling: { top_k: 20 },
      gpuShare: 1,
      memoryBytes: expect.any(Number),
      os: expect.any(String),
      readTokensPerSecond: null,
      writeTokensPerSecond: null,
      loadMs: null,
      serverAnswer: { before: { "/api/version": { version: "0.40.8" } }, after: { "/api/ps": { models: [{ name: "qwen3:8b" }] } } },
    });
    expect(JSON.stringify(details)).not.toContain("BULK");
  });

  test("a run whose server dies after the start ends as before, with the host's exit code, and keeps what was said before it", async () => {
    const { ended, run, details, build } = await onStandInOllama("await fetch(server + '/die').catch(() => {}); process.exit(3);");
    expect(ended).toEqual({ code: 3, out: ["Done locally."], err: [] });
    expect(run).toMatchObject({ model: "qwen3:8b", provider: "local", endedAt: expect.any(String) });
    expect(build).toMatchObject({ digest: "aa11" });
    expect(details).toMatchObject({ server: "Ollama", serverVersion: "0.40.8", contextWindow: null, gpuShare: null, serverAnswer: { after: {} } });
  });

  test("relabeled transcript usage and no-effort local start do not inherit the header's effort or the host's provider", () => {
    const hostSessionId = "local-session-2";
    const usedAt = new Date().toISOString();
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { [LOCAL_HOST]: "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    const worktree = path.join(project, ".tmb", "worktrees", "a");
    const env = roleStartEnvironment({ line: `task_id=${task}`, id: "start-local-2", requestedModel: "qwen3:latest", local: true }, project);
    const start = roleStartOf(env)!;
    expect(start).toEqual({ line: `task_id=${task}`, id: "start-local-2", requestedModel: "qwen3:latest", local: true });

    handleEvent({ type: "session-start", projectDir: project, unattended: false, host: LOCAL_HOST, hostSessionId, folder: worktree, start, prompt: start.line, requestedModel: "claude-sonnet-5-5" });
    handleEvent({
      type: "main-agent-stop",
      projectDir: project,
      host: LOCAL_HOST,
      hostSessionId,
      read: () => ({
        cost: [
          {
            model: "claude-sonnet-5-5",
            inputTokens: 200,
            outputTokens: 80,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            firstUsedAt: usedAt,
            lastUsedAt: usedAt,
            parts: [{ firstUsedAt: usedAt, inputTokens: 200, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0, tier: "standard", region: null, promptOver: null, promptUpTo: null }],
          },
        ],
        provider: "anthropic",
      }),
    });

    recordHostRun({ projectDir: project, host: LOCAL_HOST, startId: "start-local-2", localModel: "qwen3:latest" }, localReading(hostSessionId, usedAt), { exitCode: 0, signal: null });

    withStore((store) => {
      const [run] = store.listTaskRuns(task);
      expect(run).toMatchObject({ requestedModel: "qwen3:latest", model: "qwen3:latest", effort: null, provider: "local", vendorReportedCost: null, amountSource: null, usageSource: "transcript" });
      expect(run!.cost).toEqual([expect.objectContaining({ model: "qwen3:latest", inputTokens: 200, outputTokens: 80 })]);
      expect(run!.amount).toEqual({ lines: [], missing: [{ model: "qwen3:latest", day: usedAt.slice(0, 10), why: "no_price" }] });
      expect(store.sessionOf(LOCAL_HOST, hostSessionId)?.provider).toBe("local");
    });
  });

  test.skipIf(!POSIX)("through `tmb role start` on claude-code, strips CLAUDE_CODE_ENTRYPOINT, CLAUDE_CODE_OAUTH_TOKEN, ANTHROPIC_CUSTOM_HEADERS and ANTHROPIC_API_KEY and passes the server address", async () => {
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    adapterById("claude-code").setup(project, [process.execPath, CLI_ENTRY]);
    const settingsPath = path.join(project, ".claude", "settings.local.json");
    const settingsBefore = readFileSync(settingsPath, "utf8");

    const seenFile = path.join(project, "claude-local-seen.json");
    const binDir = path.join(project, "local-claude-bin");
    mkdirSync(binDir, { recursive: true });
    const runnerScript = path.join(binDir, "stand-in.ts");
    const outputFile = hostRunFile("claude-code");
    const session = hostRunSession("claude-code");
    writeFileSync(
      runnerScript,
      `
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const cwd = process.cwd();
const hook = (name: string, payload: Record<string, unknown>) =>
  spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "claude-code"], { cwd, input: JSON.stringify(payload), encoding: "utf8" });
hook("session-start", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "SessionStart", transcript_path: "/none", source: "startup" });
hook("stop", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "Stop", transcript_path: "/none" });
writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
  args: process.argv.slice(2),
  hasEntrypoint: Object.hasOwn(process.env, "CLAUDE_CODE_ENTRYPOINT"),
  hasOauthToken: Object.hasOwn(process.env, "CLAUDE_CODE_OAUTH_TOKEN"),
  hasCustomHeaders: Object.hasOwn(process.env, "ANTHROPIC_CUSTOM_HEADERS"),
  apiKey: process.env.ANTHROPIC_API_KEY ?? null,
  baseUrl: process.env.ANTHROPIC_BASE_URL ?? null,
  authToken: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
  compactWindow: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? null,
  compactPct: process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE ?? null,
  maxOutputTokens: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS ?? null,
}));
process.stdout.write(readFileSync(${JSON.stringify(outputFile)}, "utf8"));
`,
    );
    const claudeBin = path.join(binDir, "claude");
    writeFileSync(claudeBin, `#!/bin/sh\nexec '${process.execPath}' '${runnerScript}' "$@"\n`);
    chmodSync(claudeBin, 0o755);

    const callerEnv = withParentClimb({
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      CLAUDE_CODE_ENTRYPOINT: "claude-desktop",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-user-secret",
      ANTHROPIC_CUSTOM_HEADERS: "x-gateway-key: user-secret",
      ANTHROPIC_API_KEY: "sk-ant-user-secret",
    }) as Record<string, string>;
    // Async spawn so this process's Bun.serve answers the child's pre-flight /v1/models check.
    const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", "worker", `task_id=${task}`, "--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b"], {
      cwd: project,
      env: callerEnv,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });

    const seen = JSON.parse(readFileSync(seenFile, "utf8")) as {
      args: string[];
      hasEntrypoint: boolean;
      hasOauthToken: boolean;
      hasCustomHeaders: boolean;
      apiKey: string | null;
      baseUrl: string | null;
      authToken: string | null;
      compactWindow: string | null;
      compactPct: string | null;
      maxOutputTokens: string | null;
    };
    expect(seen.hasEntrypoint).toBe(false);
    expect(seen.hasOauthToken).toBe(false);
    expect(seen.hasCustomHeaders).toBe(false);
    expect(seen.apiKey).toBe("");
    expect(seen.baseUrl).toBe(serverUrl());
    expect(seen.authToken).toBe("tmb-local");
    expect(seen.compactWindow).toBe("100000");
    expect(seen.compactPct).toBe("55");
    expect(seen.maxOutputTokens).toBe("12000");
    expect(seen.args[seen.args.indexOf("-p") + 1]).toBe(
      `task_id=${task}\n\nDo the whole task now, without asking anything except with mcp__tmb__question_ask. tmb's tools are named mcp__tmb__task_brief, mcp__tmb__task_history, mcp__tmb__task_close, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol, mcp__tmb__skill_search, mcp__tmb__question_ask. On each call to a tool of tmb's, pass role "worker". You are done only when task_close says the task is closed. Leave out each optional input of a tool that you do not need.`,
    );
    expect(seen.args[seen.args.indexOf("--model") + 1]).toBe("claude-opus-4-6");
    expect(seen.args).not.toContain("--effort");
    const inlineSettings = JSON.parse(seen.args[seen.args.indexOf("--settings") + 1]!) as { customHeadersHelper?: unknown; env?: Record<string, string> };
    expect(inlineSettings.customHeadersHelper).toBe("");
    expect(inlineSettings.env).toMatchObject({
      ANTHROPIC_BASE_URL: serverUrl(),
      ANTHROPIC_AUTH_TOKEN: "tmb-local",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_AUTO_COMPACT_WINDOW: "100000",
      CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "55",
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: "12000",
      CLAUDE_CODE_ENTRYPOINT: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      ANTHROPIC_CUSTOM_HEADERS: "",
      CLAUDE_CODE_USE_BEDROCK: "",
    });
    expect(readFileSync(settingsPath, "utf8")).toBe(settingsBefore);
  });

  test.skipIf(!POSIX)("through `tmb role start` on codex, passes local provider, model, effort and worker tools as -c overrides without writing config", async () => {
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { codex: "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    const codexHome = path.join(project, "codex-home");
    mkdirSync(codexHome, { recursive: true });
    const configPath = path.join(codexHome, "config.toml");
    const configBefore = `[mcp_servers.tmb]\ncommand = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(CLI_ENTRY)}, "mcp", "--host", "codex"]\n`;
    writeFileSync(configPath, configBefore);

    const seenFile = path.join(project, "codex-local-seen.json");
    const binDir = path.join(project, "local-codex-bin");
    mkdirSync(binDir, { recursive: true });
    const runnerScript = path.join(binDir, "stand-in.ts");
    const outputFile = hostRunFile("codex");
    const session = hostRunSession("codex");
    const rolloutFile = path.join(project, "codex-local-rollout.jsonl");
    writeFileSync(
      runnerScript,
      `
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const cwd = process.cwd();
const args = process.argv.slice(2);
const providerEntry = args.find((arg, i) => i > 0 && args[i - 1] === "-c" && arg.startsWith("model_provider="));
const providerId = providerEntry?.match(/^model_provider="([^"]+)"$/)?.[1] ?? null;
writeFileSync(${JSON.stringify(rolloutFile)}, JSON.stringify({ type: "session_meta", payload: { id: ${JSON.stringify(session)}, model_provider: providerId } }) + "\\n");
const hook = (name: string, payload: Record<string, unknown>) =>
  spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "codex"], { cwd, input: JSON.stringify(payload), encoding: "utf8" });
hook("session-start", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "SessionStart", transcript_path: ${JSON.stringify(rolloutFile)}, source: "startup" });
hook("stop", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "Stop", transcript_path: ${JSON.stringify(rolloutFile)} });
writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
  args,
  stdin: readFileSync(0, "utf8"),
}));
process.stdout.write(readFileSync(${JSON.stringify(outputFile)}, "utf8"));
`,
    );
    const codexBin = path.join(binDir, "codex");
    writeFileSync(codexBin, `#!/bin/sh\nexec '${process.execPath}' '${runnerScript}' "$@"\n`);
    chmodSync(codexBin, 0o755);

    const callerEnv = withParentClimb({
      ...process.env,
      CODEX_HOME: codexHome,
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
    }) as Record<string, string>;
    const child = Bun.spawn(
      [process.execPath, CLI_ENTRY, "role", "start", "worker", `task_id=${task}`, "--host", "codex", "--server", serverUrl(), "--model", "qwen3:8b", "--effort", "low"],
      {
        cwd: project,
        env: callerEnv,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });

    const seen = JSON.parse(readFileSync(seenFile, "utf8")) as { args: string[]; stdin: string };
    expect(seen.stdin).toBe(
      `task_id=${task}\n\nDo the whole task now, without asking anything except with mcp__tmb__question_ask. tmb's tools are named mcp__tmb__task_brief, mcp__tmb__task_history, mcp__tmb__task_close, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol, mcp__tmb__skill_search, mcp__tmb__question_ask. On each call to a tool of tmb's, pass role "worker". You are done only when task_close says the task is closed. Leave out each optional input of a tool that you do not need. Write a file with a short shell command, a few lines at a time, and do not use apply_patch.`,
    );
    expect(seen.args[seen.args.indexOf("-m") + 1]).toBe("qwen3:8b");
    const overrides: string[] = [];
    for (let i = 0; i < seen.args.length - 1; i++) if (seen.args[i] === "-c") overrides.push(seen.args[i + 1]!);
    expect(overrides).toContain("model_reasoning_effort=low");
    const providerMatch = overrides.map((o) => /^model_provider="([^"]+)"$/.exec(o)).find((m) => m !== null);
    expect(providerMatch).toBeDefined();
    const providerId = providerMatch![1]!;
    expect(providerId).toMatch(/^tmb_local_[A-Za-z0-9_]+$/);
    expect(overrides).toContain(`model_providers.${providerId}={name="tmb local",base_url="${serverUrl()}/v1",wire_api="responses"}`);
    expect(seen.args).toContain("--no-subagents");
    expect(overrides).not.toContain("agents.enabled=false");
    expect(overrides).toContain("features.multi_agent_v2=false");
    expect(overrides).toContain("features.goals=false");
    expect(overrides).toContain('web_search="disabled"');
    expect(overrides).toContain("model_context_window=64000");
    expect(overrides).toContain('mcp_servers.tmb.enabled_tools=["task_brief","task_history","task_close","code_graph_find","code_graph_symbol","skill_search","question_ask"]');
    expect(readFileSync(configPath, "utf8")).toBe(configBefore);
    withStore((store) => {
      const [run] = store.listTaskRuns(task);
      expect(run).toMatchObject({ role: "worker", host: "codex", requestedModel: "qwen3:8b", model: "qwen3:8b", effort: "low", provider: "local" });
      expect(store.sessionOf("codex", session)?.provider).toBe("local");
    });
  });

  test.skipIf(!POSIX)("refuses `tmb role start` inside a local role's session before anything is checked or recorded, and works without that environment", () => {
    const task = withStore((store) => appendOpenTask(store, project, PLANNER));
    const host = HOSTS[0]!;
    settings({ worker: host.id });
    const told = path.join(project, "told.json");
    const baseEnv = withReplayingHost(project, host.program, { host: host.id, output: readFileSync(hostRunFile(host.id), "utf8"), hooks: [host.start, host.stop], exitCode: 0, told }, process.env);
    const localEnv = { ...baseEnv, ...roleStartEnvironment({ line: `task_id=${task}`, id: "outer-local-start", requestedModel: "gpt-oss:20b", effort: "medium", local: true }, project) };

    const refused = roleStart(["worker", `task_id=${task}`], localEnv);
    expect({ status: refused.status, stdout: refused.stdout }).toEqual({ status: 1, stdout: "" });
    expect(refused.stderr.trim()).toBe("tmb role start: a role on a local model starts no other role; start it from the planner's session");
    expect(existsSync(told)).toBe(false);
    expect(withStore((store) => store.listTaskRuns(task))).toEqual([]);

    const allowed = roleStart(["worker", `task_id=${task}`], baseEnv);
    expect({ status: allowed.status, stdout: allowed.stdout, stderr: allowed.stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
    expect(existsSync(told)).toBe(true);
    expect(withStore((store) => store.listTaskRuns(task))).toHaveLength(1);
  });

  test("refuses inside a local role's environment before reading the record or checking the server", async () => {
    const emptyDir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-no-record-")));
    try {
      const out: string[] = [];
      const err: string[] = [];
      let fetched = false;
      const starter = new RoleStarter(
        { out: (line) => out.push(line), err: (line) => err.push(line) },
        [],
        {
          env: roleStartEnvironment({ line: "task_id=01MAB0000000000000000000AB", id: "local-1", requestedModel: "gpt-oss:20b", local: true }),
          stdin: {},
          readStdin: async () => "",
          once: () => {},
          fetch: async () => {
            fetched = true;
            return new Response("ok");
          },
        },
      );
      const code = await starter.start(emptyDir, { role: "worker", prompt: "task_id=01MAB0000000000000000000AB", host: LOCAL_HOST, server: serverUrl(), model: "qwen3:8b" });
      expect({ code, out, err, fetched }).toEqual({
        code: 1,
        out: [],
        err: ["tmb role start: a role on a local model starts no other role; start it from the planner's session"],
        fetched: false,
      });
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  test.skipIf(!POSIX)("starts an interactive local planner on claude-code with inherited stdio, manual mode, allowed tmb/role-start tools, scrubbed credentials, TMB_LOCAL_* env, no claimed run, and records local model/provider/no price", async () => {
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    adapterById("claude-code").setup(project, [process.execPath, CLI_ENTRY]);

    const seenFile = path.join(project, "planner-seen.json");
    const briefFile = path.join(project, "planner-brief.json");
    const transcriptFile = path.join(project, "planner-transcript.jsonl");
    const binDir = path.join(project, "local-planner-bin");
    mkdirSync(binDir, { recursive: true });
    const runnerScript = path.join(binDir, "stand-in.ts");
    const usedAt = new Date().toISOString();
    const session = "local-planner-session-1";
    // Transcript reports Claude Code's alias model and anthropic route; tmb must relabel to qwen3:8b + local with no price.
    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({ type: "api-request-route", provider: "anthropic" }),
        JSON.stringify({
          type: "assistant",
          timestamp: usedAt,
          message: {
            id: "msg_1",
            model: "claude-opus-4-6",
            usage: { input_tokens: 300, output_tokens: 90, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 },
          },
        }),
      ].join("\n") + "\n",
    );
    writeFileSync(
      runnerScript,
      `
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const cwd = process.cwd();
const hook = (name: string, payload: Record<string, unknown>) =>
  spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "claude-code"], { cwd, input: JSON.stringify(payload), encoding: "utf8" });
hook("session-start", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "SessionStart", transcript_path: ${JSON.stringify(transcriptFile)}, source: "startup", model: "claude-opus-4-6" });
hook("user-prompt-submit", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "UserPromptSubmit", transcript_path: ${JSON.stringify(transcriptFile)}, prompt: "hello" });
hook("session-end", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "SessionEnd", transcript_path: ${JSON.stringify(transcriptFile)} });
const mcpInput = [
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "claude-stand-in", version: "1.0.0" } } }),
  JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "task_brief", arguments: { id: ${JSON.stringify(task)}, role: "planner" } } }),
].join("\\n") + "\\n";
const mcp = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "mcp", "--host", "claude-code"], { cwd, env: process.env, input: mcpInput, encoding: "utf8", timeout: 15_000 });
const mcpLines = mcp.stdout.trim().split("\\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as { id?: number; result?: { content?: { text?: string }[] } });
writeFileSync(${JSON.stringify(briefFile)}, mcpLines.find((msg) => msg.id === 2)?.result?.content?.[0]?.text ?? "{}");
writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
  cwd,
  args: process.argv.slice(2),
  hasEntrypoint: Object.hasOwn(process.env, "CLAUDE_CODE_ENTRYPOINT"),
  hasOauthToken: Object.hasOwn(process.env, "CLAUDE_CODE_OAUTH_TOKEN"),
  hasCustomHeaders: Object.hasOwn(process.env, "ANTHROPIC_CUSTOM_HEADERS"),
  apiKey: process.env.ANTHROPIC_API_KEY ?? null,
  baseUrl: process.env.ANTHROPIC_BASE_URL ?? null,
  authToken: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
  compactWindow: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? null,
  simplePrompt: process.env.CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT ?? null,
  localServer: process.env.TMB_LOCAL_SERVER ?? null,
  localModel: process.env.TMB_LOCAL_MODEL ?? null,
  localEffort: process.env.TMB_LOCAL_EFFORT ?? null,
  hasStartId: Object.hasOwn(process.env, "TMB_START_ID"),
  hasStartModel: Object.hasOwn(process.env, "TMB_START_MODEL"),
}));
process.stdout.write("interactive-out\\n");
process.exit(42);
`,
    );
    const claudeBin = path.join(binDir, "claude");
    writeFileSync(claudeBin, `#!/bin/sh\nexec '${process.execPath}' '${runnerScript}' "$@"\n`);
    chmodSync(claudeBin, 0o755);

    const callerEnv = withParentClimb({
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      CLAUDE_CODE_ENTRYPOINT: "claude-desktop",
      CLAUDE_CODE_OAUTH_TOKEN: "oauth-user-secret",
      ANTHROPIC_CUSTOM_HEADERS: "x-gateway-key: user-secret",
      ANTHROPIC_API_KEY: "sk-ant-user-secret",
    }) as Record<string, string>;

    const child = Bun.spawn(
      [process.execPath, CLI_ENTRY, "role", "start", "planner", "--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b", "--effort", "medium", "plan", "this"],
      { cwd: project, env: callerEnv, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stdout, stderr }).toEqual({ status: 42, stdout: "interactive-out\n", stderr: "" });

    const seen = JSON.parse(readFileSync(seenFile, "utf8")) as Record<string, unknown>;
    expect(seen).toMatchObject({
      cwd: project,
      hasEntrypoint: false,
      hasOauthToken: false,
      hasCustomHeaders: false,
      apiKey: "",
      baseUrl: serverUrl(),
      authToken: "tmb-local",
      compactWindow: "100000",
      simplePrompt: "1",
      localServer: serverUrl(),
      localModel: "qwen3:8b",
      localEffort: "medium",
      hasStartId: false,
      hasStartModel: false,
    });
    const args = seen.args as string[];
    expect(args.slice(-2)).toEqual(["--", "plan this"]);
    expect(args).not.toContain("-p");
    expect(args).not.toContain("--agent");
    expect(args).not.toContain("--output-format");
    expect(args).not.toContain("--disable-slash-commands");
    expect(args[args.indexOf("--permission-mode") + 1]).toBe("manual");
    const allowed = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--"));
    expect(allowed[0]).toBe("mcp__tmb");
    const allowedPrefix = /^Bash\((.+) \*\)$/.exec(allowed[1] ?? "")?.[1];
    expect(allowedPrefix).toBeDefined();
    const brief = JSON.parse(readFileSync(briefFile, "utf8")) as { startOn?: { command: string } };
    expect(brief.startOn?.command.startsWith(`${allowedPrefix} `)).toBe(true);
    expect(args[args.indexOf("--tools") + 1]).toBe("Read,Edit,Write,Bash,Skill");
    expect(args[args.indexOf("--append-system-prompt") + 1]).toContain('pass role "planner"');

    endWithWork("claude-code", session, transcriptFile);
    // Record holds the planner's session with the server's model, provider local and no price, and no claimed run.
    withStore((store) => {
      const row = store.sessionOf("claude-code", session);
      expect(row).not.toBeNull();
      expect(row!.role).toBe("planner");
      expect(row!.provider).toBe("local");
      expect(row!.amountSource).toBeNull();
      expect(row!.cost).toEqual([expect.objectContaining({ model: "qwen3:8b", inputTokens: 300, outputTokens: 90, cacheReadTokens: 50, cacheWriteTokens: 0 })]);
      expect(row!.amount).toEqual({ lines: [], missing: [{ model: "qwen3:8b", day: usedAt.slice(0, 10), why: "no_price" }] });
      expect(store.claimedRun(row!.id)).toBeNull();
    });
  });

  test.skipIf(!POSIX)("starts an interactive local planner on codex with provider, planner tools, env_vars, session-start instruction, workspace-write, on-request approval, MCP startOn and local record", async () => {
    git(project, "init", "-q");
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { codex: "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    const codexHome = path.join(project, "codex-planner-home");
    mkdirSync(codexHome, { recursive: true });
    const configPath = path.join(codexHome, "config.toml");
    const configBefore = [
      'developer_instructions = "User note."',
      "",
      "[model_providers.tmb_local]",
      'name = "user"',
      'http_headers = { "x-user-secret" = "should-not-reach-server" }',
      "",
      "[mcp_servers.tmb]",
      `command = ${JSON.stringify(process.execPath)}`,
      `args = [${JSON.stringify(CLI_ENTRY)}, "mcp", "--host", "codex"]`,
      "",
    ].join("\n");
    writeFileSync(configPath, configBefore);

    const seenFile = path.join(project, "codex-planner-seen.json");
    const briefFile = path.join(project, "codex-planner-brief.json");
    const rolloutFile = path.join(project, "codex-planner-rollout.jsonl");
    const binDir = path.join(project, "local-codex-planner-bin");
    mkdirSync(binDir, { recursive: true });
    const runnerScript = path.join(binDir, "stand-in.ts");
    const usedAt = new Date().toISOString();
    const session = "codex-local-planner-session-1";
    writeFileSync(
      rolloutFile,
      [
        JSON.stringify({ type: "session_meta", payload: { id: session, model_provider: "openai" } }),
        JSON.stringify({ type: "turn_context", timestamp: usedAt, payload: { model: "gpt-6.2-sol", effort: "high" } }),
        JSON.stringify({ type: "event_msg", timestamp: usedAt, payload: { type: "token_count", info: { total_token_usage: { input_tokens: 250, cached_input_tokens: 50, output_tokens: 75 } } } }),
      ].join("\n") + "\n",
    );
    writeFileSync(
      runnerScript,
      `
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
const cwd = process.cwd();
const args = process.argv.slice(2);
const overrides: string[] = [];
for (let i = 0; i < args.length - 1; i++) if (args[i] === "-c") overrides.push(args[i + 1]!);

const hook = (name: string, payload: Record<string, unknown>) =>
  spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "codex"], { cwd, input: JSON.stringify(payload), encoding: "utf8" });
const startHook = hook("session-start", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "SessionStart", transcript_path: ${JSON.stringify(rolloutFile)}, source: "startup", model: "gpt-6.2-sol" });
hook("user-prompt-submit", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "UserPromptSubmit", transcript_path: ${JSON.stringify(rolloutFile)}, prompt: "plan this" });
hook("session-end", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "SessionEnd", transcript_path: ${JSON.stringify(rolloutFile)} });

// Simulate Codex launching tmb's MCP server with only PATH and the env_vars named on mcp_servers.tmb.
const envVarsOverride = overrides.find((o) => o.startsWith("mcp_servers.tmb.env_vars="));
const parsedEnvVars = envVarsOverride ? (Bun.TOML.parse(envVarsOverride) as { mcp_servers: { tmb: { env_vars: string[] } } }).mcp_servers.tmb.env_vars : [];
const mcpEnv: Record<string, string> = { PATH: process.env.PATH ?? "" };
for (const name of parsedEnvVars) {
  if (process.env[name] !== undefined) mcpEnv[name] = process.env[name]!;
}
const mcpInput = [
  JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "codex-stand-in", version: "1.0.0" } } }),
  JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "task_brief", arguments: { id: ${JSON.stringify(task)}, role: "planner" } } }),
].join("\\n") + "\\n";
const mcp = spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "mcp", "--host", "codex"], { cwd, env: mcpEnv, input: mcpInput, encoding: "utf8", timeout: 15_000 });
const lines = mcp.stdout.trim().split("\\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as { id?: number; result?: { content?: { text?: string }[] } });
const callReply = lines.find((msg) => msg.id === 2);
writeFileSync(${JSON.stringify(briefFile)}, callReply?.result?.content?.[0]?.text ?? "{}");

writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
  cwd,
  args,
  overrides,
  sessionStart: startHook.stdout,
  localServer: process.env.TMB_LOCAL_SERVER ?? null,
  localModel: process.env.TMB_LOCAL_MODEL ?? null,
  localEffort: process.env.TMB_LOCAL_EFFORT ?? null,
  hasStartId: Object.hasOwn(process.env, "TMB_START_ID"),
  hasStartModel: Object.hasOwn(process.env, "TMB_START_MODEL"),
}));
process.stdout.write("codex-interactive-out\\n");
process.exit(37);
`,
    );
    const codexBin = path.join(binDir, "codex");
    writeFileSync(codexBin, `#!/bin/sh\nexec '${process.execPath}' '${runnerScript}' "$@"\n`);
    chmodSync(codexBin, 0o755);

    const callerEnv = withParentClimb({
      ...process.env,
      CODEX_HOME: codexHome,
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
    }) as Record<string, string>;

    const child = Bun.spawn(
      [process.execPath, CLI_ENTRY, "role", "start", "planner", "--host", "codex", "--server", serverUrl(), "--model", "qwen3:8b", "--effort", "medium", "--", "--help", "plan"],
      { cwd: project, env: callerEnv, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stdout, stderr }).toEqual({ status: 37, stdout: "codex-interactive-out\n", stderr: "" });
    expect(readFileSync(configPath, "utf8")).toBe(configBefore);

    const seen = JSON.parse(readFileSync(seenFile, "utf8")) as {
      cwd: string;
      args: string[];
      overrides: string[];
      sessionStart: string;
      localServer: string | null;
      localModel: string | null;
      localEffort: string | null;
      hasStartId: boolean;
      hasStartModel: boolean;
    };
    expect(seen).toMatchObject({
      cwd: project,
      localServer: serverUrl(),
      localModel: "qwen3:8b",
      localEffort: "medium",
      hasStartId: false,
      hasStartModel: false,
    });
    expect(seen.args).not.toContain("exec");
    expect(seen.args).not.toContain("--json");
    expect(seen.args.slice(-2)).toEqual(["--", "--help plan"]);
    expect(seen.args[seen.args.indexOf("-m") + 1]).toBe("qwen3:8b");
    expect(seen.args[seen.args.indexOf("-s") + 1]).toBe("workspace-write");
    expect(seen.overrides).toContain("model_reasoning_effort=medium");
    expect(seen.overrides).toContain('approval_policy="on-request"');
    expect(seen.overrides).toContain("agents.enabled=false");
    expect(seen.overrides).toContain("features.multi_agent_v2=false");
    expect(seen.overrides).toContain("features.goals=false");
    expect(seen.overrides).toContain('web_search="disabled"');
    expect(seen.overrides).toContain("model_context_window=64000");
    expect(seen.overrides).toContain('mcp_servers.tmb.env_vars=["TMB_LOCAL_SERVER","TMB_LOCAL_MODEL","TMB_LOCAL_EFFORT"]');
    expect(seen.overrides.some((o) => o.startsWith("mcp_servers.tmb.enabled_tools="))).toBe(true);
    expect(seen.overrides.some((o) => o.startsWith("sandbox_workspace_write.writable_roots="))).toBe(true);

    const providerMatch = seen.overrides.map((o) => /^model_provider="([^"]+)"$/.exec(o)).find((m) => m !== null);
    expect(providerMatch).toBeDefined();
    const providerId = providerMatch![1]!;
    expect(providerId).toMatch(/^tmb_local_[0-9a-f]+$/);
    expect(providerId).not.toBe("tmb_local");
    const providerTable = seen.overrides.find((o) => o.startsWith(`model_providers.${providerId}=`))!;
    expect(providerTable).toBe(`model_providers.${providerId}={name="tmb local",base_url="${serverUrl()}/v1",wire_api="responses"}`);
    expect(providerTable).not.toMatch(/api_key|env_key|requires_openai_auth|http_headers/);

    expect(seen.args.some((arg) => arg.includes("developer_instructions"))).toBe(false);
    expect(seen.sessionStart).toContain('pass role "planner"');
    expect(seen.sessionStart).toContain("escalated permissions");
    expect(seen.sessionStart).not.toContain("spawn_agent");

    // Brief read through the MCP server with only env_vars forwarded carries startOn on codex with the session's server, model and effort.
    const brief = JSON.parse(readFileSync(briefFile, "utf8")) as { startOn?: { host: string; argv: string[] } };
    expect(brief.startOn?.host).toBe("codex");
    expect(brief.startOn?.argv.slice(-12)).toEqual([
      "role",
      "start",
      "worker",
      `task_id=${task}`,
      "--host",
      "codex",
      "--server",
      serverUrl(),
      "--model",
      "qwen3:8b",
      "--effort",
      "medium",
    ]);

    endWithWork("codex", session, rolloutFile);
    // Record holds the Codex planner's session with the server's model, provider local and no price, and no claimed run.
    withStore((store) => {
      const row = store.sessionOf("codex", session);
      expect(row).not.toBeNull();
      expect(row!.role).toBe("planner");
      expect(row!.provider).toBe("local");
      expect(row!.amountSource).toBeNull();
      expect(row!.cost).toEqual([expect.objectContaining({ model: "qwen3:8b", inputTokens: 200, cacheReadTokens: 50, outputTokens: 75, cacheWriteTokens: 0 })]);
      expect(row!.amount).toEqual({ lines: [], missing: [{ model: "qwen3:8b", day: usedAt.slice(0, 10), why: "no_price" }] });
      expect(store.claimedRun(row!.id)).toBeNull();
    });
  });

  test.skipIf(!POSIX)("planner start refuses missing options, --review, a down server, Antigravity and inside a local role start, each with one line, and usage names Codex", async () => {
    withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", codex: "planner", antigravity: "planner" });
    });
    const runPlanner = async (args: string[], extraEnv: Record<string, string> = {}) => {
      const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", "planner", ...args], {
        cwd: project,
        env: withParentClimb({ ...process.env, ...extraEnv }) as Record<string, string>,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
      const lines = stderr.trim().split("\n").filter((line) => line !== "");
      return { status, stdout, stderr: stderr.trim(), lineCount: lines.length };
    };

    const noHost = await runPlanner(["--server", serverUrl(), "--model", "qwen3:8b"]);
    expect(noHost.status).toBe(1);
    expect(noHost.lineCount).toBe(1);
    expect(noHost.stderr).toContain("--host");

    const noServerOrModel = await runPlanner(["--host", "claude-code"]);
    expect(noServerOrModel.status).toBe(1);
    expect(noServerOrModel.lineCount).toBe(1);
    expect(noServerOrModel.stderr).toContain("--server");

    const noModel = await runPlanner(["--host", "claude-code", "--server", serverUrl()]);
    expect(noModel.status).toBe(1);
    expect(noModel.lineCount).toBe(1);
    expect(noModel.stderr).toContain("--model");

    const noServer = await runPlanner(["--host", "claude-code", "--model", "qwen3:8b"]);
    expect(noServer.status).toBe(1);
    expect(noServer.lineCount).toBe(1);
    expect(noServer.stderr).toContain("--server");

    const withReview = await runPlanner(["--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b", "--review", "standard"]);
    expect(withReview.status).toBe(1);
    expect(withReview.lineCount).toBe(1);
    expect(withReview.stderr).toContain("only the reviewer takes a review");

    const antigravity = await runPlanner(["--host", "antigravity", "--server", serverUrl(), "--model", "qwen3:8b"]);
    expect(antigravity.status).toBe(1);
    expect(antigravity.lineCount).toBe(1);
    expect(antigravity.stderr).toMatch(/takes no local server/i);

    const help = Bun.spawn([process.execPath, CLI_ENTRY, "role", "--help"], {
      cwd: project,
      env: withParentClimb({ ...process.env }) as Record<string, string>,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [helpStatus, helpOut] = await Promise.all([help.exited, new Response(help.stdout).text()]);
    expect(helpStatus).toBe(0);
    expect(helpOut).toContain("Codex");
    expect(helpOut).toContain('approval_policy="on-request"');
    expect(helpOut.replace(/\s+/g, " ")).toContain("it leaves out only the definitions: the planner reaches each one its role may use by name with tool_call");
    expect(helpOut).toContain("own local server or range takes priority");
    expect(helpOut).not.toMatch(/not built/i);

    const serverDown = await runPlanner(["--host", "claude-code", "--server", "http://127.0.0.1:1", "--model", "qwen3:8b"]);
    expect(serverDown.status).toBe(1);
    expect(serverDown.lineCount).toBe(1);
    expect(serverDown.stderr).toContain("http://127.0.0.1:1");

    const insideLocal = await runPlanner(
      ["--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b"],
      roleStartEnvironment({ line: "task_id=01MAB0000000000000000000AB", id: "local-outer", requestedModel: "qwen3:8b", local: true }),
    );
    expect(insideLocal.status).toBe(1);
    expect(insideLocal.lineCount).toBe(1);
    expect(insideLocal.stderr).toContain("starts no other role");
  });

  test.skipIf(!POSIX)("inside a local planner session, a typed `tmb role start` with no --server uses the session's server, model and effort, and strips TMB_LOCAL_* from the child", async () => {
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
      return appendOpenTask(store, project, PLANNER);
    });
    adapterById("claude-code").setup(project, [process.execPath, CLI_ENTRY]);

    const seenFile = path.join(project, "worker-from-planner.json");
    const binDir = path.join(project, "local-worker-bin");
    mkdirSync(binDir, { recursive: true });
    const runnerScript = path.join(binDir, "stand-in.ts");
    const outputFile = hostRunFile("claude-code");
    const session = hostRunSession("claude-code");
    writeFileSync(
      runnerScript,
      `
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const cwd = process.cwd();
const hook = (name: string, payload: Record<string, unknown>) =>
  spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI_ENTRY)}, "hook", name, "--host", "claude-code"], { cwd, input: JSON.stringify(payload), encoding: "utf8" });
hook("session-start", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "SessionStart", transcript_path: "/none", source: "startup" });
hook("stop", { session_id: ${JSON.stringify(session)}, cwd, hook_event_name: "Stop", transcript_path: "/none" });
writeFileSync(${JSON.stringify(seenFile)}, JSON.stringify({
  baseUrl: process.env.ANTHROPIC_BASE_URL ?? null,
  startModel: process.env.TMB_START_MODEL ?? null,
  startEffort: process.env.TMB_START_EFFORT ?? null,
  hasLocalServer: Object.hasOwn(process.env, "TMB_LOCAL_SERVER"),
  hasLocalModel: Object.hasOwn(process.env, "TMB_LOCAL_MODEL"),
  hasLocalEffort: Object.hasOwn(process.env, "TMB_LOCAL_EFFORT"),
}));
process.stdout.write(readFileSync(${JSON.stringify(outputFile)}, "utf8"));
`,
    );
    const claudeBin = path.join(binDir, "claude");
    writeFileSync(claudeBin, `#!/bin/sh\nexec '${process.execPath}' '${runnerScript}' "$@"\n`);
    chmodSync(claudeBin, 0o755);

    const plannerEnv = withParentClimb({
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
      ...localSessionEnvironment({ server: serverUrl(), model: "qwen3:8b", effort: "low" }),
    }) as Record<string, string>;

    const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", "worker", `task_id=${task}`, "--host", "claude-code"], {
      cwd: project,
      env: plannerEnv,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stdout, stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });

    expect(JSON.parse(readFileSync(seenFile, "utf8"))).toEqual({
      baseUrl: serverUrl(),
      startModel: "qwen3:8b",
      startEffort: "low",
      hasLocalServer: false,
      hasLocalModel: false,
      hasLocalEffort: false,
    });
    expect(localSessionOf(plannerEnv)).toEqual({ server: serverUrl(), model: "qwen3:8b", effort: "low" });

    withStore((store) => {
      const [run] = store.listTaskRuns(task);
      expect(run).toMatchObject({ role: "worker", host: "claude-code", requestedModel: "qwen3:8b", model: "qwen3:8b", effort: "low", provider: "local", amountSource: null });
    });
  });

  test.skipIf(!POSIX)("a local planner and a local role on Claude Code strip every listed variable and unknown ANTHROPIC_* from the child env and blank apiKeyHelper and every listed variable in --settings, while a hosted role keeps them unchanged", async () => {
    const task = withStore((store) => {
      writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
      writeSetting(store, HUMAN, "role_hosts", { worker: "claude-code" });
      return appendOpenTask(store, project, PLANNER);
    });
    adapterById("claude-code").setup(project, [process.execPath, CLI_ENTRY]);

    const LISTED_SCRUBBED = [
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_FOUNDRY",
      "CLAUDE_CODE_USE_MANTLE",
      "CLAUDE_CODE_USE_ANTHROPIC_AWS",
      "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
      "CLAUDE_CODE_USE_GATEWAY",
      "ANTHROPIC_CUSTOM_HEADERS",
      "ANTHROPIC_BETAS",
      "CLAUDE_CODE_EXTRA_BODY",
      "CLAUDE_CODE_EXTRA_METADATA",
      "ANTHROPIC_UNIX_SOCKET",
      "ANTHROPIC_PROFILE",
      "ANTHROPIC_IDENTITY_TOKEN",
      "ANTHROPIC_IDENTITY_TOKEN_FILE",
      "ANTHROPIC_FEDERATION_RULE_ID",
      "ANTHROPIC_AWS_API_KEY",
      "ANTHROPIC_FOUNDRY_API_KEY",
      "ANTHROPIC_FOUNDRY_AUTH_TOKEN",
      "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
      "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
      "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
      "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
      "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
      "CLAUDE_CODE_HOST_CREDS_FILE",
      "CLAUDE_CODE_HOST_GATEWAY_KEY_HELPER",
      "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
      "ANTHROPIC_MODEL",
      "ANTHROPIC_DEFAULT_MODEL",
      "ANTHROPIC_DEFAULT_OPUS_MODEL",
      "ANTHROPIC_DEFAULT_SONNET_MODEL",
      "ANTHROPIC_DEFAULT_HAIKU_MODEL",
      "ANTHROPIC_DEFAULT_FABLE_MODEL",
      "ANTHROPIC_CUSTOM_MODEL_OPTION",
      "CLAUDE_CODE_SUBAGENT_MODEL",
      "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
    ] as const;
    const UNKNOWN_ANTHROPIC = "ANTHROPIC_FUTURE_UNKNOWN_CREDENTIAL";

    const binDir = path.join(project, "scrub-claude-bin");
    mkdirSync(binDir, { recursive: true });
    const runnerScript = path.join(binDir, "stand-in.ts");
    const outputFile = hostRunFile("claude-code");
    writeFileSync(
      runnerScript,
      `
import { readFileSync, writeFileSync } from "node:fs";
writeFileSync(process.env.TMB_TEST_CAPTURE!, JSON.stringify({ args: process.argv.slice(2), env: process.env }));
if (process.argv.includes("-p")) process.stdout.write(readFileSync(${JSON.stringify(outputFile)}, "utf8"));
`,
    );
    const claudeBin = path.join(binDir, "claude");
    writeFileSync(claudeBin, `#!/bin/sh\nexec '${process.execPath}' '${runnerScript}' "$@"\n`);
    chmodSync(claudeBin, 0o755);

    const leakedEnv: Record<string, string> = {
      ...Object.fromEntries(LISTED_SCRUBBED.map((name) => [name, `leaked-${name}`])),
      [UNKNOWN_ANTHROPIC]: "leaked-future-secret",
      ANTHROPIC_API_KEY: "sk-ant-user-secret",
    };

    const runWithCapture = async (args: string[], extraEnv: Record<string, string> = {}) => {
      const captureFile = path.join(project, `capture-${Math.random().toString(16).slice(2)}.json`);
      const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", ...args], {
        cwd: project,
        env: withParentClimb({
          ...process.env,
          ...leakedEnv,
          ...extraEnv,
          TMB_TEST_CAPTURE: captureFile,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}`,
        }) as Record<string, string>,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const status = await child.exited;
      if (!existsSync(captureFile)) throw new Error(await new Response(child.stderr).text());
      return { status, captured: JSON.parse(readFileSync(captureFile, "utf8")) as { args: string[]; env: Record<string, string> } };
    };

    // Local planner and local worker: every listed name and unknown ANTHROPIC_* are absent from child env and blank in --settings.
    for (const args of [
      ["planner", "--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b"],
      ["worker", `task_id=${task}`, "--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b"],
    ]) {
      const { status, captured } = await runWithCapture(args);
      expect(status).toBe(0);
      expect(Object.hasOwn(captured.env, UNKNOWN_ANTHROPIC)).toBe(false);
      expect(captured.env.ANTHROPIC_BASE_URL).toBe(serverUrl());
      expect(captured.env.ANTHROPIC_AUTH_TOKEN).toBe("tmb-local");
      expect(captured.env.ANTHROPIC_API_KEY).toBe("");
      const settingsIdx = captured.args.indexOf("--settings");
      expect(settingsIdx).toBeGreaterThan(-1);
      const settings = JSON.parse(captured.args[settingsIdx + 1]!) as { apiKeyHelper?: unknown; customHeadersHelper?: unknown; env: Record<string, unknown> };
      expect(settings.apiKeyHelper).toBe("");
      expect(settings.customHeadersHelper).toBe("");
      for (const name of LISTED_SCRUBBED) {
        expect(Object.hasOwn(captured.env, name)).toBe(false);
        expect(settings.env[name]).toBe("");
      }
    }

    // Hosted worker: command and inherited environment stay unchanged (workspace --settings carries hooks alone, no credential blanking or model override).
    const hosted = await runWithCapture(["worker", `task_id=${task}`, "--host", "claude-code"]);
    expect(hosted.status).toBe(0);
    expect(hosted.captured.args[hosted.captured.args.indexOf("--model") + 1]).toBe("opus");
    expect(hosted.captured.args).not.toContain("--strict-mcp-config");
    const hostedSettingsIdx = hosted.captured.args.indexOf("--settings");
    if (hostedSettingsIdx !== -1) {
      const hostedSettings = JSON.parse(hosted.captured.args[hostedSettingsIdx + 1]!) as Record<string, unknown>;
      expect(Object.keys(hostedSettings)).toEqual(["hooks"]);
    }
    expect(hosted.captured.env[UNKNOWN_ANTHROPIC]).toBe("leaked-future-secret");
    expect(hosted.captured.env.ANTHROPIC_API_KEY).toBe("sk-ant-user-secret");
    for (const name of LISTED_SCRUBBED) {
      expect(hosted.captured.env[name]).toBe(`leaked-${name}`);
    }

    const bounded = { model: "opus", effort: "medium" };
    withStore((store) => writeSetting(store, HUMAN, "role_models", { "claude-code": { worker: { ...bounded, range: [bounded, bounded] } } }));
    const hostedFromLocal = await runWithCapture(["worker", `task_id=${task}`], {
      ...Object.fromEntries(LISTED_SCRUBBED.map((name) => [name, ""])),
      ...localSessionEnvironment({ server: serverUrl(), model: "qwen3:8b" }),
      ANTHROPIC_BASE_URL: serverUrl(),
      ANTHROPIC_AUTH_TOKEN: "tmb-local",
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "1",
    });
    expect(hostedFromLocal.status).toBe(0);
    expect(hostedFromLocal.captured.args.join(" ")).toContain("--model opus --effort medium");
    for (const name of ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT"]) {
      expect(Object.hasOwn(hostedFromLocal.captured.env, name)).toBe(false);
    }

    // Nested local planner started without --effort keeps no TMB_LOCAL_* of the outer local session.
    const nested = await runWithCapture(
      ["planner", "--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b"],
      localSessionEnvironment({ server: "http://127.0.0.1:19999", model: "outer-model", effort: "high" }),
    );
    expect(nested.status).toBe(0);
    expect(nested.captured.env.TMB_LOCAL_SERVER).toBe(serverUrl());
    expect(nested.captured.env.TMB_LOCAL_MODEL).toBe("qwen3:8b");
    expect(Object.hasOwn(nested.captured.env, "TMB_LOCAL_EFFORT")).toBe(false);

    // One-word opening prompt on Claude Code gets a trailing newline after `--`; multi-word stays unchanged.
    const oneWord = await runWithCapture(["planner", "--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b", "mcp"]);
    expect(oneWord.status).toBe(0);
    expect(oneWord.captured.args.slice(-2)).toEqual(["--", "mcp\n"]);

    const optionLike = await runWithCapture(["planner", "--host", "claude-code", "--server", serverUrl(), "--model", "qwen3:8b", "--", "-", "list", "issues"]);
    expect(optionLike.status).toBe(0);
    expect(optionLike.captured.args.slice(-2)).toEqual(["--", "- list issues"]);
  });

  for (const [reviewer, other, label] of [
    [HOSTS[1]!, HOSTS[0]!, "Codex (codex)"],
    [HOSTS[0]!, HOSTS[1]!, "Claude Code (claude-code)"],
  ] as const) {
    test.skipIf(!POSIX)(`refuses a local planner on ${reviewer.id} when set up as the project's reviewer without starting it, while ${other.id} and a reviewer start on ${reviewer.id} work as before`, async () => {
      gitRepo(project, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
      const baseCommit = git(project, "rev-parse", "main");
      git(project, "checkout", "-b", "feat/x");
      git(project, "commit", "--allow-empty", "-m", "work");
      const tip = git(project, "rev-parse", "feat/x");
      git(project, "checkout", "main");
      withStore((store) => {
        writeSetting(store, HUMAN, "host_roles", { [reviewer.id]: "reviewer", [other.id]: "planner" });
        const featureId = store.createFeature(PLANNER, { name: "feat/x", baseBranch: "main", baseCommit });
        const issue = store.createIssue(PLANNER, { title: "goal" });
        store.appendTask(PLANNER, { issueId: issue, featureId, title: "done", spec: "{}", state: "done", commitSha: tip, baseCommit });
      });
      const briefOut: string[] = [];
      expect(await new FeatureCommand({ output: { out: (text) => briefOut.push(text), err: () => {} }, cwd: () => project }).run(["brief", "feat/x", "--json"])).toBe(0);
      const reviewWorktree = (JSON.parse(briefOut.join("\n")) as { worktree: string }).worktree;

      const codexHome = path.join(project, "codex-home");
      mkdirSync(codexHome, { recursive: true });
      const binDir = path.join(project, "reviewer-host-bin");
      mkdirSync(binDir, { recursive: true });
      const markerOf = (program: string) => path.join(project, `ran-${program}`);
      for (const program of ["claude", "codex"]) {
        const bin = path.join(binDir, program);
        writeFileSync(bin, `#!/bin/sh\necho ran > ${JSON.stringify(markerOf(program))}\nexit 0\n`);
        chmodSync(bin, 0o755);
      }

      const runCli = async (args: string[]) => {
        const child = Bun.spawn([process.execPath, CLI_ENTRY, "role", "start", ...args], {
          cwd: project,
          env: withParentClimb({ ...process.env, CODEX_HOME: codexHome, PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ""}` }) as Record<string, string>,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        });
        const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        return { status, stdout, stderr: stderr.trim() };
      };

      const refusedStart = await runCli(["planner", "--host", reviewer.id, "--server", serverUrl(), "--model", "qwen3:8b"]);
      expect(refusedStart).toEqual({
        status: 1,
        stdout: "",
        stderr: `tmb role start: ${label} is set up as this project's reviewer, so it cannot start the planner; start the planner on another host`,
      });
      expect(existsSync(markerOf(reviewer.program))).toBe(false);

      const allowedPlanner = await runCli(["planner", "--host", other.id, "--server", serverUrl(), "--model", "qwen3:8b"]);
      expect(allowedPlanner).toEqual({ status: 0, stdout: "", stderr: "" });
      expect(existsSync(markerOf(other.program))).toBe(true);

      const reviewerStart = onHost(reviewer, ["reviewer", "feature=feat/x", "--review", "standard", "--host", reviewer.id]);
      expect({ status: reviewerStart.status, stdout: reviewerStart.stdout, stderr: reviewerStart.stderr }).toEqual({ status: 0, stdout: ANSWER, stderr: "" });
      expect(reviewerStart.seen.cwd).toBe(reviewWorktree);
      expect(reviewerStart.seen.answers[0]).toContain("You are the reviewer");
    });
  }
});

describe.skipIf(!POSIX)("subscription dispatch", () => {
  const planner = { ...PLANNER, host: "codex" };
  const host_roles = { codex: "planner", "claude-code": "planner" } as const;
  const pair = { model: "sonnet", effort: "high" };
  let used: number;
  let probes: string[];
  let errors: string[];
  let starter: RoleStarter;
  beforeEach(() => {
    used = 5;
    probes = [];
    errors = [];
    for (const program of ["claude", "codex"]) {
      writeFileSync(path.join(project, program), `#!/bin/sh\nprintf '%s\\n' "$@" > "$HOME/${program}.args"\nprintf %s "$TMB_START_OPTIONS" > "$HOME/options.json"\n`, { mode: 0o755 });
    }
    starter = new RoleStarter({ out: () => {}, err: (message) => errors.push(message) }, HOST_ADAPTERS, {
      env: { PATH: project, HOME: project, CODEX_THREAD_ID: "planner" },
      readQuota: async (host) => {
        probes.push(host);
        return { program: path.join(project, host === "codex" ? "codex" : "claude"), account: "a".repeat(64), source: "fake",
          observedAt: Date.now(), weekly: { used: host === "codex" ? 90 : used, resetAt: Date.now() + (host === "codex" ? 168 : 2) * 3_600_000 } };
      },
      stdin: {}, readStdin: async () => "", once: () => {},
    });
  });
  for (const role of ["worker", "reviewer"]) test(`${role} chooses the higher hourly rate and keeps its pair`, async () => {
    used = 95;
    let prompt = "feature=feat/x";
    if (role === "worker") prompt = "task_id=" + withStore((store) => appendOpenTask(store, project, planner));
    else {
      gitRepo(project, { ".gitignore": ".tmb/\n" }, "main", OWN_IDENTITY);
      git(project, "branch", "feat/x");
      withStore((store) => store.createFeature(planner, { name: "feat/x", baseBranch: "main", baseCommit: git(project, "rev-parse", "main") }));
      await new FeatureCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }).run(["brief", "feat/x", "--json"]);
    }
    writeSettings(project, { host_roles, quota_balancer: { enabled: true }, role_models: { "claude-code": { [role]: pair } } });
    expect(await starter.start(project, { role, prompt }), errors.join("\n")).toBe(0);
    expect(JSON.parse(readFileSync(path.join(project, "options.json"), "utf8")).subscriptionAccount).toBe("a".repeat(64));
    expect(probes.sort()).toEqual(["claude-code", "codex"]);
    expect(errors.join(" ")).toContain("limited by weekly at");
    expect(errors.join(" ")).toContain("percentage points/hour");
    expect(existsSync(path.join(project, "codex.args"))).toBe(false);
    const args = readFileSync(path.join(project, "claude.args"), "utf8");
    expect(args).toContain("--model\nsonnet\n--effort\nhigh");
    expect(args).toContain('"apiKeyHelper":""');
    expect(withStore((store) => readSettings(store).host_roles)).toEqual(host_roles);
  });

  test("a worker starts on Claude Code using CLI quota with an environment token and no status line", async () => {
    const prompt = "task_id=" + withStore((store) => appendOpenTask(store, project, planner));
    const auth = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "team",
      email: "test@example.invalid", orgId: "sample" };
    writeFileSync(path.join(project, "claude"), `#!${process.execPath}
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
if ((args.join(" ") === "auth status --json" || args.includes("--no-session-persistence")) &&
    Object.hasOwn(process.env, "CLAUDE_CODE_OAUTH_TOKEN")) process.exit(1);
if (args.join(" ") === "auth status --json") {
  console.log(${JSON.stringify(JSON.stringify(auth))});
} else if (args.includes("--no-session-persistence")) {
  for await (const line of createInterface({ input: process.stdin })) {
    const { request_id, request } = JSON.parse(line);
    const reset = new Date(Date.now() + 60 * 60_000).toISOString();
    const response = request.subtype === "initialize"
      ? { account: { email: ${JSON.stringify(auth.email)}, apiProvider: "firstParty", subscriptionType: "Claude Team" } }
      : { subscription_type: "team", rate_limits_available: true,
          rate_limits: { five_hour: { utilization: 10, resets_at: reset }, seven_day: null } };
    console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response } }));
  }
} else {
  writeFileSync(process.env.HOME + "/claude.args", args.join("\\n"));
  writeFileSync(process.env.HOME + "/options.json", process.env.TMB_START_OPTIONS);
}
`, { mode: 0o755 });
    writeFileSync(path.join(project, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeSettings(project, { host_roles, quota_balancer: { enabled: true }, role_models: { "claude-code": { worker: pair } } });
    const actual = new RoleStarter({ out: () => {}, err: (message) => errors.push(message) }, HOST_ADAPTERS, {
      env: { PATH: project, HOME: project, CODEX_THREAD_ID: "planner", ANTHROPIC_BASE_URL: "https://api.anthropic.com",
        CLAUDE_CODE_OAUTH_TOKEN: "made-up-token" },
      stdin: {}, readStdin: async () => "", once: () => {},
    });

    expect(await actual.start(project, { role: "worker", prompt }), errors.join("\n")).toBe(0);
    expect(errors.join("\n")).toContain("claude-code get_usage");
    const args = readFileSync(path.join(project, "claude.args"), "utf8");
    expect(args).toContain("--model\nsonnet");
    const argv = args.split("\n");
    expect(JSON.parse(argv[argv.indexOf("--settings") + 1]!).env.CLAUDE_CODE_OAUTH_TOKEN).toBe("");
    expect(JSON.parse(readFileSync(path.join(project, "options.json"), "utf8")).subscriptionAccount).toMatch(/^[a-f0-9]{64}$/u);
    expect(existsSync(path.join(project, ".tmb-quota"))).toBe(false);
  });

  test("a worker starts the absolute Antigravity executable checked for quota with paid credits disabled", () => {
    const task = withStore((store) => appendOpenTask(store, project, planner));
    const worktree = withStore((store) => store.getTask(task)!.worktree!);
    const model = "gemini-4-hydrogen-low";
    const decoy = path.join(worktree, "decoy");
    mkdirSync(decoy);
    writeFileSync(path.join(decoy, "agy"), "#!/bin/sh\nexit 42\n", { mode: 0o755 });
    writeSettings(project, {
      host_roles: { codex: "planner", antigravity: "reviewer" },
      role_models: { antigravity: { worker: { model } } },
      quota_balancer: { enabled: true, limits: { antigravity: { weekly: 75 } } },
    });
    writeFileSync(path.join(project, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    writeFileSync(path.join(project, "agy"), `#!${process.execPath}
import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "models") {
  console.log(${JSON.stringify(model)});
} else if (JSON.stringify(args) === '["usage","--json"]') {
  const reset = new Date(Date.now() + 3_600_000).toISOString();
  console.log(JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{
    name: "Gemini Models", buckets: [
      { id: "gemini-5h", window: "5h", remaining_fraction: 0.9, reset_time: reset },
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.8, reset_time: reset },
    ],
  }] } } }));
} else if (args.includes("--print")) {
  writeFileSync(process.env.HOME + "/agy-launch.json", JSON.stringify({
    args, options: JSON.parse(process.env.TMB_START_OPTIONS), key: process.env.GEMINI_API_KEY,
  }));
} else {
  process.exit(2);
}
`, { mode: 0o755 });

    const { status, stderr } = roleStart(["worker", `task_id=${task}`], {
      HOME: project, PATH: ["decoy", project, process.env.PATH ?? ""].join(path.delimiter), GEMINI_API_KEY: "fixture-key",
    });
    expect(status, stderr).toBe(0);
    expect(stderr).toContain("Subscription selected antigravity");
    expect(stderr).toContain("agy usage --json");
    expect(stderr).toContain("weekly 20% used of 75%");
    const { args, options, key } = JSON.parse(readFileSync(path.join(project, "agy-launch.json"), "utf8"));
    expect(args[args.indexOf("--model") + 1]).toBe(model);
    expect(options.subscriptionAccount).toBe("antigravity-account-not-reported");
    expect(key).toBe("fixture-key");
    expect(JSON.parse(args[args.indexOf("--settings") + 1])).toEqual({
      permissions: { allow: ["command(*)", "mcp(tmb/*)"] }, useG1Credits: false,
    });
  });

  test("an empty pin is refused before probing", async () => {
    const prompt = "task_id=" + withStore((store) => appendOpenTask(store, project, planner));
    writeSettings(project, { host_roles, quota_balancer: { enabled: true } });
    expect(await starter.start(project, { role: "worker", prompt, host: "" })).toBe(1);
    expect(probes).toEqual([]);
    expect(errors.join(" ")).toContain("--host");
  });

  test("rechecks pins, retries and simultaneous starts without paid fallback", async () => {
    const prompt = "task_id=" + withStore((store) => appendOpenTask(store, project, planner));
    const request = { role: "worker", prompt, host: "claude-code" };
    const limits = { "claude-code": { weekly: 90 }, codex: { weekly: 90 } };
    writeSettings(project, { host_roles, quota_balancer: { enabled: true, limits } });
    expect(await starter.start(project, { ...request, billing: "api" })).toBe(1);
    expect(errors.join(" ")).toContain("without API billing");
    used = 90;
    const retry = () => starter.start(project, request);
    expect(await Promise.all([retry(), retry()])).toEqual([1, 1]);
    expect(await starter.start(project, { ...request, host: "codex" })).toBe(1);
    expect(probes).toEqual(["claude-code", "claude-code", "claude-code", "codex"]);
    expect(errors.join(" ")).toContain("Next blocked window resets");
    expect(existsSync(path.join(project, "claude.args"))).toBe(false);
    writeSettings(project, { quota_balancer: { enabled: false, limits } });
    expect(await retry()).toBe(1);
    expect(errors.at(-1)).toContain("planner's session");
    expect(await starter.start(project, { role: "worker", prompt })).toBe(1);
    expect(errors.at(-1)).toContain("weekly 90%");
    expect(existsSync(path.join(project, "codex.args"))).toBe(false);
  });
});

for (const [scenario, original, used, refusal] of [
  ["at cap", "a", 80, "weekly 80%"],
  ["switched account", "b", 5, "original subscription"],
  ["missing account proof", "", 5, "original subscription"],
] as const) test(`resuming a subscription conversation refuses ${scenario} before reserving the answer`, async () => {
  const dir = project;
  const host = "quota-resume-" + (original || "unknown");
  const role = "designer";
  registerSubscriptionHost(host);
  registerRoleCommand(host, () => ({ argv: ["unused"] }));
  registerResume(host, { holds: () => true, command: () => ({ argv: ["unused"] }) });
  writeSettings(dir, { host_roles: { [host]: "planner" }, quota_balancer: { enabled: true, limits: { [host]: { weekly: 80 } } } });
  const id = withStore((store) => {
    store.createRole(PLANNER, { name: role, purpose: "Draws screens.", prompt: "You draw screens." });
    const session = store.openSession({ host, hostSessionId: "conversation", role, launchFolder: "." });
    const actor = { kind: "agent", role, host, session } as const;
    const runId = store.appendRun(actor, { role, host, billing: "subscription" });
    const options: HostStart["options"] = original ? { subscriptionAccount: original.repeat(64) } : {};
    store.bindRunAgent(actor, runId, "conversation", "start-" + runId, options);
    const { id } = store.questions.ask(actor, { runId, question: "Which screen?" });
    store.endRun(actor, runId, { outcome: "stopped", stopCause: "input_required" });
    store.questions.answer(PLANNER, id, "Home", "planner");
    return id;
  });
  const errors: string[] = [];
  const command = new RoleStarter({ out: () => {}, err: (message) => errors.push(message) }, [], {
    env: {}, stdin: {}, readStdin: async () => "", once: () => {},
    readQuota: async (id) => {
      expect(id).toBe(host);
      return { program: path.join(dir, "unused"), account: "a".repeat(64), source: "fixture", observedAt: Date.now(),
        weekly: { used, resetAt: Date.now() + 10000 } };
    },
  });
  expect(await command.start(dir, { role, resume: id })).toBe(1);
  expect(errors.join(" ")).toContain(refusal);
  expect(withStore((store) => store.questions.reservation(id))).toBeNull();
});
