// `tmb issue publish --note <id>`, the Human's step that publishes a note or a decision as a comment
// on its published issue (trustmybot/tmb#409), on made-up answers in the shape `gh api --include`
// prints: no network, no `gh`, nothing written to any real repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATIONS, openProjectStore, type Store } from "../../../src/engine/index.ts";
import { IssueCommand, type GhFor } from "../../../src/cli/commands/issue.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { UsageError, type Runtime } from "../../../src/cli/program/index.ts";
import { type Answer, type Ask, type Change, type Changes, Folder, type Send } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const URL7 = "https://github.com/trustmybot/tmb/issues/7";
const COMMENT_URL = `${URL7}#issuecomment-70`;
const HUMAN = { kind: "human" } as const;

let dir: string;
let store: Store;

function git(cwd: string, ...args: string[]): void {
  const ran = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmb-publish-note-"));
  git(dir, "init", "-q");
  git(dir, "remote", "add", "origin", "https://github.com/trustmybot/tmb.git");
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

/** What `gh api --include` prints for one answer. */
const printed = (status: number, body: unknown): Answer => readGhOutput(`HTTP/2.0 ${status} X\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}`, "");

/**
 * A remote that creates every issue it is sent as number 7 and every comment as comment 70, or
 * answers `refuse` instead; it records what it was sent.
 */
function remote(refuse?: Answer): { ghFor: GhFor; sent: Change[] } {
  const sent: Change[] = [];
  const send: Send = async (change) => {
    sent.push(change);
    if (refuse !== undefined) return refuse;
    if (change.path.endsWith("/comments")) return printed(201, { node_id: "IC_70", html_url: COMMENT_URL, body: change.fields.body });
    return printed(201, { node_id: "I_7", number: 7, html_url: URL7, ...change.fields });
  };
  const ask: Ask = async () => printed(200, []);
  return { ghFor: () => ({ ask, send }), sent };
}

/** The command as the Human runs it once the gate let it through, with what it printed. */
async function run(...args: string[]): Promise<{ code: number; out: string[]; err: string[] }>;
async function run(ghFor: GhFor, ...args: string[]): Promise<{ code: number; out: string[]; err: string[] }>;
async function run(first: GhFor | string, ...rest: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const ghFor = typeof first === "string" ? remote().ghFor : first;
  const args = typeof first === "string" ? [first, ...rest] : rest;
  const out: string[] = [];
  const err: string[] = [];
  const command = new IssueCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => dir }, ghFor);
  const code = await command.run(["publish", ...args]);
  return { code, out, err };
}

const BODY = "Decided: keep **both** halves.\n\n- one\n- two";

/** A local issue with a note or a decision on it; published to the remote unless `local`. */
async function noteOn(kind: "note" | "decision", local = false): Promise<{ issueId: string; noteId: string }> {
  const issueId = OPERATIONS.issue_create.run(store, HUMAN, { title: "Publish me", body: "the body" }).id;
  if (!local) expect((await run(issueId)).code).toBe(0);
  const noteId = store.appendComment(HUMAN, { issueId, kind, body: BODY });
  return { issueId, noteId };
}

/** Every event the record holds, so a refusal can show it wrote none. */
const events = (): number => store.recentEventKinds(100_000).length;

/** The comment as a poll of the remote lists it, its body edited there when `body` says so. */
function polled(body: string, issueNumber = 7, remoteId = "IC_70"): Changes {
  const at = "2026-12-01T10:00:00Z";
  return {
    milestones: [],
    issues: [],
    comments: [{ remote: REMOTE, remoteId, remoteUpdatedAt: at, gone: false, url: `${URL7}#issuecomment-${remoteId}`, author: "octocat", createdAt: at, body, on: { kind: "issue", number: issueNumber }, review: false }],
    pullRequests: [],
  };
}

describe("tmb issue publish --note, once the Human typed yes", () => {
  test.each(["note", "decision"] as const)("posts a %s's body unchanged on its published issue and records its remote, remote id and url once, kind kept", async (kind) => {
    const { noteId } = await noteOn(kind);
    const fake = remote();
    const before = events();
    const { code, out } = await run(fake.ghFor, "--note", noteId);
    expect(code).toBe(0);
    expect(out.join("\n")).toBe(`Published ${kind} ${noteId} as ${COMMENT_URL}`);
    expect(fake.sent).toEqual([{ host: "github.com", path: "repos/trustmybot/tmb/issues/7/comments", method: "POST", fields: { body: BODY } }]);
    expect(events()).toBe(before + 1);
    expect(store.mirror.rowOf("comment", noteId)).toMatchObject({ kind, body: BODY, remote: REMOTE, remote_id: "IC_70" });
    expect(store.mirror.commentUrl(noteId)).toBe(COMMENT_URL);
    expect(store.history(noteId).at(-1)?.actor).toEqual(HUMAN);
  });

  test("with --json it prints the comment as the record holds it after", async () => {
    const { noteId, issueId } = await noteOn("decision");
    const { code, out } = await run("--note", noteId, "--json");
    expect(code).toBe(0);
    expect(JSON.parse(out.join("\n"))).toMatchObject({ id: noteId, issueId, kind: "decision", body: BODY, remote: REMOTE, remoteId: "IC_70", remoteUrl: COMMENT_URL });
  });

  test("an issue id and --note together is a usage error", async () => {
    const { noteId, issueId } = await noteOn("note");
    await expect(run(issueId, "--note", noteId)).rejects.toThrow(UsageError);
  });
});

describe("the syncer's next fold that meets a published note", () => {
  test("writes no event for it, does not throw, and the record's text stands", async () => {
    const { noteId } = await noteOn("note");
    await run("--note", noteId);
    const before = events();
    const folder = new Folder(store, ".");
    expect(() => folder.fold(polled(BODY))).not.toThrow();
    expect(() => folder.fold(polled("edited on the remote"))).not.toThrow();
    expect(folder.count).toEqual({ created: 0, updated: 0, skipped: 2 });
    expect(events()).toBe(before);
    expect(store.mirror.rowOf("comment", noteId)).toMatchObject({ kind: "note", body: BODY });
  });

  test("another comment on the same issue is still mirrored", async () => {
    const { noteId, issueId } = await noteOn("note");
    await run("--note", noteId);
    const folder = new Folder(store, ".");
    folder.fold(polled("a teammate's reply", 7, "IC_71"));
    expect(folder.count.created).toBe(1);
    expect(store.listComments(issueId).map((one) => one.kind).sort()).toEqual(["comment", "note"]);
  });
});

describe("a publish of a note that is refused changes nothing on the remote or in the record", () => {
  test("a note whose body holds a bare record id is refused, naming the id and saying to edit the note first", async () => {
    const { issueId } = await noteOn("note");
    const noteId = store.appendComment(HUMAN, { issueId, kind: "decision", body: `Decided in review ${issueId.toLowerCase()}.` });
    const fake = remote();
    const before = events();
    const { code, err } = await run(fake.ghFor, "--note", noteId);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain(issueId);
    expect(err.join("\n")).toContain("name it by its title, with its GitHub link once published, or its dashboard link marked local only");
    expect(err.join("\n")).toContain("Edit the decision first");
    expect(fake.sent).toEqual([]);
    expect(events()).toBe(before);
    expect(store.mirror.rowOf("comment", noteId)).toMatchObject({ remote_id: null });
  });

  async function refused(args: string[], fake = remote()): Promise<string> {
    const before = events();
    const { code, err, out } = await run(fake.ghFor, ...args);
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(fake.sent).toEqual([]);
    expect(events()).toBe(before);
    return err.join("\n");
  }

  test("an id the record does not hold", async () => {
    expect(await refused(["--note", "01KA0000000000000000000000"])).toContain("no note or decision 01KA0000000000000000000000 in the record");
  });

  test("a comment mirrored from the remote", async () => {
    await noteOn("note");
    new Folder(store, ".").fold(polled("a teammate's reply", 7, "IC_71"));
    const comment = store.mirror.findMirrored("comment", "IC_71")!.id;
    expect(await refused(["--note", comment])).toContain(`${comment} is a comment mirrored from the remote, so it is on the remote already`);
  });

  test("a note already published names its url", async () => {
    const { noteId } = await noteOn("note");
    await run("--note", noteId);
    expect(await refused(["--note", noteId])).toContain(`the note ${noteId} is published already, as ${COMMENT_URL}`);
  });

  test("a note whose issue is local tells the Human to publish the issue first", async () => {
    const { noteId, issueId } = await noteOn("decision", true);
    expect(await refused(["--note", noteId])).toContain(`is on issue ${issueId}, which is local: run \`tmb issue publish ${issueId}\` first`);
    expect(store.mirror.rowOf("comment", noteId)?.remote_id).toBeNull();
  });

  test("a gh failure is named in plain words", async () => {
    const { noteId } = await noteOn("note");
    const cases: [Answer, string][] = [
      [{ sent: false, why: "no_client", said: "gh is not installed" }, "gh, GitHub's command line, is not installed"],
      [{ sent: false, why: "no_sign_in", said: "" }, "gh is not signed in to GitHub"],
      [{ sent: false, why: "failed", said: "boom" }, "gh failed: boom"],
      [printed(404, { message: "Not Found" }), "GitHub does not show this issue to your account"],
      [printed(403, { message: "Forbidden" }), "no write access there"],
    ];
    const before = events();
    for (const [answer, said] of cases) {
      const fake = remote(answer);
      const { code, err } = await run(fake.ghFor, "--note", noteId);
      expect(code).toBe(1);
      expect(err.join("\n")).toContain(said);
      expect(err.join("\n")).toContain("Nothing changed on the remote or in the record.");
    }
    expect(events()).toBe(before);
    expect(store.mirror.rowOf("comment", noteId)?.remote_id).toBeNull();
  });

  test("when gh created the comment but the record cannot take it, the refusal says so with the url", async () => {
    const { noteId, issueId } = await noteOn("note");
    await run("--note", noteId);
    // A second note that the remote answers with the same comment, which the record holds already.
    const other = store.appendComment(HUMAN, { issueId, kind: "note", body: "another" });
    const { code, err } = await run("--note", other);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain(`gh created the comment at ${COMMENT_URL}, but the record could not take it`);
    expect(store.mirror.rowOf("comment", other)?.remote_id).toBeNull();
  });
});

describe("the gate in front of tmb issue publish --note", () => {
  function runtimeWith(answer: string | null, errors: string[]): Runtime {
    return {
      attended: answer !== null,
      err: (text: string) => errors.push(text),
      cwd: () => dir,
      hookRun: () => ({ unattended: false }),
      openTerminal: () => ({ ask: async () => answer, close: () => undefined }),
    } as unknown as Runtime;
  }

  test("with no terminal it is refused before anything runs; on a terminal only after yes", async () => {
    const errors: string[] = [];
    expect(await new HumanGate(runtimeWith(null, errors)).allows(["issue", "publish", "--note", "X"])).toBe(false);
    expect(errors.join("\n")).toContain("nothing was done");
    expect(await new HumanGate(runtimeWith("no", [])).allows(["issue", "publish", "--note", "X"])).toBe(false);
    expect(await new HumanGate(runtimeWith("yes", [])).allows(["issue", "publish", "--note", "X"])).toBe(true);
  });
});
