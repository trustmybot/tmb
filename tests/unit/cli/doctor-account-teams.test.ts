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
