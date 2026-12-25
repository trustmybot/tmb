// A key pasted on a page of the dashboard that writes a setting (trustmybot/tmb#1059): refused as a bad
// request that says where a key belongs, repeated nowhere and stored nowhere.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { labelsInForce, saveLabels } from "../../../src/dashboard/routes/labels.ts";
import { saveTheme } from "../../../src/dashboard/routes/theme.ts";
import { saveTypes } from "../../../src/dashboard/routes/types.ts";
import type { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

/** The page's counts, which a write does not read. */
const COUNTS = { openIssuesByLabel: () => ({}), issuesByLabel: () => ({}) } as unknown as RecordQueries;
const HUMAN = { kind: "human" } as const;
/** A piece of the key, which a clipped copy would still hold. */
const PIECE = "Ab1cAb1c";
// Made up and put together here, so no secret scanner reads one in the file.
const KEY = ["sk", "ant", "api03", "Ab1c".repeat(20)].join("-");

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-key-page-"));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

test.each<[string, () => unknown, string]>([
  ["Labels", () => saveLabels(store, HUMAN, { read: labelsInForce(store, project, COUNTS).list, list: { groups: {}, other: { a: KEY } } }), "labels.other.a"],
  ["Types", () => saveTypes(store, HUMAN, { read: {}, list: { [KEY]: "x" } }), "a name in types"],
  ["Theme, as the value", () => saveTheme(store, HUMAN, { key: "theme", value: KEY }), "dashboard.theme"],
  ["Theme, as the name", () => saveTheme(store, HUMAN, { key: KEY, value: "x" }), "a name in dashboard"],
])("a key is refused and stored nowhere: %s", (_, write, place) => {
  let refused: { status?: number; message?: string } = {};
  try {
    write();
  } catch (error) {
    refused = error as Error;
  }
  expect(refused.status).toBe(400);
  expect(refused.message).toContain(`${place} has the shape of an API key; a key belongs in the operating system's credential store or an environment variable`);
  expect(refused.message).not.toContain(PIECE);
  expect(store.listSettingChanges()).toEqual([]);
  const files = readdirSync(project, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  expect(files.filter((entry) => readFileSync(path.join(entry.parentPath, entry.name)).includes(PIECE))).toEqual([]);
});
