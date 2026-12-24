// `tmb doctor` says when the `account` setting does not include the login the sync signs in as.
import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { formatFindings, runChecks, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { git } from "../../lib/git.ts";
import { env, of, project, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** Keeps the login as a poll or a backfill does. */
const signedInAs = (login: string): void =>
  record.store.mirror.putSyncRow({ remote: "github.com/octo/shop", list: "backfills", tag: null, since: null, resume: JSON.stringify({ account: login, kinds: {} }), syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null });
const accountFindings = () => of(runChecks(env()), "account");

beforeEach(() => void git(project, "remote", "add", "origin", "https://github.com/octo/shop.git"));

test("an account without the signed-in login gives a warning that names both", () => {
  record.set("account", ["ann", "ann-work"]);
  signedInAs("Zax");
  const findings = accountFindings();
  expect(findings.map((finding) => finding.status)).toEqual(["warn"]);
  expect(formatFindings(findings)).toContain("! account: account is ann, ann-work, but the sync signs in to github.com/octo/shop as Zax");
});

test("the warning is doctor's alone: a session start does not count it", () => {
  const before = sessionStartLine(env());
  record.set("account", "ann");
  signedInAs("Zax");
  expect(sessionStartLine(env())).toBe(before);
});

test("nothing is said when account includes the login in any case, is not set, or the login is not known", () => {
  record.set("account", "ann");
  expect(accountFindings()).toEqual([]);
  signedInAs("Zax");
  record.set("account", ["ann", "ZAX"]);
  expect(accountFindings()).toEqual([]);
});

test("nothing is said with no account set, or with sync off", () => {
  signedInAs("Zax");
  expect(accountFindings()).toEqual([]);
  record.set("account", "ann");
  const off = { enabled: false };
  record.set("sync", { issues: off, pull_requests: off, labels: off, milestones: off });
  expect(accountFindings()).toEqual([]);
});
