// Codex for the shared adapter tests: the tool server in .codex/config.toml, and no hook wired yet,
// so the host raises no event and the suite's hook tests skip it.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../src/adapters/codex/index.ts";
import type { HostHarness } from "./harness.ts";

export const codexHarness: HostHarness = {
  adapter,

  fakeHost(dir) {
    const folder = path.join(dir, "fake-codex");
    mkdirSync(folder, { recursive: true });
    const program = path.join(folder, "codex");
    writeFileSync(program, `#!/bin/sh\n[ "$1" = "--version" ] || exit 9\necho 'codex-cli 0.77.0'\n`);
    chmodSync(program, 0o755);
    return folder;
  },

  seedHumanFiles(project) {
    mkdirSync(path.join(project, ".codex"), { recursive: true });
    writeFileSync(path.join(project, ".codex", "config.toml"), `model = "o3"\n\n[mcp_servers.mine]\ncommand = "my-server"\nargs = ["--x"]\n`);
  },

  hookCall() {
    return null;
  },

  readAnswer() {
    return { deny: null, context: null };
  },

  toolServer(project) {
    const config = Bun.TOML.parse(readFileSync(path.join(project, ".codex", "config.toml"), "utf8")) as { mcp_servers: Record<string, { command: string; args: string[] }> };
    const entry = config.mcp_servers.tmb!;
    return { command: entry.command, args: entry.args };
  },
};
