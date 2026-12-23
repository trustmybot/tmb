// What the command line says where a language's tool is missing: graph commands, doctor, `tools`,
// `tools install` and init, each by the rule that a language with under 5% of the code warns nowhere.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { graphChecks } from "../../../src/cli/commands/doctor/state-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { GraphCommand } from "../../../src/cli/commands/index.ts";
import { warnedLanguages } from "../../../src/cli/commands/code-languages.ts";
import { runToolsCommand } from "../../../src/cli/commands/tools.ts";
import { indexProject, openProjectStore, readSettings, writeSetting } from "../../../src/engine/index.ts";
import { BASE_LAYER, EXTRACTOR_VERSION, openGraphDb } from "../../../src/engine/graph/index.ts";
import { restoreEnv } from "../../lib/env.ts";
import { git } from "../../lib/git.ts";
import { machineWithoutTools, MOSTLY_RUST } from "../../lib/no-tools.ts";
import { commitFiles, RECORD_IGNORE } from "../../lib/project.ts";

setDefaultTimeout(30_000);

let scratch: string;
let project: string;
let bin: string;
let state: string;

beforeEach(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-cli-gaps-")));
  ({ bin, state } = machineWithoutTools(scratch));
  project = path.join(scratch, "orchard");
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  commitFiles(project, { ".gitignore": RECORD_IGNORE, ...MOSTLY_RUST });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  try {
    writeSetting(opened.store, { kind: "human" }, "base_branch", "main");
    await indexProject(project, opened.store, { rebuild: false });
  } finally {
    opened.store.close();
  }
});

afterEach(() => {
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

function sink() {
  const lines = { out: [] as string[], err: [] as string[] };
  return { lines, output: { out: (line: string) => lines.out.push(line), err: (line: string) => lines.err.push(line) } };
}

/** Doctor's code graph check, which reads only the program's name, the PATH and the state folder of its environment. */
function doctor() {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return graphChecks({ program: { name: "tmb", channel: "stable" }, path: bin, stateDir: state } as DoctorEnv, project, readSettings(opened.store));
  } finally {
    opened.store.close();
  }
}
const install = () => ({ places: { searchPath: bin, stateDir: state, program: "tmb" } });
const tools = async (...args: string[]) => {
  const { lines, output } = sink();
  return { code: await runToolsCommand(args, project, output, install()), ...lines };
};

/** The base layer as a newer reader left it, behind its base branch. */
function writtenByNewerReader(): void {
  const db = openGraphDb(project);
  try {
    db.run("UPDATE layers SET extractor = ? WHERE layer = ?", [EXTRACTOR_VERSION + 1, BASE_LAYER]);
  } finally {
    db.close();
  }
  commitFiles(project, { "src/more.rs": "pub fn more() {}\n" });
}

describe("a graph command", () => {
  test("says the warning as its first line", async () => {
    for (const args of [["find", "part1"], ["concepts"], ["areas"]]) {
      const { lines, output } = sink();
      expect(await new GraphCommand({ output, cwd: () => project }).run(args)).toBe(0);
      expect(lines.out.join("\n").split("\n")[0]).toStartWith("WARNING, the code graph is incomplete. orchard: rust (30 files)");
    }
  });
});

describe("tmb doctor", () => {
  test("warns with the language, file count and fix, and lists a small language as information", () => {
    const [warning, information] = doctor();
    expect(warning!.status).toBe("warn");
    expect(warning!.summary).toContain("rust (30 files): its tool is missing");
    expect(warning!.summary).not.toContain("go (");
    expect(warning!.fix?.say).toBe("run `tmb tools install`, then `tmb index`");
    expect(information!.status).toBe("ok");
    expect(information!.summary).toContain("under 5% of the code each: go (1 file): its tool is missing");
  });

  test("for a tool installed since the graph was built, the fix is the rebuild", () => {
    writeFileSync(path.join(bin, "rust-analyzer"), "#!/bin/sh\necho 'rust-analyzer 1.93.0 (abcdef0123 2026-01-05)'\n", { mode: 0o755 });
    const [warning] = doctor();
    expect(warning!.summary).toContain("rust (30 files): its tool was missing when the graph was built");
    expect(warning!.fix?.say).toBe("run `tmb index`");
  });

  test("never offers index for a layer a newer reader wrote", () => {
    writtenByNewerReader();
    const [warning] = doctor();
    expect(warning!.summary).toContain("behind main");
    expect(warning!.fix?.say).toBe("this tmb is older than the graph's writer: `tmb update`, or restart the session");
    expect(warning!.fix?.say).not.toContain("index");
  });
});

describe("tmb tools", () => {
  test("lists every language, a small one too", async () => {
    const { code, out } = await tools();
    expect(code).toBe(0);
    expect(out.some((line) => line.startsWith("go"))).toBe(true);
    expect(out.some((line) => line.startsWith("rust"))).toBe(true);
  });

  test("install: an install that failed exits 1; a named toolchain exits 1", async () => {
    // Installs are off, so the tool it tries for Rust fails to install.
    expect((await tools("install")).code).toBe(1);
    expect((await tools("install", "go")).code).toBe(1);
  });

  test("install: only a language's own toolchain left out exits 0, and the note still prints", async () => {
    writeFileSync(path.join(bin, "rust-analyzer"), "#!/bin/sh\necho 'rust-analyzer 1.93.0 (abcdef0123 2026-01-05)'\n", { mode: 0o755 });
    const { code, out } = await tools("install");
    expect(code).toBe(0);
    expect(out.join("\n")).toContain("the `go` command is missing");
    expect(out.join("\n")).not.toContain("Nothing to install");
  });
});

describe("the languages init names a missing tool of", () => {
  test("are those with at least 5% of the code", () => {
    expect(warnedLanguages(project)).toEqual(["rust"]);
  });
});

describe("a TypeScript compiler nothing can run", () => {
  beforeEach(async () => {
    commitFiles(project, Object.fromEntries(Array.from({ length: 4 }, (_, n) => [`web/t${n}.ts`, `export const t${n} = ${n};\n`])));
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      await indexProject(project, opened.store, { rebuild: false });
    } finally {
      opened.store.close();
    }
  });

  test("tools says so with the fix, listing and installing, until a runtime is there", async () => {
    // A stand-in for tmb's copy of the compiler, so the find order finds one without a download.
    for (const file of ["lib/typescript.js", "lib/lib.es5.d.ts", "package.json"]) {
      const target = path.join(state, "tools", "typescript", file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, file === "package.json" ? '{"version":"5.9.3"}' : "");
    }
    const line = async () => (await tools()).out.find((out) => out.startsWith("typescript"))!;
    expect(await line()).toContain("cannot run: no `node` or `bun` on PATH; install Node.js or Bun");
    expect((await tools("install", "typescript")).out.join("\n")).toContain("typescript: the TypeScript compiler cannot run");
    writeFileSync(path.join(bin, "node"), "#!/bin/sh\n", { mode: 0o755 });
    expect(await line()).not.toContain("cannot run");
  });
});
