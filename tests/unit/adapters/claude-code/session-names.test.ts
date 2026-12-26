// The names Claude Code's open sessions show, read from a stand-in `claude`: tests never run the real one.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sessionNames } from "../../../../src/adapters/claude-code/session-names.ts";
import { type HostAdapter, sessionNamesOf } from "../../../../src/adapters/index.ts";

setDefaultTimeout(30_000);

let bin: string;

beforeEach(() => {
  bin = mkdtempSync(path.join(tmpdir(), "tmb-names-"));
});

afterEach(() => {
  rmSync(bin, { recursive: true, force: true });
});

/** A stand-in `claude` on the search path that answers `agents --json` with `output`. */
function fakeClaude(output: string, status = 0): void {
  const file = path.join(bin, "claude");
  writeFileSync(file, `#!/bin/sh\n[ "$1 $2" = "agents --json" ] || exit 9\necho '${output}'\nexit ${status}\n`);
  chmodSync(file, 0o755);
}
const names = () => [...sessionNames({ PATH: bin })];

describe.skipIf(process.platform === "win32")("sessionNames", () => {
  test("gives each named session's name by its session id", () => {
    fakeClaude(JSON.stringify([{ sessionId: "one", name: " Billing ", status: "busy" }, { sessionId: "two", status: "idle" }, { id: "short", name: "No session id" }]));
    expect(names()).toEqual([["one", "Billing"]]);
  });

  test("gives none when claude is absent, fails or answers something else", () => {
    expect(names()).toEqual([]);
    fakeClaude("[]", 1);
    expect(names()).toEqual([]);
    for (const output of ["unknown command", '{"sessions": 1}', "[1, null]"]) {
      fakeClaude(output);
      expect(names()).toEqual([]);
    }
  });
});

test("only the named host's adapter is asked, and one that cannot list its sessions gives none", () => {
  const read = sessionNamesOf([{ id: "host-a", sessionNames: () => new Map([["one", "Billing"]]) }, { id: "host-b" }] as unknown as HostAdapter[]);
  expect([...read("host-a")]).toEqual([["one", "Billing"]]);
  expect([...read("host-b"), ...read("host-c")]).toEqual([]);
});
