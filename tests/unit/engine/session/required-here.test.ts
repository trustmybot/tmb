// `required` never asks an item for what its repo does not have, as the kept lists say.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { DEFAULT_LABEL_LIST, requiredOf, type RemoteLists } from "../../../../src/engine/workspace/index.ts";
import { requiredHere } from "../../../../src/engine/session/lacks.ts";
import { defaultSettings } from "../../../../src/engine/workspace/config-file.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const required = { ...requiredOf(defaultSettings(), null), type: true, milestone: true, assignees: true, fields: ["Size", "Due"], labels: ["status", "kind", "area"] };
const none: RemoteLists = { labels: [], types: [], fields: [], openMilestone: false };

describe("requiredHere", () => {
  test("asks for nothing the repo does not have, and keeps the rest", () => {
    expect(requiredHere(required, none, DEFAULT_LABEL_LIST)).toMatchObject({ type: false, milestone: false, fields: false, labels: ["status", "area"], assignees: true });
    expect(requiredHere({ ...required, fields: true, labels: ["kind"] }, none, DEFAULT_LABEL_LIST)).toMatchObject({ fields: false, labels: false });
    expect(requiredHere(required, { ...none, fields: [{ name: "size", options: [] }] }, DEFAULT_LABEL_LIST).fields).toEqual(["Size"]);
  });

  test("holds the setting as it is where nothing was read", () => {
    expect(requiredHere(required, null, DEFAULT_LABEL_LIST)).toEqual(required);
    expect(requiredHere(required, { labels: [], types: null, fields: null, openMilestone: null }, DEFAULT_LABEL_LIST)).toMatchObject({ type: true, milestone: true, fields: ["Size", "Due"] });
  });
});
