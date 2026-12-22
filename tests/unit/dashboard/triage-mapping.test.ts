// The issues waiting for triage take in a project's own label mapped to status/triage.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { openProjectStore, projectDbPath, writeSetting } from "../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test("an issue marked with the mapped label is waiting for triage, one with another label is not", () => {
  const project = mkdtempSync(path.join(tmpdir(), "tmb-triage-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  const store = opened.store;
  try {
    const human = { kind: "human" } as const;
    writeSetting(store, human, "labels", { groups: { status: { labels: { "status/triage": "Not triaged." } } }, mapping: { "needs-triage": "status/triage" } });
    const repoId = store.mirror.repoId(human, ".");
    store.createIssue(human, { title: "Own mark", repoId, labels: ["needs-triage"] });
    store.createIssue(human, { title: "Other", repoId, labels: ["bug"] });
    const db = new Database(projectDbPath(project), { readonly: true });
    try {
      const { waiting } = new RecordQueries(db).insightFlow(project, { period: { from: null, to: "2100-01-01" }, filters: {}, tzOffset: 0 } as never);
      expect(waiting.issues.rows.map((row) => row.name)).toEqual(["Own mark"]);
    } finally {
      db.close();
    }
  } finally {
    store.close();
    rmSync(project, { recursive: true, force: true });
  }
});
