// The rule that picks where a test run keeps its temporary folders (tests/lib/private-tmp.ts).
import { expect, setDefaultTimeout, test } from "bun:test";
import { onlyUserWrites, type FolderAccess } from "../lib/private-tmp.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const USER = 1000;
const folder = (mode: number, uid = USER, gid = USER): FolderAccess => ({ uid, gid, mode });
const root = folder(0o755, 0, 0);

test("Linux's /tmp, sticky bit and all, is every user's, and so is a folder below it", () => {
  const tmp = folder(0o1777, 0, 0);
  expect(onlyUserWrites([root, tmp], USER)).toBe(false);
  expect(onlyUserWrites([root, tmp, folder(0o700)], USER)).toBe(false);
});

test("the user's own folders, and root's, are the user's alone", () => {
  expect(onlyUserWrites([root, folder(0o755, 0, 0), folder(0o750), folder(0o755)], USER)).toBe(true);
});

test("another user's folder is not, nor one a shared group can write to unless a folder above shuts it out", () => {
  expect(onlyUserWrites([root, folder(0o755, 1001)], USER)).toBe(false);
  expect(onlyUserWrites([root, folder(0o775, USER, 50)], USER)).toBe(false);
  expect(onlyUserWrites([root, folder(0o775, USER, USER)], USER)).toBe(true);
  expect(onlyUserWrites([root, folder(0o700), folder(0o775, USER, 50)], USER)).toBe(true);
});
