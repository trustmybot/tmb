// install.sh has the program it installed bring its code-graph (trustmybot/tmb#922, #959),
// and installs tmb whatever that answers. A shell script stands for the program, served by a local release server.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

setDefaultTimeout(30_000);

const INSTALLER = path.resolve(import.meta.dir, "../../../scripts/install.sh");

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-install-sh-")));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Installs a tmb whose `place-code-graph` runs `answer`; resolves to the installer's exit code and output. */
async function install(answer: string): Promise<{ status: number; stdout: string }> {
  const build = `#!/bin/sh\ncase "$1" in\n  --version) echo "tmb-dev 1.0.0-dev.1" ;;\n  place-code-graph) ${answer} ;;\nesac\n`;
  const sum = createHash("sha256").update(build).digest("hex");
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const name = new URL(request.url).pathname.split("/").at(-1)!;
      if (name !== "SHA256SUMS") return new Response(build);
      return new Response(["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"].map((target) => `${sum}  tmb-${target}\n`).join(""));
    },
  });
  const child = Bun.spawn(["sh", INSTALLER], {
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, TMB_CHANNEL: "dev", TMB_NO_MODIFY_PATH: "1", TMB_RELEASES_URL: `http://127.0.0.1:${server.port}`, NO_PROXY: "127.0.0.1", no_proxy: "127.0.0.1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const stdout = await new Response(child.stdout).text();
  const status = await child.exited;
  server.stop(true);
  return { status, stdout };
}

describe.skipIf(process.platform === "win32")("install.sh and the code-graph command", () => {
  test.each([
    ["what it did is said", 'echo "code-graph 0.2.0 is installed"', "\ncode-graph 0.2.0 is installed\n"],
    ["a release that has no such command is said in one plain line", "echo 'unrecognized command' >&2; exit 2", "\nThis release of tmb-dev does not come with the code-graph command, so none was installed.\n"],
    ["a failure is said with its reason and its fix", "echo 'the disk is full' >&2; exit 1", "\nThe install is not complete: code-graph, which tmb-dev needs, was not installed: the disk is full. Run tmb-dev update to complete it.\n"],
  ])("%s, and tmb is installed", async (_, answer, line) => {
    const { status, stdout } = await install(answer);
    expect(stdout).toContain(line);
    expect(stdout).toContain("Run tmb-dev init in a project");
    expect(stdout).not.toContain("unrecognized command");
    expect(status).toBe(0);
    expect(existsSync(path.join(home, ".local", "bin", "tmb-dev"))).toBe(true);
  });
});
