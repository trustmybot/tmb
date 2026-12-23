// `tmb paper scan|evaluate|compare`: each runs its paper review tool as the Human, who holds paper.review,
// writes the tool's out folder files and with --json prints its summary; it exits 0 on a clean run, 1 on
// findings, a claim not accepted or a flip for the worse, and 2 on a refusal or a call it does not take.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PAPER_CLEAN_EXIT, PAPER_FINDINGS_EXIT, PAPER_REFUSED_EXIT, PaperCommand } from "../../../src/cli/commands/index.ts";
import { CommandLine } from "../../../src/cli/dispatch/command-line.ts";
import { CommandTable } from "../../../src/cli/dispatch/registry.ts";
import { Paint } from "../../../src/cli/program/help.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { git } from "../../lib/git.ts";
import { openCopiedProjectStore, runTool } from "../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PAPER = "papers/study/paper.md";
const SENTENCE = "Opus has the lowest rate, .71 for Opus.";
const REGISTRY = {
  claims: [{ id: "c_low", kind: "finding", scope: "at high effort", parents: [], evidence: ["opus", "haiku"], predicate: { op: "lowest_of", operands: ["opus", "haiku"] }, confirmed: [{ sentence: SENTENCE, by: "the Human", on: "2026-12-13" }] }],
  evidence: ["opus", "haiku"].map((model) => ({ id: model, label: model, query: { file: "data/rates.csv", where: { model }, column: "rate", aggregate: "value" } })),
  defeaters: [],
};

let project: string;
let store: Store;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-paper-command-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  const files = {
    ".gitignore": ".tmb/\n",
    [PAPER]: `# A study of rates\n\n## Results\n\n${SENTENCE} <!-- claim: c_low -->\n`,
    "papers/study/claims.json": `${JSON.stringify(REGISTRY, null, 2)}\n`,
    "papers/study/data/rates.csv": "model,rate\nopus,0.71\nhaiku,0.74\n",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "paper");
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSettings(project, { base_branch: "main" });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const command = (out: string[], err: string[]) => new PaperCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => project });

async function paper(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await command(out, err).run(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

/** Runs `tmb paper <args>` through the command line, as a person types it. */
async function commandLine(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const stdout = { write: (text: string) => ((out += text), true), isTTY: false };
  const stderr = { write: (text: string) => ((err += text), true), isTTY: false };
  const ports = { env: { PATH: process.env.PATH, TMB_STATE_DIR: path.join(project, ".state") }, stdout, stderr, cwd: () => project, main: "/src/main.ts", pid: process.pid, ppid: process.ppid, platform: process.platform, execPath: process.execPath } as unknown as ProcessPorts;
  const runtime = new Runtime(ports);
  const real = new PaperCommand(runtime);
  const inBuild = { name: real.name, actions: real.actions, handsOver: false, asksHelp: (rest: readonly string[]) => real.asksHelp(rest), usage: () => real.usage(), run: (rest: readonly string[]) => real.run(rest) };
  const table = { get: (name: string) => (name === "paper" ? inBuild : undefined), help: {} } as unknown as CommandTable;
  const code = await new CommandLine(runtime, table).run(["paper", ...args]);
  return { code, out, err };
}

const reviewFolder = () => path.join(project, ".tmb", "paper-review");

describe("a call the command does not take", () => {
  for (const [args, said, usage] of [
    [["scan"], "paper scan needs the repo path of a paper", "tmb paper scan <paper>"],
    [["evaluate"], "paper evaluate needs the repo path of a paper", "tmb paper evaluate <paper>"],
    [["compare", PAPER], "paper compare needs --base <commit>", "tmb paper compare <paper> --base <commit>"],
    [["scan", PAPER, "--colour"], "Unknown option '--colour'", "tmb paper scan <paper>"],
    [["evaluate", PAPER, "--base", "HEAD"], "Unknown option '--base'", "tmb paper evaluate <paper>"],
    [["scan", PAPER, "other.md"], "paper scan takes one paper", "tmb paper scan <paper>"],
  ] as const) {
    test(`paper ${args.join(" ")} prints the usage and exits 2 without running a tool`, async () => {
      const result = await commandLine(...args);
      expect(result.code).toBe(2);
      expect(result.err).toContain(said);
      expect(result.err).toContain(usage);
      expect(result.out).toBe("");
      expect(existsSync(reviewFolder())).toBe(false);
    });
  }

  test("an unknown action is told the actions", async () => {
    const result = await commandLine("check", PAPER);
    expect(result.code).toBe(2);
    expect(result.err).toContain("check");
  });
});

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };

/** Commits a change to the fixture's files and returns the new commit. */
function commit(files: Record<string, string>, message: string): string {
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(project, file), text);
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", message);
  return git(project, "rev-parse", "HEAD").trim();
}

const REFUTING_DATA = { "papers/study/data/rates.csv": "model,rate\nopus,0.80\nhaiku,0.74\n" };
const filesIn = (folder: string) => Object.fromEntries(readdirSync(folder).sort().map((file) => [file, readFileSync(path.join(folder, file), "utf8")]));

describe("a real run as the Human", () => {
  for (const [action, tool, extra, files] of [
    ["scan", "paper_scan", [], ["argument-graph.json", "findings.jsonl", "summary.json"]],
    ["evaluate", "paper_evaluate", [], ["argument-graph.json", "findings.jsonl", "report.md", "snapshot.json", "summary.json", "verdicts.json"]],
    ["compare", "paper_compare", ["--base", "main"], ["comparison.json", "comparison.md"]],
  ] as const) {
    test(`paper ${action} --json prints the tool's summary and writes the same files as ${tool}`, async () => {
      const result = await paper(action, PAPER, ...extra, "--json");
      expect(result.err).toBe("");
      expect(result.code).toBe(PAPER_CLEAN_EXIT);
      const summary = JSON.parse(result.out) as { out: string };
      const folder = path.resolve(project, summary.out);
      expect(Object.keys(filesIn(folder))).toEqual([...files]);
      const fromCommand = filesIn(folder);
      const fromTool = await runTool(tool, store, PLANNER, { paper: PAPER, ...(action === "compare" ? { base: "main" } : {}) }, { projectDir: project });
      expect(fromTool).toEqual(summary);
      expect(filesIn(folder)).toEqual(fromCommand);
    });
  }

  test("paper scan prints its counts and the out folder without --json", async () => {
    const result = await paper("scan", PAPER);
    expect(result.code).toBe(PAPER_CLEAN_EXIT);
    expect(result.out).toContain(`Paper scan of ${PAPER}`);
    expect(result.out).toContain("Out folder: ");
    expect(result.out).toContain("Findings: 0");
  });
});

describe("the exit code", () => {
  test("a scan with findings exits 1", async () => {
    commit({ [PAPER]: `# A study of rates\n\n## Results\n\n${SENTENCE} <!-- claim: c_low -->\nSee [the notes](notes.md).\n` }, "a dead link");
    const result = await paper("scan", PAPER, "--json");
    expect(result.code).toBe(PAPER_FINDINGS_EXIT);
    const summary = JSON.parse(result.out) as { findings: Record<string, number> };
    expect(Object.values(summary.findings).reduce((total, count) => total + count, 0)).toBeGreaterThan(0);
  });

  test("an evaluation with a claim not accepted exits 1 and names the claim", async () => {
    commit(REFUTING_DATA, "opus rises");
    const result = await paper("evaluate", PAPER);
    expect(result.code).toBe(PAPER_FINDINGS_EXIT);
    expect(result.out).toContain("c_low");
  });

  test("a comparison exits 1 on a flip for the worse and 0 the other way", async () => {
    const before = git(project, "rev-parse", "HEAD").trim();
    const after = commit(REFUTING_DATA, "opus rises");
    const worse = await paper("compare", PAPER, "--base", before, "--commit", after);
    expect(worse.code).toBe(PAPER_FINDINGS_EXIT);
    expect(worse.out).toContain("c_low");
    const better = await paper("compare", PAPER, "--base", after, "--commit", before);
    expect(better.code).toBe(PAPER_CLEAN_EXIT);
  });

  test("a refused call exits 2 with the tool's refusal text and writes nothing", async () => {
    const result = await paper("scan", "papers/study/missing.md");
    expect(result.code).toBe(PAPER_REFUSED_EXIT);
    expect(result.err).toStartWith("tmb paper: ");
    expect(result.err).toContain("papers/study/missing.md");
    expect(result.out).toBe("");
    expect(existsSync(reviewFolder())).toBe(false);
  });

  test("a call in a folder with no record exits 2, the refusal code", async () => {
    store.close();
    rmSync(path.join(project, ".tmb"), { recursive: true, force: true });
    const result = await paper("scan", PAPER);
    expect(result.code).toBe(PAPER_REFUSED_EXIT);
    expect(result.err).toContain("no tmb record");
    expect(result.out).toBe("");
  });

  test("a comparison whose base cannot be read exits 2, naming the commit", async () => {
    const refused = await paper("compare", PAPER, "--base", "no-such-commit");
    expect(refused.code).toBe(PAPER_REFUSED_EXIT);
    expect(refused.err).toContain("no-such-commit");
  });
});

describe("paper snapshot", () => {
  const SNAPSHOT = "papers/study/paper.review.json";
  const DATA = "papers/study/data/rates.csv";

  test("writes the evaluation's snapshot beside the paper in the working tree, commits nothing, and exits 0", async () => {
    const head = git(project, "rev-parse", "HEAD").trim();
    const result = await paper("snapshot", PAPER, "--json");
    expect(result.err).toBe("");
    expect(result.code).toBe(PAPER_CLEAN_EXIT);
    const summary = JSON.parse(result.out) as { out: string; snapshot: string };
    expect(summary.snapshot).toBe(SNAPSHOT);
    expect(readFileSync(path.join(project, SNAPSHOT), "utf8")).toBe(readFileSync(path.join(project, summary.out, "snapshot.json"), "utf8"));
    expect(git(project, "rev-parse", "HEAD").trim()).toBe(head);
    expect(git(project, "status", "--porcelain")).toContain(`?? ${SNAPSHOT}`);
  });

  test("refuses with exit 2, naming the file, when the working tree's data differs from the commit's, and writes no snapshot", async () => {
    writeFileSync(path.join(project, DATA), "model,rate\nopus,0.70\nhaiku,0.74\n");
    const result = await paper("snapshot", PAPER);
    expect(result.code).toBe(PAPER_REFUSED_EXIT);
    expect(result.err).toContain(DATA);
    expect(result.err).not.toContain(PAPER + ",");
    expect(existsSync(path.join(project, SNAPSHOT))).toBe(false);
  });

  test("refuses when the working tree lacks an input", async () => {
    rmSync(path.join(project, "papers/study/claims.json"));
    const result = await paper("snapshot", PAPER);
    expect(result.code).toBe(PAPER_REFUSED_EXIT);
    expect(result.err).toContain("papers/study/claims.json");
  });

  test("a committed current snapshot passes; once the data moves on without it, scan and evaluate exit 1 on stale_snapshot", async () => {
    expect((await paper("snapshot", PAPER)).code).toBe(PAPER_CLEAN_EXIT);
    git(project, "add", SNAPSHOT);
    git(project, "commit", "-q", "-m", "snapshot");
    expect((await paper("evaluate", PAPER)).code).toBe(PAPER_CLEAN_EXIT);
    commit({ [DATA]: "model,rate\nopus,0.71\nhaiku,0.75\n" }, "haiku rises");
    for (const action of ["scan", "evaluate"]) {
      const result = await paper(action, PAPER, "--json");
      expect(result.code).toBe(PAPER_FINDINGS_EXIT);
      expect((JSON.parse(result.out) as { types: Record<string, number> }).types).toEqual({ "structural.stale_snapshot": 1 });
    }
  });

  describe("the snapshot path", () => {
    let outside: string;
    beforeEach(() => {
      outside = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-paper-outside-")));
    });
    afterEach(() => rmSync(outside, { recursive: true, force: true }));

    test("refuses with exit 2 a symlink to a file outside the repo, naming the path, and leaves that file unchanged", async () => {
      const target = path.join(outside, "outside.txt");
      writeFileSync(target, "keep me\n");
      symlinkSync(target, path.join(project, SNAPSHOT));
      const result = await paper("snapshot", PAPER);
      expect(result.code).toBe(PAPER_REFUSED_EXIT);
      expect(result.err).toContain(SNAPSHOT);
      expect(readFileSync(target, "utf8")).toBe("keep me\n");
    });

    test("refuses a symlink to a file inside the repo, and a dangling one, writing nothing through them", async () => {
      writeFileSync(path.join(project, "papers/study/other.txt"), "keep me\n");
      symlinkSync("other.txt", path.join(project, SNAPSHOT));
      expect((await paper("snapshot", PAPER)).code).toBe(PAPER_REFUSED_EXIT);
      expect(readFileSync(path.join(project, "papers/study/other.txt"), "utf8")).toBe("keep me\n");
      rmSync(path.join(project, SNAPSHOT));
      symlinkSync(path.join(outside, "missing.txt"), path.join(project, SNAPSHOT));
      expect((await paper("snapshot", PAPER)).code).toBe(PAPER_REFUSED_EXIT);
      expect(existsSync(path.join(outside, "missing.txt"))).toBe(false);
    });

    test("refuses when the paper's folder is a symlink leaving the repo", async () => {
      renameSync(path.join(project, "papers/study"), path.join(outside, "study"));
      symlinkSync(path.join(outside, "study"), path.join(project, "papers/study"));
      const result = await paper("snapshot", PAPER);
      expect(result.code).toBe(PAPER_REFUSED_EXIT);
      expect(result.err).toContain(`${SNAPSHOT} resolves outside the repo`);
      expect(existsSync(path.join(outside, "study/paper.review.json"))).toBe(false);
    });

    test("refuses with exit 2 a regular file there that is not a snapshot, naming it, and leaves it unchanged", async () => {
      writeFileSync(path.join(project, SNAPSHOT), "my notes\n");
      const result = await paper("snapshot", PAPER);
      expect(result.code).toBe(PAPER_REFUSED_EXIT);
      expect(result.err).toContain(SNAPSHOT);
      expect(readFileSync(path.join(project, SNAPSHOT), "utf8")).toBe("my notes\n");
    });

    test("replaces an existing snapshot of a known version", async () => {
      const first = await paper("snapshot", PAPER, "--json");
      expect(first.code).toBe(PAPER_CLEAN_EXIT);
      const written = readFileSync(path.join(project, SNAPSHOT), "utf8");
      const older = JSON.parse(written) as { inputs: Record<string, string> };
      older.inputs[DATA] = "0".repeat(40);
      writeFileSync(path.join(project, SNAPSHOT), `${JSON.stringify(older)}\n`);
      const second = await paper("snapshot", PAPER);
      expect(second.code).toBe(PAPER_CLEAN_EXIT);
      expect(readFileSync(path.join(project, SNAPSHOT), "utf8")).toBe(written);
    });
  });

  test("takes no --since and no second paper", async () => {
    expect((await commandLine("snapshot", PAPER, "--since", "x")).code).toBe(PAPER_REFUSED_EXIT);
    expect((await commandLine("snapshot")).err).toContain("paper snapshot needs the repo path of a paper");
  });
});

describe("the help", () => {
  test("tmb help lists the paper command under Code", () => {
    const runtime = new Runtime({ env: {}, stdout: { isTTY: false }, stderr: { isTTY: false }, cwd: () => project, main: "/src/main.ts" } as unknown as ProcessPorts);
    const help = new CommandTable(runtime).help.shortHelp(new Paint(false), false);
    const code = help.slice(help.indexOf("Code"), help.indexOf("Program"));
    expect(code).toContain("paper");
    expect(code).toContain("Scan, evaluate, compare or snapshot a research paper");
  });

  test("tmb help paper names each action with its options and the exit codes", () => {
    const usage = new PaperCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }).usage();
    for (const line of ["tmb paper scan <paper>", "tmb paper evaluate <paper>", "--since <folder>", "tmb paper compare <paper> --base <commit>", "--base-paper <path>", "tmb paper snapshot <paper>", "--json"]) expect(usage).toContain(line);
    expect(usage).toContain("Exit code: 0");
  });
});
