// What the command line says where a language's tool is missing: doctor, `tools`,
// `tools install` and init, each by the rule that a language with under 5% of the code warns nowhere.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { graphChecks } from "../../../src/cli/commands/doctor/state-checks.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import { warnedLanguages } from "../../../src/cli/commands/code-languages.ts";
import { buildGraphs } from "../../../src/cli/commands/graph-build.ts";
import { ToolsCommand } from "../../../src/cli/commands/tools.ts";
import { chooseCodeGraph, replaceNewerCodeGraph } from "../../lib/code-graph-release.ts";
import { restoreEnv } from "../../lib/env.ts";
import { git } from "../../lib/git.ts";
import { machineWithoutTools, MOSTLY_RUST } from "../../lib/no-tools.ts";
import { commitFiles, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

let scratch: string;
let project: string;
let bin: string;
let state: string;
let record: TestRecord;

beforeEach(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-cli-gaps-")));
  ({ bin, state } = machineWithoutTools(scratch));
  project = path.join(scratch, "orchard");
  mkdirSync(project);
  git(project, "init", "-q", "-b", "main");
  commitFiles(project, { ".gitignore": RECORD_IGNORE, ...MOSTLY_RUST });
  record = openRecord({ base_branch: "main" }, project);
  await build();
});

afterEach(() => {
  record.close();
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

/** Builds the code graph of the project's main, as the dashboard's button does. */
async function build(): Promise<void> {
  expect(await buildGraphs({ output: sink().output, cwd: () => project }, { rebuild: false, repo: undefined })).toBe(0);
}

function sink() {
  const lines = { out: [] as string[], err: [] as string[] };
  return { lines, output: { out: (line: string) => lines.out.push(line), err: (line: string) => lines.err.push(line) } };
}

/** Doctor's code graph check, which reads only the program's name, the PATH and the state folder of its environment. */
function doctor() {
  return graphChecks({ program: { name: "tmb", channel: "stable" }, path: bin, stateDir: state } as DoctorEnv, project, record.settings());
}
const install = () => ({ places: { searchPath: bin, stateDir: state, program: "tmb" } });
const tools = async (...args: string[]) => {
  const { lines, output } = sink();
  return { code: await new ToolsCommand({ output, cwd: () => project }, install()).run(args), ...lines };
};

/** The base layer as a newer reader left it, behind its base branch. */
function writtenByNewerReader(): void {
  const db = record.openGraph();
  try {
    db.run("UPDATE layers SET extractor = extractor + 1 WHERE layer = 'base'");
  } finally {
    db.close();
  }
  commitFiles(project, { "src/more.rs": "pub fn more() {}\n" });
}

describe("tmb doctor", () => {
  test("warns with the language, file count and fix, and lists a small language as information", () => {
    const [warning, information] = doctor();
    expect(warning!.status).toBe("warn");
    expect(warning!.summary).toContain("rust (30 files): its tool is missing");
    expect(warning!.summary).not.toContain("go (");
    expect(warning!.fix?.say).toBe("run `tmb tools install`; the next lookup of the code graph rebuilds it");
    expect(information!.status).toBe("ok");
    expect(information!.summary).toContain("under 5% of the code each: go (1 file): its tool is missing");
  });

  test("for a tool installed since the graph was built, the fix is the rebuild", () => {
    writeFileSync(path.join(bin, "rust-analyzer"), "#!/bin/sh\necho 'rust-analyzer 1.93.0 (abcdef0123 2026-01-05)'\n", { mode: 0o755 });
    const [warning] = doctor();
    expect(warning!.summary).toContain("rust (30 files): its tool was missing when the graph was built");
    expect(warning!.fix?.say).toBe("nothing to run: the next lookup of the code graph rebuilds it");
  });

  test("never offers a lookup or a build for a layer a newer reader wrote", () => {
    writtenByNewerReader();
    const [warning] = doctor();
    expect(warning!.summary).toContain("behind main");
    expect(warning!.fix?.say).toBe("this tmb is older than the graph's writer: `tmb update`, or restart the session");
    expect(warning!.fix?.say).not.toContain("index");
  });

  test("says that the next lookup rebuilds such a layer once the code-graph in use was chosen by name", () => {
    const undo = chooseCodeGraph("0.1.0-dev.30.gh101");
    try {
      writtenByNewerReader();
      const [warning] = doctor();
      expect(warning!.summary).toContain("built by a newer code-graph than the one chosen by name");
      expect(warning!.fix?.say).toBe("the next lookup of the code graph brings it up to date; run `tmb tools install`; the next lookup of the code graph rebuilds it");
    } finally {
      undo();
    }
  });

  test("says the same, and not that it was chosen, once the code-graph in use took the place of a newer one", () => {
    const undo = replaceNewerCodeGraph("0.1.0-dev.30.gh101");
    try {
      writtenByNewerReader();
      const [warning] = doctor();
      expect(warning!.summary).toContain("built by a newer code-graph than the one in use");
      expect(warning!.fix?.say).toStartWith("the next lookup of the code graph brings it up to date");
    } finally {
      undo();
    }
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
    await build();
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
