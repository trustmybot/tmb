// What the `tmb_files` setting says about git against what tmb last applied of it.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { appliedTmbFiles, markTmbFilesApplied, openProjectStore, tmbFilesChanged, writeSetting } from "../../../../src/engine/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-files-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  opened.store.close();
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function setTmbFiles(value: "shared" | "private"): void {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    writeSetting(opened.store, { kind: "human" }, "tmb_files", value);
  } finally {
    opened.store.close();
  }
}

describe("tmbFilesChanged and appliedTmbFiles", () => {
  test("a project with nothing applied holds private, and only a setting that differs from the applied value is a change", () => {
    expect([appliedTmbFiles(project), tmbFilesChanged(project)]).toEqual(["private", false]);

    setTmbFiles("shared");
    expect([appliedTmbFiles(project), tmbFilesChanged(project)]).toEqual(["private", true]);
    markTmbFilesApplied(project, "shared");
    expect([appliedTmbFiles(project), tmbFilesChanged(project)]).toEqual(["shared", false]);

    setTmbFiles("private");
    expect(tmbFilesChanged(project)).toBe(true);
    markTmbFilesApplied(project, "private");
    expect([appliedTmbFiles(project), tmbFilesChanged(project)]).toEqual(["private", false]);
  });

  test("a config file that does not read is no change", () => {
    setTmbFiles("shared");
    markTmbFilesApplied(project, "shared");
    appendFileSync(path.join(project, ".tmb", "config.toml"), "not toml [\n");
    expect(tmbFilesChanged(project)).toBe(false);
  });
});
