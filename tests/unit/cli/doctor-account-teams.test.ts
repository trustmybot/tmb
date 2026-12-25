// While the sync cannot read the teams the account is in, `tmb doctor` says so and how to grant the scope (trustmybot/tmb#1042).
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { formatFindings, runChecks, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { git } from "../../lib/git.ts";
import { env, of, project, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const REMOTE = "github.com/octo/shop";
const SCOPE = "Your token has not been granted\nthe required scopes.";
/** Keeps a refused read as the sync does, with the teams read before it. */
const refused = (why = SCOPE, remote = REMOTE, waitUntil: string | null = null, teams: Record<string, string[]> = {}): void => keep(remote, teams, why, waitUntil);
const read = (): void => keep(REMOTE, { zax: ["core"] }, null, null);
const keep = (remote: string, teams: Record<string, string[]>, lastError: string | null, waitUntil: string | null): void =>
  record.putSyncRow(remote, "teams", { resume: JSON.stringify({ readAt: new Date().toISOString(), asked: ["zax"], teams }), lastError, waitUntil });
const findings = () => of(runChecks(env()), "account teams");

beforeEach(() => {
  git(project, "remote", "add", "origin", `https://${REMOTE}.git`);
  record.set("account", "zax");
  record.set("sync", { preset: "participating" });
});

describe("tmb doctor", () => {
  test("warns with what the remote said, what the sync goes on with and the command, and no session start counts it", () => {
    const before = sessionStartLine(env());
    refused();
    expect(findings()).toMatchObject([
      {
        status: "warn",
        summary: 'the sync could not read the teams the account is in for github.com/octo/shop, and goes on with none, as none was read before: "Your token has not been granted the required scopes."',
        fix: { say: "`gh auth refresh -s read:org`, if gh's sign-in lacks the scope read:org" },
      },
    ]);
    expect(formatFindings(findings())).toContain("`gh auth refresh -s read:org`");
    expect(sessionStartLine(env())).toBe(before);
    // The lists of the remote were read, so the check of the sync itself says nothing of it.
    expect(of(runChecks(env()), "remote sync").map((finding) => finding.status)).toEqual(["ok"]);
    refused(SCOPE, REMOTE, null, { zax: ["core"] });
    expect(findings()[0]!.summary).toContain("goes on with those last read");
  });

  test("on another host the command names it", () => {
    git(project, "remote", "set-url", "origin", "https://octo.ghe.com/octo/shop.git");
    refused(SCOPE, "octo.ghe.com/octo/shop");
    expect(formatFindings(findings())).toContain("`gh auth refresh -s read:org -h octo.ghe.com`");
  });

  test("says nothing when they are read, when the remote only asked for a wait, and when no filter counts them", () => {
    expect(findings()).toEqual([]);
    read();
    expect(findings()).toEqual([]);
    refused("the remote asked for a wait until later", REMOTE, "2030-01-01T00:00:00.000Z");
    expect(findings()).toEqual([]);
    refused();
    expect(findings()).toHaveLength(1);
    record.set("sync", { preset: "all-activity" });
    expect(findings()).toEqual([]);
    record.set("sync", { enabled: false, preset: "participating" });
    expect(findings()).toEqual([]);
  });
});

describe("the search for the pull requests the account reviewed", () => {
  const LISTS_READ = "2026-12-01T00:00:00.000Z";
  const REFUSED = "failed: the pull requests ghost reviewed: the remote answered 422: The listed users cannot be searched";
  const said = () => of(runChecks(env()), "remote sync");

  test("one refused is named by itself, and the read of the lists is still said to have run", () => {
    record.putSyncRow(REMOTE, "issues", { syncedAt: LISTS_READ });
    record.putSyncRow(REMOTE, "reviewed", { resume: JSON.stringify([{ login: "ghost", from: null, refused: REFUSED }]), lastError: REFUSED });
    expect(said()).toMatchObject([
      { status: "ok", summary: `the project: ${REMOTE} last synced ${LISTS_READ}` },
      { status: "warn", summary: `the project: the search of ${REMOTE} for the pull requests the account reviewed was refused (${REFUSED}); the rest of the sync goes on`, fix: { say: expect.stringContaining("check the logins in the account setting") } },
    ]);
  });

  test("a list's own error still says the read did not run, and a wait asked for the search is no warning", () => {
    record.putSyncRow(REMOTE, "issues", { syncedAt: LISTS_READ, lastError: "no_network: offline" });
    expect(said().map(({ summary }) => summary)).toEqual([expect.stringContaining("did not run (no_network: offline)")]);
    record.putSyncRow(REMOTE, "issues", { syncedAt: LISTS_READ, lastError: null });
    record.putSyncRow(REMOTE, "reviewed", { lastError: "rate_limited: a wait", waitUntil: "2030-01-01T00:00:00.000Z" });
    expect(said().map(({ status }) => status)).toEqual(["ok"]);
  });
});

describe("in a workspace, each repo by its own settings (trustmybot/tmb#1048)", () => {
  const remoteOf = (name: string): string => `github.com/octo/${name}`;
  const lacks = (name: string): void => record.putSyncRow(remoteOf(name), "project_scope", { resume: "read:project" });
  const signedInAs = (name: string, login: string): void => record.putSyncRow(remoteOf(name), "backfills", { resume: JSON.stringify({ account: login, kinds: {} }) });
  const repos = (web: Record<string, unknown>, api: Record<string, unknown> = {}): void => record.set("repos", { web: { base_branch: "main", ...web }, api: { base_branch: "main", ...api } });
  const said = (check: string): string[] => of(runChecks(env()), check).map((finding) => finding.summary);

  beforeEach(() => {
    for (const name of ["web", "api"]) {
      git(project, "init", "-q", `${project}/${name}`);
      git(`${project}/${name}`, "remote", "add", "origin", `https://${remoteOf(name)}.git`);
      signedInAs(name, "Zax");
      lacks(name);
      refused(SCOPE, remoteOf(name));
    }
  });

  test("with no repo value, one finding speaks for both and names no repo", () => {
    record.set("account", "ann");
    repos({});
    expect(said("account")).toEqual([`account is ann, but the sync signs in to ${remoteOf("api")}, ${remoteOf("web")} as Zax`]);
    expect(said("github projects")).toEqual([`the sync leaves out the GitHub Projects of the issues of ${remoteOf("api")}, ${remoteOf("web")}: gh's sign-in lacks the scope read:project`]);
    expect(said("account teams")).toEqual([expect.stringContaining(`the teams the account is in for ${remoteOf("api")}, ${remoteOf("web")}, and goes on`)]);
    record.set("account", "zax");
    record.set("sync", { enabled: false });
    expect(said("remote sync")).toEqual(["sync is off: the remote's changes are not brought in"]);
    for (const check of ["account", "github projects", "account teams"]) expect(said(check)).toEqual([]);
  });

  test("a repo's own account and sync are judged for it alone, and it is named", () => {
    repos({ account: "ann", sync: { issues: { filter: ["team-mentioned"] } } }, { sync: { enabled: false } });
    expect(said("account")).toEqual([`the repo web's account is ann, but the sync signs in to ${remoteOf("web")} as Zax`]);
    expect(said("github projects")).toEqual([`the sync leaves out the GitHub Projects of the issues of ${remoteOf("web")} (the repo web): gh's sign-in lacks the scope read:project`]);
    expect(said("account teams")).toEqual([expect.stringContaining(`for ${remoteOf("web")} (the repo web), and goes on`)]);
    expect(said("remote sync")).toEqual(["api: sync is off: the remote's changes are not brought in", expect.stringContaining(`web: ${remoteOf("web")} is not synced yet`)]);
  });

  test("with the workspace's sync off, a repo that turns it on is still checked", () => {
    record.set("sync", { enabled: false });
    repos({ account: "ann", sync: { enabled: true } });
    expect(said("account")).toHaveLength(1);
    expect(said("remote sync")).toHaveLength(2);
  });

  test("on one remote, a repo whose sync has no effect is named with why; equal settings, or one that is off, give no line", () => {
    git(`${project}/web`, "remote", "set-url", "origin", `https://${remoteOf("api")}.git`);
    const lines = () => of(runChecks(env()), "remote sync").filter(({ summary }) => summary.includes("no effect"));
    const why = `api is on ${remoteOf("api")} too, and a remote is read by the settings of the first of its repos, by path, whose sync is on`;
    repos({ sync: { issues: { state: "all" } } });
    expect(lines()).toMatchObject([{ status: "warn", summary: `web: its own sync has no effect on what is read: ${why}`, fix: { say: `ask the planner to set what is read in the sync of the repo api, or to take it out of the repo web's; direction and push there still count` } }]);
    repos({}, { sync: { issues: { state: "all" } } });
    expect(lines()).toMatchObject([{ status: "ok", summary: `web: the workspace's sync has no effect on what is read there: ${why}` }]);
    // Direction and push say what is sent, where a repo's own always count.
    repos({ sync: { issues: { direction: "bidirectional", push: ["fields"] } } }, { sync: { issues: { state: "all" } } });
    expect(lines()).toMatchObject([{ status: "ok", summary: `web: the workspace's sync has no effect on what is read there: ${why}` }]);
    repos({ sync: { issues: { direction: "bidirectional", push: ["fields"] } } });
    expect(lines()).toEqual([]);
    repos({ sync: { issues: { state: "open" } } });
    expect(lines()).toEqual([]);
    repos({ sync: { issues: { state: "all" } } }, { sync: { enabled: false } });
    expect(lines()).toEqual([]);
  });

  test("on a fork, the lines are about the remote issue_remote names, which the sync reads, not origin", () => {
    const upstream = "github.com/octo/upstream";
    record.set("issue_remote", "octo/upstream");
    record.putSyncRow(upstream, "issues", { syncedAt: "2026-12-01T00:00:00.000Z" });
    record.putSyncRow(remoteOf("web"), "issues", { lastError: "no_network: offline" });
    repos({ sync: { issues: { state: "all" } } });
    expect(said("remote sync")).toEqual([
      `api: ${upstream} last synced 2026-12-01T00:00:00.000Z`,
      `web: ${upstream} last synced 2026-12-01T00:00:00.000Z`,
      expect.stringContaining(`web: its own sync has no effect on what is read: api is on ${upstream} too`),
    ]);
    repos({ issue_remote: "fork" });
    git(`${project}/web`, "remote", "add", "fork", "/srv/git/fork.git");
    expect(said("remote sync")).toContain("web: issue_remote fork names no GitHub repository, so the record is all there is");
  });
});
