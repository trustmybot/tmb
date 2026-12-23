// Values the engine's folders share are defined once, low in the import order: HandlerError in
// platform, the feature states in record. The entry points above re-export the same objects.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { HandlerError as PlatformHandlerError } from "../../../../src/engine/platform/index.ts";
import { HandlerError as ToolsHandlerError } from "../../../../src/engine/tools/errors.ts";
import { CLOSED, MERGED, OPEN } from "../../../../src/engine/record/index.ts";
import { CLOSED_UNMERGED, FEATURE_OPEN, MERGED as HANDLER_MERGED } from "../../../../src/engine/tools/handlers/common.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("HandlerError", () => {
  test("keeps its code, message and name", () => {
    const error = new ToolsHandlerError("not_found", "no task x");
    expect(error).toBeInstanceOf(PlatformHandlerError);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("not_found");
    expect(error.message).toBe("no task x");
    expect(error.name).toBe("HandlerError");
  });
});

describe("feature states", () => {
  test("keep their strings, and the handlers use the record's", () => {
    expect([OPEN, CLOSED, MERGED]).toEqual(["open", "closed", "merged"]);
    expect([FEATURE_OPEN, HANDLER_MERGED, CLOSED_UNMERGED]).toEqual([OPEN, MERGED, CLOSED]);
  });
});
