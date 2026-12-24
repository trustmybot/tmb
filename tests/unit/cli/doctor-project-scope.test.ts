// `tmb doctor` says how to grant the scope the issues' GitHub Projects need, once the sync learnt it is lacking.
import { beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { formatFindings, runChecks, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { git } from "../../lib/git.ts";
import { env, of, project, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

/** Keeps the lack as a batched ask does; null once the scope is granted. */
const lacks = (scope: string | null, remote = "github.com/octo/shop"): void =>
  record.store.mirror.putSyncRow({ remote, list: "project_scope", tag: null, since: null, resume: scope, syncedAt: null, fullPassAt: null, waitUntil: null, claimedBy: null, claimUntil: null, lastError: null });
const findings = () => of(runChecks(env()), "github projects");

beforeEach(() => void git(project, "remote", "add", "origin", "https://github.com/octo/shop.git"));

test("a remote remembered as lacking the scope gives one warning with the command, and no session start counts it", () => {
  const before = sessionStartLine(env());
  lacks("read:project");
  expect(findings().map((finding) => finding.status)).toEqual(["warn"]);
  expect(formatFindings(findings())).toContain("`gh auth refresh -s read:project`");
  expect(sessionStartLine(env())).toBe(before);
});

test("on another host the command names it", () => {
  git(project, "remote", "set-url", "origin", "https://octo.ghe.com/octo/shop.git");
  lacks("read:project", "octo.ghe.com/octo/shop");
  expect(formatFindings(findings())).toContain("`gh auth refresh -s read:project -h octo.ghe.com`");
});

test("nothing is said when nothing is lacking, once it is granted, or with issue sync off", () => {
  expect(findings()).toEqual([]);
  lacks(null);
  expect(findings()).toEqual([]);
  lacks("read:project");
  record.set("sync", { issues: { enabled: false } });
  expect(findings()).toEqual([]);
});
