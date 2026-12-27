// The tool server tells its record-read listener of the planner's reads of the issues, and how it
// waits for it: the listener here is a stand-in, so no sync.
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { RECORD_READ_WAIT_MS, type RecordReadListener, SYNC_RUNNING_NOTE } from "../../../../src/engine/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { openRecord, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

let record: TestRecord;
let dir: string;

beforeEach(() => {
  record = openRecord();
  dir = record.dir;
});
afterEach(() => record.close());

const sessionWith = (listener: RecordReadListener) => new ToolSession(dir, "host-a", false, undefined, undefined, undefined, listener);

describe("the record-read listener", () => {
  test("is told of the planner's reads of the issues, not of other calls, and holds a read up only briefly", async () => {
    const told: string[] = [];
    let finish: () => void = () => {};
    const session = sessionWith((projectDir) => {
      told.push(projectDir);
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    });
    try {
      const started = Date.now();
      const listed = await session.call("issue_list", {});
      expect(listed.isError).toBeFalsy();
      expect(Date.now() - started).toBeLessThan(RECORD_READ_WAIT_MS + 1_000);
      await session.call("issue_create", { title: "local" });
      await session.call("issue_search", { query: "local" });
      expect(told).toEqual([dir, dir]);
    } finally {
      finish();
      session.close();
    }
  });

  test("a read of the issues answered while it still runs says so in one plain line, and only then", async () => {
    let finish: () => void = () => {};
    const slow = sessionWith(() => new Promise<void>((resolve) => {
      finish = resolve;
    }));
    const quick = sessionWith(() => Promise.resolve());
    try {
      const listed = await slow.call("issue_list", {});
      expect(listed.content).toEqual([
        { type: "text", text: JSON.stringify({ issues: [], total: 0 }) },
        { type: "text", text: SYNC_RUNNING_NOTE },
      ]);
      expect((await slow.call("issue_search", { query: "anything" })).content).toContainEqual({ type: "text", text: SYNC_RUNNING_NOTE });
      const id = record.store.createIssue({ kind: "human" }, { title: "local" });
      expect((await slow.call("issue_get", { id })).content.at(-1)).toEqual({ type: "text", text: SYNC_RUNNING_NOTE });
      expect(SYNC_RUNNING_NOTE).not.toContain("\n");
      finish();
      expect((await quick.call("issue_list", {})).content).toHaveLength(1);
      expect((await quick.call("issue_search", { query: "anything" })).content).toHaveLength(1);
      expect((await quick.call("issue_get", { id })).content).toHaveLength(1);
    } finally {
      finish();
      slow.close();
      quick.close();
    }
  });

  test("is told once a call queued a post, which waits for none of its poll", async () => {
    spawnSync("git", ["init", "-q", dir]);
    spawnSync("git", ["-C", dir, "remote", "add", "origin", "https://github.com/o/r.git"]);
    record.set("sync", { issues: { direction: "bidirectional", push: ["issues"] } });
    const told: string[] = [];
    const session = sessionWith((projectDir) => {
      told.push(projectDir);
      return new Promise<void>(() => {});
    });
    try {
      const started = Date.now();
      expect((await session.call("issue_create", { title: "Mine" })).isError).toBeFalsy();
      expect(Date.now() - started).toBeLessThan(RECORD_READ_WAIT_MS);
      expect(told).toEqual([dir]);
    } finally {
      session.close();
    }
  });

  test("that fails never fails the read", async () => {
    const session = sessionWith(() => Promise.reject(new Error("offline")));
    try {
      expect((await session.call("issue_list", {})).isError).toBeFalsy();
    } finally {
      session.close();
    }
  });
});
