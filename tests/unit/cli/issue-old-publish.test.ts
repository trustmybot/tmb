// A record an older tmb wrote into, when it could publish a local issue, note or decision itself and
// held a permission for that: it still opens, shows the addresses, and nothing shows the permission.
// `tmb issue publish` answers as any unknown subcommand does.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { IssueCommand } from "../../../src/cli/commands/issue.ts";
import { UnknownActionError } from "../../../src/cli/program/command.ts";
import { RecordQueries } from "../../../src/dashboard/record/queries.ts";
import { effectivePermissions, openProjectStore, PERMISSIONS, projectDbPath, type Store } from "../../../src/engine/index.ts";
import { history, issueGet, roleList } from "../../../src/engine/tools/handlers/index.ts";
import { Folder } from "../../../src/syncer/index.ts";
import { publishedByOlderTmb } from "../engine/record/store-fixtures.ts";
import { changes } from "../syncer/sync-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
const REMOTE = "github.com/trustmybot/tmb";
const ISSUE_URL = "https://github.com/trustmybot/tmb/issues/1";
const NOTE_URL = `${ISSUE_URL}#issuecomment-1`;

function command(dir: string): { run: (args: string[]) => Promise<number>; out: string[] } {
  const out: string[] = [];
  const issue = new IssueCommand({ output: { out: (text) => out.push(text), err: (text) => out.push(text) }, cwd: () => dir });
  return { run: (args) => issue.run(args), out };
}

async function inProject(work: (dir: string, open: () => Store) => Promise<void> | void): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "tmb-old-publish-"));
  try {
    await work(dir, () => {
      const opened = openProjectStore(dir, { create: true });
      if (!opened.ok) throw opened.error;
      return opened.store;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeOldRecord(store: Store, dir: string): { issueId: string; noteId: string } {
  const issueId = store.createIssue(HUMAN, { title: "Published long ago", body: "the body" });
  publishedByOlderTmb(store, "issue", issueId, { remote: REMOTE, remoteId: "I1", remoteUrl: ISSUE_URL }, projectDbPath(dir));
  const noteId = store.appendComment(HUMAN, { issueId, kind: "note", body: "the record's words" });
  publishedByOlderTmb(store, "comment", noteId, { remote: REMOTE, remoteId: "C1", remoteUrl: NOTE_URL }, projectDbPath(dir));
  for (const role of ["planner", "worker"]) store.recordRoleChange(HUMAN, { role, permission: "issue.publish", change: "grant" });
  return { issueId, noteId };
}

describe("a record an older tmb published into", () => {
  test("opens, rebuilds, and shows the issue's address in the tools, the command and the dashboard, and the note's in its history", async () => {
    await inProject(async (dir, open) => {
      let store = open();
      const { issueId, noteId } = writeOldRecord(store, dir);
      store.close();
      store = open();
      store.rebuildProjections();

      expect(issueGet(store, HUMAN, { id: issueId }).issue).toMatchObject({ remoteUrl: ISSUE_URL, ref: "trustmybot/tmb#1" });
      expect(issueGet(store, HUMAN, { id: "trustmybot/tmb#1" }).comments.map((comment) => [comment.kind, comment.body])).toEqual([["note", "the record's words"]]);
      expect(history(store, HUMAN, { id: noteId }).map((event) => event.data.remote_url)).toContain(NOTE_URL);
      store.close();

      const shown = command(dir);
      expect(await shown.run(["show", issueId, "--json"])).toBe(0);
      expect(JSON.parse(shown.out.join("\n")).issue.remoteUrl).toBe(ISSUE_URL);

      const db = new Database(projectDbPath(dir), { readonly: true });
      try {
        expect((new RecordQueries(db).issueDetail(issueId) as { issue: Record<string, unknown> }).issue.remote_url).toBe(ISSUE_URL);
      } finally {
        db.close();
      }
    });
  });

  test("the syncer follows the published issue and leaves a published note's text as the record holds it", async () => {
    await inProject((dir, open) => {
      const store = open();
      const { issueId, noteId } = writeOldRecord(store, dir);
      new Folder(store, ".").fold(changes());
      expect(store.getIssue(issueId)!.title).toBe(changes().issues[0]!.title);
      expect(store.listComments(issueId)).toMatchObject([{ id: noteId, kind: "note", body: "the record's words" }]);
      store.close();
    });
  });

  test("its grants of the permission that is gone show in no role and give nothing", async () => {
    await inProject((dir, open) => {
      const store = open();
      writeOldRecord(store, dir);
      expect(Object.keys(PERMISSIONS)).not.toContain("issue.publish");
      expect(roleList(store, HUMAN, {}).flatMap((role) => role.permissions)).not.toContain("issue.publish");
      expect([...effectivePermissions("planner", store.listRoleChanges())]).not.toContain("issue.publish");
      store.close();
    });
  });
});

describe("tmb issue publish", () => {
  test("is an unknown subcommand, in both its former forms", async () => {
    await inProject(async (dir) => {
      const { run } = command(dir);
      for (const args of [["publish", "X"], ["publish", "--note", "X"]]) await expect(run(args)).rejects.toThrow(UnknownActionError);
    });
  });

  test("is in no help line", () => {
    expect(new IssueCommand({ output: { out: () => {}, err: () => {} }, cwd: () => "." }).usage()).not.toContain("publish");
  });
});
