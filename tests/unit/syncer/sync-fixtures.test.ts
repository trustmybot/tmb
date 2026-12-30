import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../lib/git.ts";
import { dir, REMOTE, setUpEachTest } from "../../lib/sync-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

test.each(["first", "second"])("sync setup starts with a pristine repository (%s copy)", (copy) => {
  const file = join(dir, "fixture-change.txt");
  expect(git(dir, "rev-parse", "--is-inside-work-tree")).toBe("true");
  expect(git(dir, "config", "--local", "remote.origin.url")).toBe(`https://${REMOTE}.git`);
  expect(git(dir, "config", "--local", "remote.origin.fetch")).toBe("+refs/heads/*:refs/remotes/origin/*");
  expect(git(dir, "for-each-ref")).toBe("");
  expect(git(dir, "ls-files")).toBe("");
  expect(existsSync(file)).toBe(false);

  git(dir, "remote", "set-url", "origin", `https://github.com/example/${copy}.git`);
  writeFileSync(file, copy);
  git(dir, "add", "fixture-change.txt");
});
