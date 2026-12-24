// Hot-update run: a real Claude Code session goes through a tmb update that changes the record's
// schema, and keeps working with nothing done by hand (docs/flows/1_INSTALL.md, "Hot update").
//   bun tests/agent-run/hot-update.ts
// TMB_OLD_BIN     the older tmb, a built file (default: this checkout, built here)
// TMB_NEW_BIN     the newer tmb, a built file (default: this checkout with a later version, one more
//                 schema step, one more tool and one more input of a tool, built here)
// TMB_CLAUDE_BIN  the claude to run, such as the copy the desktop app bundles (default: claude on PATH)
//
// It proves what the host's real client does when tmb's tool server moves under it: which calls get
// an answer, which tools the model is offered next, and which processes stay.
// It does not prove what a model does: the model is a script on a local port, so the run needs no
// login and spends no tokens. Nor does it run the desktop app, only the claude the app bundles when
// TMB_CLAUDE_BIN names it. The update is a file put in place of the installed one: nothing is
// downloaded. What moves a session is in the build it STARTED on, so a fix shows only when the older
// build has it.
//
// Every scenario has its own scratch HOME, config, state folder and project, so nothing of the
// user's is read or written. macOS and Linux only. Exits 0 PASS, 1 FAIL, 2 when it cannot run.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cannotRun, git, IS_WINDOWS, tempDir } from "../lib/driver.ts";
import { buildPair, CHANGED_TOOL } from "./hot-update-builds.ts";
import { canListProcesses, endProcesses, processesLeft } from "./hot-update-processes.ts";
import { type Answer, Session, world, type World } from "./hot-update-session.ts";
import { doneMarks } from "../lib/checklist.ts";

const LABEL = "hot-update run";
/** How long a call that runs across the update takes: longer than the install and the calls made meanwhile. */
const LONG_CALL_SECONDS = 12;
/** How long what follows an answered call may take: the host reading the new tool list, the front moving. */
const SETTLES_WITHIN_MS = 5_000;

type Build = { bin: string; version: string; schema: number; tools: { name: string; inputs: string[] }[] };
type Report = { check(passed: boolean, what: string, evidence: string): void; skip(what: string): void; /** Tells what the host does; never fails the scenario. */ info(what: string, evidence: string): void };
type Scenario = { name: string; /** Variables for claude beside the world's own. */ env?: Readonly<Record<string, string>>; run(at: World, session: Session, report: Report): Promise<void> };

/** What a build says of itself, asked in a scratch project of its own. */
async function describeBuild(name: string, bin: string, claude: string): Promise<Build> {
  const at = await world(name, bin, claude);
  const version = (await at.typed(at.installed, "--version")).split(" ")[1]!;
  await at.typed(at.installed, "issue", "list");
  const client = new Client({ name: "tmb-hot-update", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command: at.installed, args: ["mcp", "--host", "claude-code"], cwd: at.project, env: at.env, stderr: "ignore" }));
  const { tools } = await client.listTools();
  await client.close();
  return { bin, version, schema: at.schema(), tools: tools.map(({ name, inputSchema }) => ({ name, inputs: Object.keys(inputSchema.properties ?? {}) })) };
}

/** An answer in one line: a refusal's start, and both ends of another, since a move is told at the end. */
function short({ error, text }: Answer): string {
  const line = text.replace(/\s+/g, " ");
  if (line.length <= 450) return `${error ? "refused" : "answered"}: ${line}`;
  return error ? `refused: ${line.slice(0, 450)} ...` : `answered: ${line.slice(0, 120)} ... ${line.slice(-200)}`;
}

/** Waits until `met` holds, at most `ms`; returns whether it did. */
async function eventually(met: () => boolean | Promise<boolean>, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!(await met())) {
    if (Date.now() >= deadline) return false;
    await Bun.sleep(100);
  }
  return true;
}

/** A check that takes long, and what it leaves behind: one line in a file for each time it was started. */
function longCheck(at: World): { command: string; runs(): number; started(): Promise<void> } {
  const file = path.join(at.root, "long-check.log");
  const runs = () => (existsSync(file) ? readFileSync(file, "utf8").split("\n").length - 1 : 0);
  return {
    command: `echo started >> '${file}' && sleep ${LONG_CALL_SECONDS}`,
    runs,
    // An update before the call reaches the tool server would move the session at that call, not under it.
    started: async () => {
      if (!(await eventually(() => runs() > 0, 30_000))) throw new Error("the long check did not start in 30 s");
    },
  };
}

const issue = (title: string) => ({ title, body: "x", type: "Task" });

/** Installs the newer build and upgrades the record with a command the Human types. */
async function update(at: World, to: Build): Promise<void> {
  at.install(to.bin);
  await at.typed(at.installed, "issue", "list");
}

/** The tool only the newer build has; undefined when there is none. */
const addedTool = (old: Build, updated: Build) => updated.tools.find(({ name }) => !old.tools.some((tool) => tool.name === name))?.name;

/** Takes empty turns until the model is offered the tool, as the host reads a new list on its own time; returns whether it was, and after how many turns. */
async function offeredLater(session: Session, tool: string): Promise<{ offered: boolean; turns: number }> {
  let turns = 0;
  const offered = await eventually(async () => {
    await session.turn([]);
    turns += 1;
    return session.model.offers(`mcp__tmb__${tool}`);
  }, SETTLES_WITHIN_MS);
  return { offered, turns };
}

/** Whether the record holds an issue with this title. */
async function recorded(at: World, title: string): Promise<boolean> {
  return (await at.typed(at.installed, "issue", "list")).includes(title);
}

function scenarios(old: Build, updated: Build): Scenario[] {
  const idle: Scenario = {
    name: "1. idle session",
    async run(at, session, report) {
      const before = await session.call("issue_create", issue("before the update"));
      report.check(!before.error && at.entry()?.build === old.version && at.schema() === old.schema, "the session writes on the older build", `${short(before)}; ${at.evidence()}`);
      await update(at, updated);
      report.check(at.schema() === updated.schema, "a typed command upgrades the record", at.evidence());
      const after = await session.call("issue_create", issue("after the update"));
      report.check(!after.error && (await recorded(at, "after the update")), "the next call writes", short(after));
      report.check(at.entry()?.build === updated.version, "it ran on the newer build", at.evidence());
      const added = addedTool(old, updated);
      if (added === undefined) return report.skip("the model is offered a tool only the newer build has: both builds have the same tools");
      const { offered, turns } = await offeredLater(session, added);
      report.check(offered, "the model is offered a tool only the newer build has", `${added} ${offered ? "in" : "not in"} the model's request ${turns} turn(s) later`);
    },
  };

  const subagent: Scenario = {
    name: "2. a subagent's long call runs across the update",
    async run(at, session, report) {
      const check = longCheck(at);
      const long = await session.startInSubagent("check_dry_run", { commands: [check.command] });
      await check.started();
      await update(at, updated);
      const during = await session.call("issue_create", issue("during the long call"));
      const overlapped = !long.answered;
      report.check(overlapped, "the long call was still running when the main session's call was answered", at.evidence());
      report.check(!during.error && (await recorded(at, "during the long call")), "the main session writes during it", short(during));
      const answer = await long.answer;
      report.check(!answer.error, "the long call's answer arrives", `${short(answer)}; its check ran ${check.runs()} time(s); ${at.evidence()}`);
    },
  };

  const close: Scenario = {
    name: "3. a task_close runs across the update",
    async run(at, session, report) {
      const check = longCheck(at);
      const succeeds = async (tool: string, input: Record<string, unknown>) => {
        const answer = await session.call(tool, input);
        if (answer.error) throw new Error(`${tool} was refused: ${answer.text}`);
        return answer.text;
      };
      const { id: issueId } = JSON.parse(await succeeds("issue_create", issue("a doc"))) as { id: string };
      await succeeds("feature_start", { name: "docs/a" });
      const criteria = ["R.md exists"];
      const started = await succeeds("task_start", { issue_id: issueId, kind: "docs", intent: "Write R.md.", criteria, files: ["R.md"], checks: [check.command], feature: "docs/a" });
      const id = /task_id=(\w{26})/.exec(started)?.[1];
      if (id === undefined) throw new Error(`task_start named no task: ${started}`);
      const brief = async () => JSON.parse(await at.typed(at.installed, "task", "brief", id, "--json")) as { state: string; worktree: string };
      const { worktree } = await brief();
      writeFileSync(path.join(worktree, "R.md"), "# R\n");
      git(worktree, "add", ".");
      git(worktree, "commit", "-q", "-m", "📝 docs: add R");

      const closing = await session.start("task_close", { id, checklist: doneMarks(criteria) });
      await check.started();
      await update(at, updated);
      report.check(!closing.answered, "the close was still running when the update had landed", at.evidence());
      const answer = await closing.answer;
      const { state } = await brief();
      report.check(!answer.error && state === "done", "it ends as a pass in one call", `${short(answer)}; the task is ${state}; its check ran ${check.runs()} time(s); ${at.evidence()}`);
    },
  };

  const front: Scenario = {
    name: "4. the session's front",
    async run(at, session, report) {
      await session.call("issue_create", issue("before the update"));
      const pid = at.entry()?.pid;
      await update(at, updated);
      await session.call("issue_create", issue("moves the engine"));
      await eventually(() => at.entry()?.front === updated.version, SETTLES_WITHIN_MS);
      const after = await session.call("issue_create", issue("after the front moved"));
      const entry = at.entry();
      report.check(entry?.front === updated.version, "the front runs the newer build", at.evidence());
      report.check(pid !== undefined && entry?.pid === pid && !after.error, "the same process still answers", `pid ${pid} before, ${entry?.pid} after; ${short(after)}`);
    },
  };

  const changedInput: Scenario = {
    name: "5. a tool loaded through tool search gains an input",
    env: { ENABLE_TOOL_SEARCH: "true" },
    async run(at, session, report) {
      const { name: tool, input } = CHANGED_TOOL;
      const takesInput = (build: Build) => build.tools.find(({ name }) => name === tool)?.inputs.includes(input);
      if (takesInput(old) !== false || takesInput(updated) !== true) return report.skip(`${tool} gains the input ${input}: the two builds do not differ in it, as only the newer build this run makes does`);
      /** The inputs in the tool's entry of each request since the first `from`; null for a request without the entry. */
      const sent = (from: number) =>
        session.model.toolsSent.slice(from).map((tools) => {
          const entry = tools.find(({ name }) => name === `mcp__tmb__${tool}`);
          return entry === undefined ? null : Object.keys(entry.input_schema?.properties ?? {});
        });

      await session.turn([]);
      const deferred = sent(0).every((inputs) => inputs === null);
      const search = await session.loadTool(tool);
      const first = await session.call(tool, {});
      const loaded = sent(0).at(-1);
      report.check(deferred && !search.error && !first.error && loaded?.includes(input) === false, "the session loads the tool through tool search and calls it on the older build", `${short(first)}; ${deferred ? "not in" : "in"} the requests before the search; inputs sent after it: ${loaded?.join(", ") ?? "none"}; ${at.evidence()}`);

      await update(at, updated);
      const updatedAt = session.model.toolsSent.length;
      const moved = await session.call(tool, {});
      const line = moved.text.slice(Math.max(0, moved.text.indexOf("moved this session")));
      const named = line.includes(`from ${old.version} to ${updated.version}`) && line.includes(`- ${tool}:\n  - new input ${input} (boolean, optional)`);
      report.check(!moved.error && named, "the next call's answer carries the move line, with the tool and its new input", line.replace(/\s+/g, " "));
      const added = addedTool(old, updated);
      // Once the host offers the added tool it has read the new list, so what it sends of this one is its choice.
      const read = added === undefined ? null : await offeredLater(session, added);

      const used = await session.call(tool, { [input]: true });
      report.check(!used.error && at.entry()?.build === updated.version, "a call with the new input is answered by the newer build", `${short(used)}; ${at.evidence()}`);

      const after = sent(updatedAt);
      const fresh = after.filter((inputs) => inputs?.includes(input)).length;
      const state = after.at(-1) == null ? "no longer sends the tool's definition" : after.at(-1)!.includes(input) ? "sends the tool's new definition" : "still sends the tool's old definition (anthropics/claude-code#97369)";
      report.info(`after the update the host ${state}`, `the new input is in ${fresh} of ${after.length} requests since the update; the host ${read?.offered ? "had" : "had not"} read the newer build's tool list`);
    },
  };

  return [idle, subagent, close, front, changedInput];
}

/** Runs one scenario in its own world and prints its lines together. Returns whether it passed. */
async function runScenario(scenario: Scenario, from: Build, claude: string): Promise<boolean> {
  const lines: string[] = [];
  let passed = true;
  const report: Report = {
    check(ok, what, evidence) {
      passed &&= ok;
      lines.push(`${ok ? "PASS" : "FAIL"} ${what}\n     ${evidence}`);
    },
    skip: (what) => void lines.push(`SKIP ${what}`),
    info: (what, evidence) => void lines.push(`INFO ${what}\n     ${evidence}`),
  };
  let session: Session | undefined;
  let at: World | undefined;
  try {
    at = await world(scenario.name.slice(0, 1), from.bin, claude);
    session = new Session(at, scenario.env);
    await scenario.run(at, session, report);
  } catch (error) {
    report.check(false, "the scenario runs to its end", error instanceof Error ? error.message : String(error));
  } finally {
    await session?.end();
    if (at !== undefined) {
      const left = await processesLeft([at.processes]);
      report.check(left.length === 0, "every process ends with the session", left.join("\n     ") || "none left");
      // One that did not is reported, and ended here so it uses nothing while the others run.
      endProcesses([at.processes]);
    }
  }
  console.log(`\n${scenario.name}\n${lines.join("\n")}`);
  return passed;
}

if (IS_WINDOWS) cannotRun(LABEL, "it replaces a running tmb, which Windows does not allow.");
if (!canListProcesses()) cannotRun(LABEL, "ps cannot list the processes, so it could not tell which it leaves behind; a sandbox may forbid it.");
/** Ends every process the run started, then the run; exits 1 when one cannot be ended. */
function leave(code: number): never {
  const left = endProcesses();
  if (left.length > 0) console.log(`FAIL processes of this run are still there\n     ${left.join("\n     ")}`);
  process.exit(left.length > 0 ? 1 : code);
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => leave(2));
if (!Bun.which("git")) cannotRun(LABEL, "git is not on PATH; install it, then run this again.");
const claude = Bun.which(process.env.TMB_CLAUDE_BIN || "claude");
if (!claude) cannotRun(LABEL, `claude (Claude Code) not found at '${process.env.TMB_CLAUDE_BIN || "claude"}'; install it or set TMB_CLAUDE_BIN.`);
const given = { old: process.env.TMB_OLD_BIN || undefined, new: process.env.TMB_NEW_BIN || undefined };
for (const [name, file] of [["TMB_OLD_BIN", given.old], ["TMB_NEW_BIN", given.new]] as const) {
  if (file !== undefined && !existsSync(file)) cannotRun(LABEL, `${name} names no file: ${file}`);
}

const began = Date.now();
let builds: [Build, Build];
try {
  const pair = await buildPair(tempDir("tmb-hot-update-builds"), given);
  builds = await Promise.all([describeBuild("older", pair.old, claude), describeBuild("newer", pair.new, claude)]);
} catch (error) {
  console.error(`${LABEL}: the two builds are not ready: ${error instanceof Error ? error.message : String(error)}`);
  leave(2);
}
const [older, newer] = builds;
for (const [name, build] of [["older", older], ["newer", newer]] as const) console.log(`${name}: ${build.version}, schema ${build.schema}, ${build.tools.length} tools`);
if (older.version === newer.version || older.schema >= newer.schema) cannotRun(LABEL, "the newer build needs another version and a later schema than the older one.");

const results = await Promise.all(scenarios(older, newer).map((scenario) => runScenario(scenario, older, claude)));
const failed = results.filter((passed) => !passed).length;
// The builds' own worlds, and what appeared after a scenario's check, count too.
const left = await processesLeft();
if (left.length > 0) console.log(`\nFAIL the run leaves processes behind\n     ${left.join("\n     ")}`);
const passed = failed === 0 && left.length === 0;
console.log(`\n${passed ? "PASS" : "FAIL"} ${results.length - failed} of ${results.length} scenarios passed in ${Math.round((Date.now() - began) / 1000)} s`);
leave(passed ? 0 : 1);
