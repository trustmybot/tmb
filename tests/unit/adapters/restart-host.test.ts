// What the user of each host is told when a session cannot move to a new build (docs/flows/1_INSTALL.md, "Hot update").
import { expect, setDefaultTimeout, test } from "bun:test";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";

setDefaultTimeout(30_000);

test("each host names its own restart, and none a reconnect of the tool server", () => {
  expect(Object.fromEntries(HOST_ADAPTERS.map(({ id, restartHost }) => [id, restartHost]))).toEqual({
    "claude-code": "restart Claude",
    codex: "quit Codex and start it again in this folder",
    antigravity: "quit agy and start it again in this folder",
  });
});
