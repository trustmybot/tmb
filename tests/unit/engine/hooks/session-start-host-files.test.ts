// The session start's line on a refresh of the host files, and what the planner's role says to do with it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, HOST_FILES_HEADING, plannerRole } from "../../../../src/engine/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test("the section holds the line alone, attended or not; the planner's role says what to do with it", () => {
  const project = mkdtempSync(path.join(tmpdir(), "tmb-host-files-"));
  try {
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    opened.store.close();
    const line = "tmb refreshed this project's host files from tmb 1.0.0 to 1.1.0: 2 changes, kept in the record.";
    const start = (unattended: boolean, refreshed?: string) => handleEvent({ type: "session-start", projectDir: project, unattended, refreshed }).context;
    expect(start(false, line)).toContain(`${HOST_FILES_HEADING}\n\n${line}\n`);
    expect(start(true, line)).toContain(`${HOST_FILES_HEADING}\n\n${line}\n`);
    expect(plannerRole).toContain("Tell the Human in one line what tmb doctor finds and which host files were refreshed; unattended, name them in your answer.");
    expect(start(false)).not.toContain(HOST_FILES_HEADING);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
