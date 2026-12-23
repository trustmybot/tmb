// Shared setup for the session-start test files, moved verbatim from the file they were split from.
import { afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, writeSetting } from "../../../../src/engine/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

/** The variables a test body assigns: each test file keeps them and binds them here, as an import cannot be assigned. */
export type Shared = { project: string };
let shared: Shared;

export function context(): string {
  return handleEvent({ type: "session-start", projectDir: shared.project, unattended: false }).context;
}

export function withStore(use: (store: Store) => void): void {
  const opened = openCopiedProjectStore(shared.project);
  if (!opened.ok) throw opened.error;
  try {
    use(opened.store);
  } finally {
    opened.store.close();
  }
}

export const HUMAN = { kind: "human" } as const;

/** The project settings onboarding fills, so a session start has none to ask for. */
export function onboarded(store: Store): void {
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
  writeSetting(store, HUMAN, "checks", ["bun test"]);
  writeSetting(store, HUMAN, "issue_sync", "open");
}

/** The per-test setup every test file of this subject runs; bun runs all files in one process, so each file calls it. */
export function setUpEachTest(bindings: Shared): void {
  shared = bindings;
  beforeEach(() => {
    shared.project = mkdtempSync(path.join(tmpdir(), "tmb-session-"));
  });

  afterEach(() => {
    rmSync(shared.project, { recursive: true, force: true });
  });
}
