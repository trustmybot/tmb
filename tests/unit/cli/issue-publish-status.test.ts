// `tmb issue list` shows an issue's status, and `tmb issue publish` carries an open status other than
// backlog to GitHub without failing the publish when GitHub refuses it. Made-up answers: no network, no `gh`.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATIONS, openProjectStore, type Store } from "../../../src/engine/index.ts";
import { type GhFor, IssueCommand, publishIssue } from "../../../src/cli/commands/issue.ts";
import type { Answer, Ask, Change, Send } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";

setDefaultTimeout(30_000);

const URL7 = "https://github.com/trustmybot/tmb/issues/7";
const HUMAN = { kind: "human" } as const;

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmb-publish-status-"));
  for (const args of [["init", "-q"], ["remote", "add", "origin", "https://github.com/trustmybot/tmb.git"]]) {
    const ran = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
    if (ran.status !== 0) throw new Error(ran.stderr);
  }
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const printed = (status: number, body: unknown): Answer => readGhOutput(`HTTP/2.0 ${status} X\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`, "");
const created = { node_id: "I_7", number: 7, html_url: URL7, title: "Publish me", body: "", state: "open", state_reason: null, labels: [], assignees: [], milestone: null, user: { login: "octocat" }, created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" };

/** A remote that creates the issue and then answers the status write with `onStatus`; it records every change it was sent. */
function remote(onStatus: () => Answer): { ghFor: GhFor; sent: Change[] } {
  const sent: Change[] = [];
  const send: Send = async (change) => {
    sent.push(change);
    return change.method === "POST" ? printed(201, created) : onStatus();
  };
  const ask: Ask = async () => printed(200, []);
  return { ghFor: () => ({ ask, send }), sent };
}

const localIssue = (status?: string): string => {
  const id = OPERATIONS.issue_create.run(store, HUMAN, { title: "Publish me" }).id;
  if (status !== undefined) store.updateIssue(HUMAN, id, { status: status as never });
  return id;
};

describe("tmb issue list", () => {
  test("shows the status, or the state when there is none, in aligned columns", async () => {
    const working = localIssue("in_progress");
    const plain = localIssue();
    const mirrored = store.mirror.createMirrored({ kind: "tmb", source: "syncer" }, "issue", { title: "No status", state: "closed", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });
    const out: string[] = [];
    const code = await new IssueCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }).run(["list", "--state", "all"]);
    expect(code).toBe(0);
    const lines = out.join("\n").split("\n");
    expect(lines.find((line) => line.startsWith(working))).toContain(`${working}  in_progress  Publish me`);
    expect(lines.find((line) => line.startsWith(plain))).toContain(`${plain}  backlog      Publish me`);
    expect(lines.find((line) => line.startsWith(mirrored))).toContain(`${mirrored}  closed       No status`);
  });
});

describe("tmb issue publish and the status", () => {
  test("an open status other than backlog is set on GitHub once the issue is created", async () => {
    const id = localIssue("in_progress");
    const fake = remote(() => printed(200, { ...created, status: { name: "In progress" } }));
    const result = await publishIssue(store, dir, id, fake.ghFor);
    expect(result).toMatchObject({ ok: true, statusLeftOff: null });
    expect(fake.sent.map((change) => change.method)).toEqual(["POST", "PATCH"]);
    expect(fake.sent[1]!.fields).toEqual({ status: "In progress" });
    expect(store.getIssue(id)).toMatchObject({ status: "in_progress", remoteUrl: URL7 });
  });

  test("a backlog issue sends no status", async () => {
    const id = localIssue();
    const fake = remote(() => printed(500, {}));
    expect(await publishIssue(store, dir, id, fake.ghFor)).toMatchObject({ ok: true, statusLeftOff: null });
    expect(fake.sent.map((change) => change.method)).toEqual(["POST"]);
  });

  test("a status GitHub refuses leaves the publish done and is reported as left behind", async () => {
    const id = localIssue("in_review");
    const fake = remote(() => printed(422, { message: "no such status" }));
    const result = await publishIssue(store, dir, id, fake.ghFor);
    expect(result).toMatchObject({ ok: true, statusLeftOff: "in_review" });
    expect(store.getIssue(id)).toMatchObject({ remoteUrl: URL7, status: "in_review" });
  });

  test("a status GitHub answers without holding it is left behind too, and the command's text says so", async () => {
    const id = localIssue("todo");
    const fake = remote(() => printed(200, created));
    const out: string[] = [];
    const code = await new IssueCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }, fake.ghFor).run(["publish", id]);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("Its status todo is not on the remote");
  });
});
