// The one rule for what an issue or a pull request lacks of what its repo requires.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { lacking, type RequiredFacts } from "../../../../src/engine/session/index.ts";
import { REQUIRED_KEYS, type RequiredInForce } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const required = (set: Partial<RequiredInForce> = {}): RequiredInForce => ({ ...(Object.fromEntries(REQUIRED_KEYS.map((key) => [key, false])) as RequiredInForce), ...set });
const all = required(Object.fromEntries(REQUIRED_KEYS.map((key) => [key, true])));
const EMPTY: RequiredFacts = { assignees: [], labels: [], type: false, fields: {}, milestone: false, relationships: false, development: false };
const UNREAD: RequiredFacts = { assignees: null, labels: null, type: null, fields: null, milestone: null, relationships: null, development: null };

describe("lacking", () => {
  test("names each thing an empty item lacks, in the setting's key order, and never projects", () => {
    expect(lacking(all, EMPTY)).toEqual(["assignee", "label", "type", "field", "milestone", "relationship", "development"]);
  });

  test("names nothing when nothing is required, or when nothing is read", () => {
    expect(lacking(required(), EMPTY)).toEqual([]);
    expect(lacking(all, UNREAD)).toEqual([]);
  });

  test("a list of label groups wants one `<group>/…` label of each, and a list of fields each name, ignoring case", () => {
    const set = required({ labels: ["area", "theme"], fields: ["Priority", "Start date"] });
    expect(lacking(set, { ...EMPTY, labels: ["Theme/speed", "area"], fields: { priority: "High" } })).toEqual(["area label", "Start date"]);
    expect(lacking(set, { ...EMPTY, labels: ["area/cli", "theme/x"], fields: { PRIORITY: "Low", "start date": "2026-12-01" } })).toEqual([]);
  });
});
