// When a session's tool server may move to the installed build (trustmybot/tmb#159, #827): with no
// live run in the project; never with a live run of its own; with only other sessions' live runs, only when the
// installed build has the record's schema, so the move upgrades nothing. A schema version that
// cannot be read stays, as a reshape would.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { liveTasksOf, moveWait, projectTasks, type ProjectTasks } from "../../../../src/cli/updates/index.ts";
import { installedSchemaOf } from "../../../../src/cli/updates/updater-options.ts";
import { type Actor, openProjectStore, projectDbPath, SCHEMA_VERSION } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const ENTRY = path.resolve(import.meta.dir, "../../../../src/cli/index.ts");
const HOST = "claude-code";

let scratch: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-front-wait-")));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** The record's facts for a project at the current schema. */
function facts(own: number, others: number, schema: number | null = SCHEMA_VERSION): ProjectTasks {
  return { own, others, schema };
}

describe("the move rule", () => {
  test("with no task open the session moves, and the installed build is never asked its schema", () => {
    let asked = 0;
    expect(moveWait(facts(0, 0), () => (asked++, SCHEMA_VERSION + 1), SCHEMA_VERSION)).toBeNull();
    expect(asked).toBe(0);
  });

  test("with its own task open the session stays, whatever the schemas", () => {
    expect(moveWait(facts(1, 0), () => SCHEMA_VERSION, SCHEMA_VERSION)).toBe("one of its own tasks has a live run");
    expect(moveWait(facts(1, 2), () => SCHEMA_VERSION, SCHEMA_VERSION)).toBe("one of its own tasks has a live run");
  });

  test("with only another session's task open and the same schema, the session moves", () => {
    expect(moveWait(facts(0, 1), () => SCHEMA_VERSION, SCHEMA_VERSION)).toBeNull();
  });

  test("with another session's task open and a newer or older schema, the session stays and names both versions", () => {
    expect(moveWait(facts(0, 1), () => SCHEMA_VERSION + 1, SCHEMA_VERSION)).toBe(
      `another session's task has a live run, and the installed build's record schema ${SCHEMA_VERSION + 1} differs from the record's ${SCHEMA_VERSION}`,
    );
    expect(moveWait(facts(0, 1), () => SCHEMA_VERSION - 1, SCHEMA_VERSION)).toBe(
      `another session's task has a live run, and the installed build's record schema ${SCHEMA_VERSION - 1} differs from the record's ${SCHEMA_VERSION}`,
    );
  });

  test("an installed schema that cannot be read, or a record schema that cannot, stays", () => {
    expect(moveWait(facts(0, 1), () => null, SCHEMA_VERSION)).toBe("the installed build's record schema cannot be read");
    expect(moveWait(facts(0, 1, null), () => SCHEMA_VERSION, SCHEMA_VERSION)).toBe("the record cannot be read");
  });

  test("a record that cannot be read stays", () => {
    expect(moveWait(null, () => SCHEMA_VERSION, SCHEMA_VERSION)).toBe("the record cannot be read");
  });
});

/** An agent acting in the session the host names `hostSessionId`, opening it in the record. */
function agentIn(project: string, hostSessionId: string, role: string): Actor {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    const session = opened.store.openSession({ host: HOST, hostSessionId, role: "planner" });
    return { kind: "agent", role, host: HOST, session };
  } finally {
    opened.store.close();
  }
}

/** Opens a task in progress started by `planner`; with `worker`, a worker run on it too. */
function openTask(project: string, planner: Actor | null, worker?: Actor): string {
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    const maker: Actor = planner ?? { kind: "human" };
    const issueId = opened.store.createIssue(maker, { title: "Work in progress" });
    const taskId = opened.store.appendTask(maker, { issueId, title: "A task in the middle", state: "in_progress" });
    if (worker !== undefined) opened.store.appendRun(worker, { role: "worker", taskId });
    return taskId;
  } finally {
    opened.store.close();
  }
}

/** Ends every run of `taskId` in `project`, as a worker that finished. */
function endRuns(project: string, taskId: string): void {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    for (const run of opened.store.listTaskRuns(taskId)) opened.store.endRun({ kind: "human" }, run.id, { outcome: "done" });
  } finally {
    opened.store.close();
  }
}

const MINE = { host: HOST, hostSessionId: "mine" };
const THEIRS = { host: HOST, hostSessionId: "theirs" };

describe("the record's tasks with a live run, by session", () => {
  test("a project with no record has no task", () => {
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE])).toEqual({ own: 0, others: 0, schema: null });
  });

  test("tasks with a live run are split into this session's and other sessions'", () => {
    const mine = agentIn(scratch, "mine", "worker");
    const theirs = agentIn(scratch, "theirs", "worker");
    openTask(scratch, null, mine);
    openTask(scratch, null, theirs);
    openTask(scratch, null, theirs);
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE, THEIRS])).toEqual({ own: 1, others: 2, schema: SCHEMA_VERSION });
    expect(projectTasks(scratch, THEIRS, SCHEMA_VERSION, [MINE, THEIRS])).toEqual({ own: 2, others: 1, schema: SCHEMA_VERSION });
  });

  test("a task in progress with no run holds nothing, whoever made it", () => {
    openTask(scratch, agentIn(scratch, "mine", "planner"));
    openTask(scratch, agentIn(scratch, "theirs", "planner"));
    openTask(scratch, null);
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE, THEIRS])).toEqual({ own: 0, others: 0, schema: SCHEMA_VERSION });
    expect(liveTasksOf(scratch, [MINE, THEIRS])).toEqual([]);
  });

  test("a run that ended holds nothing", () => {
    const mine = agentIn(scratch, "mine", "worker");
    const task = openTask(scratch, null, mine);
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE])).toEqual({ own: 1, others: 0, schema: SCHEMA_VERSION });
    endRuns(scratch, task);
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE])).toEqual({ own: 0, others: 0, schema: SCHEMA_VERSION });
  });

  test("a run whose session's process is gone holds nothing, with no end recorded", () => {
    const gone = agentIn(scratch, "theirs", "worker");
    openTask(scratch, null, gone);
    // No lease of the session is live: the run is dead, whoever asks.
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [])).toEqual({ own: 0, others: 0, schema: SCHEMA_VERSION });
    expect(projectTasks(scratch, null, SCHEMA_VERSION, [])).toEqual({ own: 0, others: 0, schema: SCHEMA_VERSION });
    expect(liveTasksOf(scratch, [])).toEqual([]);
    expect(liveTasksOf(scratch, [THEIRS])).toHaveLength(1);
  });

  test("a task another session started is this session's when a live run of it belongs to this session", () => {
    const mine = agentIn(scratch, "mine", "worker");
    const theirs = agentIn(scratch, "theirs", "planner");
    openTask(scratch, theirs, mine);
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE])).toEqual({ own: 1, others: 0, schema: SCHEMA_VERSION });
  });

  test("a session started by a live session counts as it does", () => {
    const parent = agentIn(scratch, "mine", "planner");
    const opened = openProjectStore(scratch, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      const child = opened.store.openSession({ host: HOST, hostSessionId: "child", role: "worker", parentId: parent.kind === "agent" ? parent.session : null });
      openTask(scratch, null, { kind: "agent", role: "worker", host: HOST, session: child });
    } finally {
      opened.store.close();
    }
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE])).toEqual({ own: 1, others: 0, schema: SCHEMA_VERSION });
    expect(projectTasks(scratch, THEIRS, SCHEMA_VERSION, [MINE])).toEqual({ own: 0, others: 1, schema: SCHEMA_VERSION });
  });

  test("with no session id, no live run is this session's", () => {
    const theirs = agentIn(scratch, "theirs", "worker");
    openTask(scratch, null, theirs);
    expect(projectTasks(scratch, null, SCHEMA_VERSION, [THEIRS])).toEqual({ own: 0, others: 1, schema: SCHEMA_VERSION });
  });

  test("while a live session has no host session id, a run matching no live session is that session's own", () => {
    openTask(scratch, null, agentIn(scratch, "unmatched", "worker"));
    openTask(scratch, null, agentIn(scratch, "mine", "worker"));
    expect(projectTasks(scratch, null, SCHEMA_VERSION, [MINE], true)).toEqual({ own: 1, others: 1, schema: SCHEMA_VERSION });
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [MINE], true)).toEqual({ own: 1, others: 1, schema: SCHEMA_VERSION });
    expect(liveTasksOf(scratch, [], true)).toHaveLength(2);
    // With no live lease at all, or only known ones, the same runs hold nothing.
    expect(projectTasks(scratch, null, SCHEMA_VERSION, [], false)).toEqual({ own: 0, others: 0, schema: SCHEMA_VERSION });
    expect(projectTasks(scratch, null, SCHEMA_VERSION, [MINE], false)).toEqual({ own: 0, others: 1, schema: SCHEMA_VERSION });
  });

  test("with no live session of the project the move rule lets a session move, tasks open or not", () => {
    openTask(scratch, null, agentIn(scratch, "theirs", "worker"));
    expect(moveWait(projectTasks(scratch, MINE, SCHEMA_VERSION, []), () => SCHEMA_VERSION + 1, SCHEMA_VERSION)).toBeNull();
  });

  test("a record that is not a database cannot say", () => {
    mkdirSync(path.dirname(projectDbPath(scratch)), { recursive: true });
    writeFileSync(projectDbPath(scratch), "not a database");
    expect(projectTasks(scratch, MINE, SCHEMA_VERSION, [])).toBeNull();
  });

  test("reading the tasks leaves the record as it was", () => {
    const theirs = agentIn(scratch, "theirs", "worker");
    openTask(scratch, null, theirs);
    const before = readFileSync(projectDbPath(scratch));
    projectTasks(scratch, MINE, SCHEMA_VERSION, [THEIRS]);
    expect(readFileSync(projectDbPath(scratch)).equals(before)).toBe(true);
  });
});

describe("the installed build's schema version", () => {
  /** A stand-in installed tmb: a script that answers `mcp --schema-version` with `answer` and exit code `code`. */
  function installed(name: string, answer: string, code: number): string {
    const file = path.join(scratch, name);
    writeFileSync(file, `#!/bin/sh\nif [ "$1 $2" = "mcp --schema-version" ]; then printf '%s\\n' '${answer}'; exit ${code}; fi\nexit 9\n`);
    chmodSync(file, 0o755);
    return file;
  }

  test("is the number the build prints for the probe", () => {
    expect(installedSchemaOf(installed("tmb-same", String(SCHEMA_VERSION), 0))).toBe(SCHEMA_VERSION);
  });

  test("a build without the probe, a failed probe or no file reads as unknown", () => {
    expect(installedSchemaOf(installed("tmb-old", "unknown option", 2))).toBeNull();
    expect(installedSchemaOf(installed("tmb-word", "thirty", 0))).toBeNull();
    expect(installedSchemaOf(path.join(scratch, "missing"))).toBeNull();
  });

  test("a probe that fails once is asked again at the next call, and an answer is kept", () => {
    // The file stays the same; it answers once `ready` exists, and counts each answer in `asked`.
    const ready = path.join(scratch, "ready");
    const asked = path.join(scratch, "asked");
    const file = path.join(scratch, "tmb-flaky");
    writeFileSync(file, `#!/bin/sh\n[ -f '${ready}' ] || exit 2\necho x >> '${asked}'\nprintf '%s\\n' '${SCHEMA_VERSION}'\n`);
    chmodSync(file, 0o755);
    expect(installedSchemaOf(file)).toBeNull();
    writeFileSync(ready, "");
    expect(installedSchemaOf(file)).toBe(SCHEMA_VERSION);
    expect(installedSchemaOf(file)).toBe(SCHEMA_VERSION);
    expect(readFileSync(asked, "utf8")).toBe("x\n");
  });

  test("this build's probe prints its schema version and leaves the record here untouched", () => {
    mkdirSync(path.dirname(projectDbPath(scratch)), { recursive: true });
    writeFileSync(projectDbPath(scratch), "a record the probe must not open");
    const env: NodeJS.ProcessEnv = { ...process.env, TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: path.join(scratch, "tmb"), TMB_NO_UPDATE: "1" };
    delete env.CLAUDE_PROJECT_DIR;
    const result = spawnSync(process.execPath, [ENTRY, "mcp", "--schema-version"], { cwd: scratch, env, encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${SCHEMA_VERSION}\n`);
    expect(readFileSync(projectDbPath(scratch), "utf8")).toBe("a record the probe must not open");
  });
});
