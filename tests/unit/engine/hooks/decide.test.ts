// decide: the gate records each decision under its role and host, and denies on a record it cannot read;
// projectRootOf finds the project a folder belongs to.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decide, openProjectStore, PROJECT_DIR_NAME, projectDbPath, projectRootOf } from "../../../../src/engine/index.ts";
import { project, useDecideProject, event, createRecord, guardDecisions } from "./decide-fixtures.ts";
import { useParentClimb } from "../../../lib/test-flag.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useDecideProject();

describe("decide", () => {
  test("allows in a project with no record, and creates nothing", () => {
    expect(decide(event())).toEqual({ decision: "allow" });
    expect(existsSync(path.dirname(projectDbPath(project)))).toBe(false);
  });

  test("denies when the record cannot be read, naming the cause", () => {
    mkdirSync(path.dirname(projectDbPath(project)), { recursive: true });
    writeFileSync(projectDbPath(project), "this is not a database, only text long enough to look like a header");
    const answer = decide(event());
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("cannot read the project's record");
    expect(answer.reason).toContain("trajectory.db");
  });

  test("denies when the record file is there but empty: a damaged record, not a missing one (#185)", () => {
    mkdirSync(path.dirname(projectDbPath(project)), { recursive: true });
    writeFileSync(projectDbPath(project), "");
    const answer = decide(event());
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("cannot read the project's record");
    expect(answer.reason).toContain("is empty");
  });

  test("denies when a newer tmb made the record, saying so", () => {
    createRecord();
    const db = new Database(projectDbPath(project));
    db.run("PRAGMA user_version = 99");
    db.close();
    const answer = decide(event());
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("newer tmb");
    expect(answer.reason).toContain("upgrade tmb");
  });

  test("with a readable record, allows and records each decision under the role and host", () => {
    createRecord();
    expect(decide(event({ type: "after-agent-stop", role: "worker", task: "T1", action: "worker" }))).toEqual({ decision: "allow", reason: "no open worker run on task T1 to end" });
    expect(decide(event({ action: "src/b.ts" }))).toEqual({ decision: "allow" });

    const recorded = guardDecisions();
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ decision: "allow", reason: "no open worker run on task T1 to end", createdBy: { kind: "agent", role: "worker", host: "host-a" } });
    expect(JSON.parse(recorded[0]!.event)).toEqual({ type: "after-agent-stop", role: "worker", task: "T1", action: "worker" });
    expect(recorded[1]).toMatchObject({ decision: "allow", reason: "no rule denies it", createdBy: { kind: "agent", role: "planner", host: "host-a" } });
    expect(JSON.parse(recorded[1]!.event)).toEqual({ type: "worker-in-folder", role: "planner", action: "src/b.ts" });
  });

  test("records a subagent that is not a tmb role under the planner, keeping its own role in the event", () => {
    createRecord();
    expect(decide(event({ type: "before-agent-start", role: "Explore", action: "general-purpose" })).decision).toBe("allow");
    const [recorded] = guardDecisions();
    expect(recorded!.createdBy).toEqual({ kind: "agent", role: "planner", host: "host-a" });
    expect(JSON.parse(recorded!.event)).toMatchObject({ type: "before-agent-start", role: "Explore", action: "general-purpose" });
  });

  test("names the sessions row of the host's session id in the actor", () => {
    createRecord();
    expect(decide(event({ hostSessionId: "s-1" }))).toEqual({ decision: "allow" });
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    const session = opened.store.sessionOf("host-a", "s-1")?.id;
    opened.store.close();
    expect(session).toEqual(expect.any(String));
    expect(guardDecisions()[0]!.createdBy).toEqual({ kind: "agent", role: "planner", host: "host-a", session });
  });

  test("decides an event whose session row cannot be opened as one with no session id, not a deny", () => {
    createRecord();
    const stop = { type: "after-agent-stop", role: "worker", task: "T1", action: "worker" } as const;
    const withoutSession = decide(event(stop));
    const failingSessions = (dir: string, options: { create: boolean }) => {
      const opened = openProjectStore(dir, options);
      if (opened.ok) {
        opened.store.sessionOf = () => null;
        opened.store.openSession = () => {
          throw new Error("disk I/O error");
        };
      }
      return opened;
    };
    const answer = decide(event({ ...stop, hostSessionId: "s-1" }), failingSessions);
    expect(answer).toEqual(withoutSession);
    expect(answer.decision).toBe("allow");

    const recorded = guardDecisions();
    expect(recorded).toHaveLength(2);
    expect(recorded[1]).toMatchObject({ decision: withoutSession.decision, reason: withoutSession.reason });
    expect(recorded[1]!.createdBy).toEqual({ kind: "agent", role: "worker", host: "host-a" });
  });

  test("denies when the decision cannot be recorded", () => {
    createRecord();
    const answer = decide(event({ host: " " }));
    expect(answer.decision).toBe("deny");
    expect(answer.reason).toContain("could not record its decision");
    expect(guardDecisions()).toHaveLength(0);
  });
});


describe("projectRootOf", () => {
  // These prove the climb to parent folders, which the test flag turns off.
  useParentClimb();

  test("finds the nearest folder holding a record, from the folder itself or below it", () => {
    createRecord();
    const sub = path.join(project, "a", "b");
    mkdirSync(sub, { recursive: true });
    expect(projectRootOf(project)).toBe(project);
    expect(projectRootOf(sub)).toBe(project);
    expect(projectRootOf(path.join(sub, ".."))).toBe(project);
  });

  test("passes over a file of that name, and with no project folder above returns the start folder", () => {
    const sub = path.join(project, "a");
    mkdirSync(sub);
    writeFileSync(path.join(sub, PROJECT_DIR_NAME), "");
    expect(projectRootOf(sub)).toBe(sub);
  });

  test("passes over a stray project folder with no database in it, up to the folder that holds the record", () => {
    createRecord();
    const stray = path.join(project, "a");
    const sub = path.join(stray, "b");
    mkdirSync(path.join(stray, PROJECT_DIR_NAME), { recursive: true });
    mkdirSync(sub);
    expect(projectRootOf(sub)).toBe(project);
    expect(projectRootOf(stray)).toBe(project);
  });

  test("passes over a folder where the database's name is a folder, not a file", () => {
    const sub = path.join(project, "a");
    mkdirSync(projectDbPath(project), { recursive: true });
    mkdirSync(sub);
    expect(projectRootOf(sub)).toBe(sub);
  });
});
