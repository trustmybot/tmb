// `tmb issue publish <id>`, the Human's step that publishes a local issue to its repo's remote
// (trustmybot/tmb#409), on made-up answers in the shape `gh api --include` prints: no network, no
// `gh`, nothing written to any real repository.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATIONS, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { IssueCommand, type GhFor, publishIssue } from "../../../src/cli/commands/issue.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import type { Runtime } from "../../../src/cli/program/index.ts";
import { type Answer, type Ask, type Change, type Changes, Folder, type Send } from "../../../src/syncer/index.ts";
import { readGhOutput } from "../../../src/syncer/transport.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REMOTE = "github.com/trustmybot/tmb";
const URL7 = "https://github.com/trustmybot/tmb/issues/7";
const HUMAN = { kind: "human" } as const;

let dir: string;
let store: Store;

function git(cwd: string, ...args: string[]): void {
  const ran = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tmb-publish-"));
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
 * A remote that creates every issue it is sent as number 7, or answers `refuse` instead; it records
 * what it was sent and in which folder. Its answer shows the labels and assignees sent, as GitHub
 * does, less those named in `drops`.
 */
function remote(refuse?: Answer, drops: string[] = []): { ghFor: GhFor; sent: Change[]; asked: string[]; dirs: string[] } {
  const sent: Change[] = [];
  const asked: string[] = [];
  const dirs: string[] = [];
  const send: Send = async (change) => {
    sent.push(change);
    if (refuse !== undefined) return refuse;
    const kept = (key: string): string[] => ((change.fields[key] as string[] | undefined) ?? []).filter((name) => !drops.includes(name));
    return printed(201, { node_id: "I_7", number: 7, html_url: URL7, ...change.fields, labels: kept("labels").map((name) => ({ name })), assignees: kept("assignees").map((login) => ({ login })) });
  };
  const ask: Ask = async (request) => {
    asked.push(request.path);
    return printed(200, [{ node_id: "M1", number: 3, title: "Level 1" }]);
  };
  return { ghFor: (folder) => (dirs.push(folder), { ask, send }), sent, asked, dirs };
}

/** The command as the Human runs it once the gate let it through, with what it printed. */
async function publish(id: string, ghFor: GhFor, ...flags: string[]): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const command = new IssueCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => dir }, ghFor);
  const code = await command.run(["publish", id, ...flags]);
  return { code, out, err };
}

const localIssue = (fields: Record<string, unknown> = {}): string => OPERATIONS.issue_create.run(store, HUMAN, { title: "Publish me", body: "the body", ...fields }).id;

/** Every event the record holds, so a refusal can show it wrote none. */
const events = (): number => store.recentEventKinds(100_000).length;

/** The remote's milestone "Level 1", as the syncer last read it. */
function mirrorMilestone(): void {
  const at = "2026-11-26T00:00:00Z";
  const changes: Changes = {
    milestones: [{ remote: REMOTE, remoteId: "M1", remoteUpdatedAt: at, gone: false, url: "https://github.com/trustmybot/tmb/milestone/3", author: "octocat", createdAt: at, number: 3, title: "Level 1", description: "", state: "open" }],
    issues: [],
    comments: [],
    pullRequests: [],
  };
  new Folder(store, ".").fold(changes);
}

describe("tmb issue publish, once the Human typed yes", () => {
  test("creates the issue on origin's remote with its title and body only, then records its remote, remote id and url once", async () => {
    const id = localIssue();
    const fake = remote();
    const { code, out } = await publish(id, fake.ghFor);
    expect(code).toBe(0);
    expect(out.join("\n")).toBe(`Published issue ${id} as ${URL7}`);
    expect(fake.sent).toEqual([{ host: "github.com", path: "repos/trustmybot/tmb/issues", method: "POST", fields: { title: "Publish me", body: "the body", labels: ["status/triage"] } }]);
    expect(fake.dirs).toEqual([dir]);
    const row = store.mirror.rowOf("issue", id)!;
    expect(row).toMatchObject({ remote: REMOTE, remote_id: "I_7", remote_url: URL7 });
    expect(store.getIssue(id)?.remoteUrl).toBe(URL7);
    // The record names the Human, and the syncer now finds it by its number on the remote.
    expect(store.history(id).at(-1)?.actor).toEqual(HUMAN);
    expect(store.mirror.issueIdOn(REMOTE, 7)).toBe(id);
  });

  test("with --json it prints the issue as the record holds it after", async () => {
    const id = localIssue();
    const { code, out } = await publish(id, remote().ghFor, "--json");
    expect(code).toBe(0);
    expect(JSON.parse(out.join("\n"))).toMatchObject({ id, title: "Publish me", remoteUrl: URL7 });
  });

  test("a mirrored milestone goes along by its number on the remote", async () => {
    mirrorMilestone();
    const id = localIssue({ milestone: "Level 1" });
    const fake = remote();
    const { code, out } = await publish(id, fake.ghFor);
    expect(code).toBe(0);
    expect(fake.sent[0]?.fields).toEqual({ title: "Publish me", body: "the body", milestone: 3, labels: ["status/triage"] });
    expect(out.join("\n")).not.toContain("milestone");
  });

  test("a local milestone is left off the remote, and the answer says so", async () => {
    const id = localIssue({ milestone: "Only here" });
    const fake = remote();
    const { code, out } = await publish(id, fake.ghFor);
    expect(code).toBe(0);
    expect(fake.sent[0]?.fields).toEqual({ title: "Publish me", body: "the body", labels: ["status/triage"] });
    expect(fake.asked).toEqual([]);
    expect(out.join("\n")).toContain("Its milestone Only here is not on the remote, so the issue there has none.");
  });

  test("labels and assignees go along, and the syncer's next fold of the remote's issue keeps them", async () => {
    const id = localIssue({ labels: ["theme/regression", "status/triage"], assignees: ["octocat"] });
    const fake = remote();
    const { code, out } = await publish(id, fake.ghFor);
    expect(code).toBe(0);
    expect(fake.sent[0]?.fields).toEqual({ title: "Publish me", body: "the body", labels: ["theme/regression", "status/triage"], assignees: ["octocat"] });
    expect(out.join("\n")).toBe(`Published issue ${id} as ${URL7}`);
    const at = "2026-12-01T00:00:00Z";
    const issue = { remote: REMOTE, remoteId: "I_7", remoteUpdatedAt: at, gone: false, url: URL7, author: "octocat", createdAt: at, number: 7, title: "Publish me", body: "the body" };
    new Folder(store, ".").fold({
      milestones: [],
      issues: [{ ...issue, state: "open", stateReason: null, status: null, type: null, labels: ["theme/regression", "status/triage"], assignees: ["octocat"], fields: null, milestoneRemoteId: null }],
      comments: [],
      pullRequests: [],
    });
    expect(store.getIssue(id)).toMatchObject({ labels: ["theme/regression", "status/triage"], assignees: ["octocat"] });
  });

  test("a label or assignee the remote's answer does not show is named in the result", async () => {
    const id = localIssue({ labels: ["theme/regression", "status/triage"], assignees: ["octocat", "ghost"] });
    const result = await publishIssue(store, dir, id, remote(undefined, ["status/triage", "ghost"]).ghFor);
    expect(result).toMatchObject({ ok: true, labelsLeftOff: ["status/triage"], assigneesLeftOff: ["ghost"], typeLeftOff: null });
  });

  test("a label or assignee the remote's answer does not show is named in the command's text", async () => {
    const id = localIssue({ labels: ["theme/regression", "status/triage"], assignees: ["octocat", "ghost"] });
    const { code, out } = await publish(id, remote(undefined, ["status/triage", "ghost"]).ghFor);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("The remote does not show its label status/triage, assignee ghost, so the issue there lacks them.");
  });

  test("a type is never sent, and the result says it was left off", async () => {
    const id = localIssue({ type: "bug" });
    const fake = remote();
    const result = await publishIssue(store, dir, id, fake.ghFor);
    expect(result).toMatchObject({ ok: true, typeLeftOff: "bug" });
    expect(fake.sent[0]?.fields).toEqual({ title: "Publish me", body: "the body", labels: ["status/triage"] });
  });

  test("a type left off is named in the command's text", async () => {
    const id = localIssue({ type: "bug" });
    const { code, out } = await publish(id, remote().ghFor);
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("Its type bug is not sent, so the issue on the remote has no type.");
  });

  test("an issue with no labels, assignees or type leaves nothing off and sends no new keys", async () => {
    // A list without status/triage, so issue_create marks nothing and the issue has no labels.
    writeSetting(store, HUMAN, "labels", { groups: {} });
    const id = localIssue();
    const fake = remote();
    const result = await publishIssue(store, dir, id, fake.ghFor);
    expect(result).toMatchObject({ ok: true, milestoneLeftOff: null, typeLeftOff: null, labelsLeftOff: [], assigneesLeftOff: [] });
    expect(Object.keys(fake.sent[0]!.fields).sort()).toEqual(["body", "title"]);
  });

  test("an issue of a repo in the workspace is published to that repo's origin, from its folder", async () => {
    const sub = join(dir, "web");
    mkdirSync(sub);
    git(sub, "init", "-q");
    git(sub, "remote", "add", "origin", "git@github.com:trustmybot/web.git");
    const repoId = store.registerRepo(HUMAN, "web");
    const id = store.createIssue(HUMAN, { title: "Web work", body: "", repoId });
    const fake = remote();
    expect((await publish(id, fake.ghFor)).code).toBe(0);
    expect(fake.dirs).toEqual([sub]);
    expect(fake.sent[0]?.path).toBe("repos/trustmybot/web/issues");
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ remote: "github.com/trustmybot/web" });
  });

  test("with issue_remote set to another remote, the issue is published to that remote's repository", async () => {
    git(dir, "remote", "add", "upstream", "https://github.com/upstream-org/tmb.git");
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    const id = localIssue();
    const fake = remote();
    expect((await publish(id, fake.ghFor)).code).toBe(0);
    expect(fake.sent[0]?.path).toBe("repos/upstream-org/tmb/issues");
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ remote: "github.com/upstream-org/tmb" });
  });

  test("a workspace repo's own issue_remote wins over the workspace's", async () => {
    const sub = join(dir, "web");
    mkdirSync(sub);
    git(sub, "init", "-q");
    git(sub, "remote", "add", "origin", "git@github.com:trustmybot/web.git");
    git(sub, "remote", "add", "upstream", "git@github.com:upstream-org/web.git");
    writeSetting(store, HUMAN, "issue_remote", "elsewhere/tmb");
    writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", issue_remote: "upstream" } });
    const repoId = store.registerRepo(HUMAN, "web");
    const id = store.createIssue(HUMAN, { title: "Web work", body: "", repoId });
    const fake = remote();
    expect((await publish(id, fake.ghFor)).code).toBe(0);
    expect(fake.sent[0]?.path).toBe("repos/upstream-org/web/issues");
  });
});

describe("a publish that is refused changes nothing on the remote or in the record", () => {
  test("an issue whose title or body holds a bare record id names the id and says to edit the issue first", async () => {
    const other = localIssue({ title: "Another" });
    for (const fields of [{ title: `Follows ${other}` }, { body: `Split from ${other.toLowerCase()}.` }]) {
      const id = localIssue(fields);
      const fake = remote();
      const before = events();
      const { code, err } = await publish(id, fake.ghFor);
      expect(code).toBe(1);
      expect(err.join("\n")).toContain(other);
      expect(err.join("\n")).toContain("name it by its title, with its GitHub link once published, or its dashboard link marked local only");
      expect(err.join("\n")).toContain("Edit the issue first");
      expect(fake.sent).toEqual([]);
      expect(events()).toBe(before);
      expect(store.mirror.rowOf("issue", id)).toMatchObject({ remote_id: null });
    }
  });

  test("an id inside a dashboard link is not bare, so the issue is published", async () => {
    const other = localIssue({ title: "Another" });
    const id = localIssue({ body: `Local only: http://localhost:7477/#/issues/${other}` });
    expect((await publish(id, remote().ghFor)).code).toBe(0);
  });

  test("an id the record does not hold", async () => {
    const fake = remote();
    const before = events();
    const { code, err } = await publish("01KA0000000000000000000000", fake.ghFor);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("no issue 01KA0000000000000000000000 in the record");
    expect(fake.sent).toEqual([]);
    expect(events()).toBe(before);
  });

  test("an issue already published names its url, and nothing is sent", async () => {
    const id = localIssue();
    await publish(id, remote().ghFor);
    const fake = remote();
    const before = events();
    const { code, err } = await publish(id, fake.ghFor);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain(`issue ${id} is published already, as ${URL7}`);
    expect(fake.sent).toEqual([]);
    expect(events()).toBe(before);
  });

  test("a repo whose origin names no GitHub repository", async () => {
    git(dir, "remote", "remove", "origin");
    const id = localIssue();
    const fake = remote();
    const before = events();
    const { code, err } = await publish(id, fake.ghFor);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("names no GitHub repository");
    expect(fake.sent).toEqual([]);
    expect(events()).toBe(before);
    expect(store.mirror.rowOf("issue", id)?.remote_id).toBeNull();
  });

  test("an issue_remote that names no remote refuses, instead of publishing to origin", async () => {
    writeSetting(store, HUMAN, "issue_remote", "upstream");
    const id = localIssue();
    const fake = remote();
    const before = events();
    const { code, err } = await publish(id, fake.ghFor);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("issue_remote upstream in");
    expect(err.join("\n")).toContain("names no GitHub repository");
    expect(fake.sent).toEqual([]);
    expect(events()).toBe(before);
  });

  test("a remote gh cannot read, or a gh failure, is named in plain words", async () => {
    const id = localIssue();
    const cases: [Answer, string][] = [
      [{ sent: false, why: "no_client", said: "gh is not installed" }, "gh, GitHub's command line, is not installed"],
      [{ sent: false, why: "no_sign_in", said: "" }, "gh is not signed in to GitHub"],
      [{ sent: false, why: "failed", said: "boom" }, "gh failed: boom"],
      [printed(404, { message: "Not Found" }), "GitHub does not show trustmybot/tmb to your account"],
      [printed(403, { message: "Forbidden" }), "no write access there"],
      [printed(410, { message: "Issues are disabled for this repo" }), "issues are turned off in trustmybot/tmb"],
    ];
    const before = events();
    for (const [answer, said] of cases) {
      const { code, err } = await publish(id, remote(answer).ghFor);
      expect(code).toBe(1);
      expect(err.join("\n")).toContain(said);
      expect(err.join("\n")).toContain("Nothing changed on the remote or in the record.");
    }
    expect(events()).toBe(before);
    expect(store.mirror.rowOf("issue", id)?.remote_id).toBeNull();
  });

  test("when gh created the issue but the record cannot take it, the refusal says so with the url", async () => {
    const holder = localIssue();
    await publish(holder, remote().ghFor);
    // A second issue that the remote answers with the same address, which the record holds already.
    const id = localIssue({ title: "Another" });
    const { code, err } = await publish(id, remote().ghFor);
    expect(code).toBe(1);
    expect(err.join("\n")).toContain(`gh created the issue at ${URL7}, but the record could not take it`);
    expect(store.mirror.rowOf("issue", id)?.remote_id).toBeNull();
  });
});

describe("the gate in front of tmb issue publish", () => {
  /** A runtime with a terminal that answers `answer`, or none. */
  function runtimeWith(answer: string | null, errors: string[]): Runtime {
    return {
      attended: answer !== null,
      err: (text: string) => errors.push(text),
      cwd: () => dir,
      hookRun: () => ({ unattended: false }),
      openTerminal: () => ({ ask: async () => answer, close: () => undefined }),
    } as unknown as Runtime;
  }

  test("with no terminal, as in an agent's shell, it is refused before anything runs", async () => {
    const errors: string[] = [];
    const allowed = await new HumanGate(runtimeWith(null, errors)).allows(["issue", "publish", "01KA0000000000000000000000"]);
    expect(allowed).toBe(false);
    expect(errors.join("\n")).toContain("is a step only the Human may take (to publish a local issue to its repo's remote)");
    expect(errors.join("\n")).toContain("nothing was done");
  });

  test("an unattended run is refused too: only the review mode may be set without a terminal", async () => {
    const errors: string[] = [];
    const runtime = { ...runtimeWith(null, errors), hookRun: () => ({ unattended: true }) } as unknown as Runtime;
    expect(await new HumanGate(runtime).allows(["issue", "publish", "X"])).toBe(false);
  });

  test("on a terminal it runs only after the Human types yes", async () => {
    expect(await new HumanGate(runtimeWith("yes", [])).allows(["issue", "publish", "X"])).toBe(true);
    const errors: string[] = [];
    expect(await new HumanGate(runtimeWith("no", errors)).allows(["issue", "publish", "X"])).toBe(false);
    expect(errors.join("\n")).toContain("needs yes typed on the terminal; nothing was done");
  });

  test("listing and showing issues stay open to anyone", async () => {
    expect(await new HumanGate(runtimeWith(null, [])).allows(["issue", "list"])).toBe(true);
    expect(await new HumanGate(runtimeWith(null, [])).allows(["issue", "show", "X"])).toBe(true);
  });
});
