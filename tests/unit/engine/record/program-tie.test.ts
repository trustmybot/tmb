// The program a project is tied to, as the record keeps it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, recordProgramMove, tiedProgram, tieProgram } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test("a move to another build keeps the tie in force, so the session start after it still rewires the hosts", () => {
  const project = mkdtempSync(path.join(tmpdir(), "tmb-program-tie-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  try {
    const tie = { program: "tmb", version: "1.0.0", command: ["/opt/bin/tmb"] };
    tieProgram(store, { kind: "human" }, tie);
    recordProgramMove(store, { kind: "human" }, { program: "tmb", from: "1.0.0", to: "1.1.0" });
    const moved = store.listSettingChanges("program").at(-1)!;
    expect(moved.oldValue).toBe(moved.newValue);
    expect(tiedProgram(store)).toEqual(tie);
    expect(store.history(moved.id)[0]!.data).toMatchObject({ moved: { program: "tmb", from: "1.0.0", to: "1.1.0" } });
  } finally {
    store.close();
    rmSync(project, { recursive: true, force: true });
  }
});
