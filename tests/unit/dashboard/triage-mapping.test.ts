// The issues waiting for triage take in a project's own label mapped to status/triage.
import { expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import { NO_FILTERS } from "../../../src/dashboard/record/insights.ts";
import { openRecord } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

test("an issue marked with the mapped label is waiting for triage, one with another label is not", () => {
  const record = openRecord({ labels: { groups: { status: { labels: { "status/triage": "Not triaged." } } }, mapping: { "needs-triage": "status/triage" } } });
  const { store } = record;
  try {
    const human = { kind: "human" } as const;
    const repoId = store.mirror.repoId(human, ".");
    store.createIssue(human, { title: "Own mark", repoId, labels: ["needs-triage"] });
    store.createIssue(human, { title: "Other", repoId, labels: ["bug"] });
    const db = new Database(record.path, { readonly: true });
    try {
      const { waiting } = new RecordQueries(db).insightFlow(record.dir, { period: { from: null, to: "2100-01-01" }, filters: NO_FILTERS, tzOffset: 0 });
      expect(waiting.issues.rows.map((row) => row.name)).toEqual(["Own mark"]);
    } finally {
      db.close();
    }
  } finally {
    record.close();
  }
});
