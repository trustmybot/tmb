// The program a project is tied to by tmb init, and the program init's lines name.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type HostAdapter } from "../../../src/adapters/index.ts";
import { openProjectStore, tiedProgram } from "../../../src/engine/index.ts";
import { A, auditCount, collectOutputIn, init, project, setUpEachTest } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

// Some tests here start the output afresh mid-test, so this file keeps its own.
let output: string[];
collectOutputIn(() => output);
beforeEach(() => {
  output = [];
});

describe("the program the project is tied to (trustmybot/tmb#89)", () => {
  test("is the one whose init wired it, and moves only when another program's init runs; another version is recorded quietly", async () => {
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.3" }, tmbCommand: ["/bin/tmb-dev"] });
    expect(output).toContain("This project runs tmb-dev: its hooks and tool server call /bin/tmb-dev.");
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      expect(tiedProgram(opened.store)).toEqual({ program: "tmb-dev", version: "1.0.0-dev.3", command: ["/bin/tmb-dev"] });
    } finally {
      opened.store.close();
    }

    output = [];
    const before = auditCount();
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.4" }, tmbCommand: ["/bin/tmb-dev"] });
    expect(output.some((line) => line.startsWith("This project runs") || line.startsWith("Moved"))).toBe(false);
    // The record names the version that last wired the project, so a session start can tell when to refresh (trustmybot/tmb#128).
    expect(auditCount()).toBe(before + 1);
    const reopened = openProjectStore(project, { create: false });
    if (!reopened.ok) throw reopened.error;
    try {
      expect(tiedProgram(reopened.store)?.version).toBe("1.0.0-dev.4");
    } finally {
      reopened.store.close();
    }

    output = [];
    await init({ program: { name: "tmb", version: "1.0.0" }, tmbCommand: ["/bin/tmb"] });
    expect(output).toContain("Moved this project from tmb-dev 1.0.0-dev.4 to tmb 1.0.0.");
    expect(output).toContain("This project runs tmb: its hooks and tool server call /bin/tmb.");
  });

  test("init names the program the wiring calls, not the record's, in the line for another tool's push hook", async () => {
    const wired: HostAdapter = { ...A, wiredCommand: () => ["/opt/bin/tmb-rc"] };
    await init({ adapters: [wired], program: { name: "tmb-dev", version: "1.0.0-dev.3" }, tmbCommand: ["/bin/tmb-dev"] });
    writeFileSync(path.join(project, ".git", "hooks", "pre-push"), "#!/usr/bin/env python3\nprint('mine')\n", { mode: 0o755 });
    output = [];
    await init({ adapters: [wired], program: { name: "tmb-dev", version: "1.0.0-dev.3" }, tmbCommand: ["/bin/tmb-dev"], flags: { addPushGate: true } });
    const line = output.find((said) => said.startsWith("The push gate stays off in"));
    expect(line).toContain("`'tmb-rc' 'pre-push'");
  });
});
