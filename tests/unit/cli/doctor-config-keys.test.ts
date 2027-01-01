// `tmb doctor` and the config file's retired and unknown keys: one warning names every retired key, and
// --fix removes them with every other line kept; an unknown key is reported and kept.
import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { makeOlderRecord } from "../../lib/older-record.ts";
import { answering, env, HUMAN, io, of, project, record, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);
setUpEachTest();

const file = (): string => path.join(project, ".tmb", "config.toml");
const keysFindings = () => of(runChecks(env()), "config keys");

describe("retired and unknown config keys", () => {
  test("a clean file gives one ok finding", () => {
    expect(keysFindings().map((finding) => finding.status)).toEqual(["ok"]);
  });

  test("a retired key is warned about once, naming its replacement", () => {
    writeFileSync(file(), `host = "claude-code"\n${readFileSync(file(), "utf8")}`);
    const findings = keysFindings();
    expect(findings.map((finding) => finding.status)).toEqual(["warn"]);
    expect(findings[0]!.summary).toEndWith("still sets the retired key host");
    expect(findings[0]!.details).toEqual(["host: replaced by host_roles; host_roles names every host set up, where host named one"]);
    expect(findings[0]!.fix!.say).toContain("tmb doctor --fix");
    expect(findings[0]!.fix!.apply).toBeDefined();
    expect(findings[0]!.fix!.confirm).toBe(false);
  });

  test("--fix removes the retired key without asking, keeping every other line and comment", async () => {
    const before = readFileSync(file(), "utf8");
    writeFileSync(file(), `# my note\nhost = "claude-code" # old\n${before}`);
    const { ask, asked } = answering();
    await runDoctorCommand(["--fix"], env(), io(ask).io);
    expect(asked).toEqual([]);
    expect(readFileSync(file(), "utf8")).toBe(`# my note\n${before}`);
    expect(keysFindings().map((finding) => finding.status)).toEqual(["ok"]);
  });

  test("--fix folds the host into host_roles without asking, in a [host_roles] table or in dotted lines", async () => {
    writeFileSync(file(), 'host = "codex"\n[host_roles]\nclaude-code = "planner"\n');
    const first = answering();
    await runDoctorCommand(["--fix"], env(), io(first.ask).io);
    expect(first.asked).toEqual([]);
    expect(readFileSync(file(), "utf8")).toBe('[host_roles]\ncodex = "planner"\nclaude-code = "planner"\n');

    writeFileSync(file(), 'host = "codex"\nhost_roles.claude-code = "reviewer"\nbase_branch = "main"\n');
    const second = answering();
    await runDoctorCommand(["--fix"], env(), io(second.ask).io);
    expect(second.asked).toEqual([]);
    expect(readFileSync(file(), "utf8")).toBe('host_roles.claude-code = "reviewer"\nhost_roles.codex = "planner"\nbase_branch = "main"\n');

    writeFileSync(file(), 'host = "codex"\nbase_branch = "main"\n');
    const third = answering();
    await runDoctorCommand(["--fix"], env(), io(third.ask).io);
    expect(third.asked).toEqual([]);
    expect(readFileSync(file(), "utf8")).toBe('host_roles.codex = "planner"\nbase_branch = "main"\n');
  });

  test("--fix removes the retired key with no terminal when no other fix needs confirmation", async () => {
    const before = readFileSync(file(), "utf8");
    writeFileSync(file(), `host = "claude-code"\n${before}`);
    await runDoctorCommand(["--fix"], env(), io(null).io);
    expect(readFileSync(file(), "utf8")).toBe(before);
    expect(keysFindings().map((finding) => finding.status)).toEqual(["ok"]);
  });

  test("an unknown key is reported apart and --fix never removes it", async () => {
    const text = `${readFileSync(file(), "utf8")}`;
    // Before the tables, so it is a top-level key.
    writeFileSync(file(), `reveiw_mode_x = "agile"\n${text}`);
    const findings = keysFindings();
    expect(findings.map((finding) => finding.status)).toEqual(["warn"]);
    expect(findings[0]!.summary).toContain("tmb does not know: reveiw_mode_x");
    expect(findings[0]!.summary).not.toContain("retired");
    expect(findings[0]!.fix!.apply).toBeUndefined();
    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(readFileSync(file(), "utf8")).toContain("reveiw_mode_x");
  });

  test("an unknown key with an API key's shape is not repeated, in the text, the JSON or the fix", async () => {
    // Made up and put together here, so no secret scanner reads one in the file.
    const key = ["sk", "ant", "Ab1c".repeat(10)].join("-");
    writeFileSync(file(), `"${key}" = 1\n${readFileSync(file(), "utf8")}`);
    expect(keysFindings()[0]!.summary).toContain("tmb does not know: <removed>");
    for (const args of [[], ["--json"], ["--fix"]]) {
      const run = io(null);
      await runDoctorCommand(args, env(), run.io);
      expect(run.out.join("\n")).not.toContain("Ab1cAb1c");
    }
  });

  test("a comment with a key's shape is named by its line, and not repeated", async () => {
    const key = ["sk", "ant", "Ab1c".repeat(10)].join("-");
    const header = ["-----BEGIN RSA", "PRIVATE KEY-----"].join(" ");
    const before = readFileSync(file(), "utf8");
    const above = [
      `# old: ${key}`,
      `account = ["octo"] # ${key}`,
      `checks = [ # a list`,
      `  "echo '# not a comment'", # ${key}`,
      "]",
      `# ${header}`,
      `# ${"Ab1c".repeat(16)}`,
      `# a scan for ${header} holds no key`,
      "# plain",
    ];
    const rest = before.split("\n").filter((line) => !/^(account|checks)\b/.test(line)).join("\n").replace("[dashboard]", `[dashboard] # ${key}`);
    writeFileSync(file(), `${above.join("\n")}\n${rest}`);
    const last = above.length + rest.split("\n").findIndex((line) => line.startsWith("[dashboard]")) + 1;
    const findings = keysFindings();
    expect(findings.map((finding) => [finding.status, finding.summary])).toEqual([1, 2, 4, 6, last].map((line) => ["warn", `${file()}:${line}: a comment has the shape of an API key or a private key`]));
    for (const args of [[], ["--json"], ["--fix"]]) {
      const run = io(null);
      await runDoctorCommand(args, env(), run.io);
      expect(run.out.join("\n")).not.toContain("Ab1cAb1c");
    }
  });

  test("a retired and an unknown key are two findings", () => {
    writeFileSync(file(), `host = "claude-code"\nnope = 1\n${readFileSync(file(), "utf8")}`);
    expect(keysFindings().map((finding) => finding.summary.includes("retired"))).toEqual([true, false]);
  });

  const PAIR = '{ model = "opus", effort = "high" }';
  const KEPT = ['base_branch = "main" # mine', "# my note", "[role_models.claude-code]", `worker = ${PAIR}`, "[repo_defaults]", 'issue_remote = "up"', "[repos.app]", 'base_branch = "dev"', "[repos.web]", 'base_branch = "main"'];
  /** A file with an old setting at each place, and the lines of KEPT between them. */
  const OLD = [
    'host_billing.codex = "old-value"', 'review_mode = "old-value"', ...KEPT.slice(0, 3), `curator = ${PAIR.replace("opus", "old-value")}`, ...KEPT.slice(3, 5),
    'branching_strategy = "old-value"', ...KEPT.slice(5, 8), 'branching_strategy = "old-value" # old', ...KEPT.slice(8), 'branching_strategy = "old-value"', 'review_mode = "old-value"',
  ];
  const NAMES = ["repo_defaults.branching_strategy", "repos.app.branching_strategy", "repos.web.branching_strategy", "review_mode", "repos.web.review_mode", "host_billing", "role_models.claude-code.curator"];

  test("one warning names every retired key by its path and no value, and --fix removes them all without asking", async () => {
    writeFileSync(file(), `${OLD.join("\n")}\n`);
    const findings = keysFindings();
    expect(findings.map(({ status, summary }) => [status, summary])).toEqual([["warn", `${file()} still sets the retired keys ${NAMES.join(", ")}`]]);
    expect(JSON.stringify(findings)).not.toContain("old-value");
    const { ask, asked } = answering();
    const run = io(ask);
    await runDoctorCommand(["--fix"], env(), run.io);
    expect(asked).toEqual([]);
    expect([...run.out, ...run.err].join("\n")).not.toContain("old-value");
    expect(readFileSync(file(), "utf8")).toBe(`${KEPT.join("\n")}\n`);
    expect(keysFindings().map((finding) => finding.status)).toEqual(["ok"]);
  });

  test("--fix removes the retired keys beside an unknown one, which stays and is still reported", async () => {
    writeFileSync(file(), 'nope = 1 # mine\nreview_mode = "agile"\ngraph_links = "built-in"\n');
    expect(keysFindings().map(({ summary }) => summary.replace(file(), ""))).toEqual([" still sets the retired keys graph_links, review_mode", " sets a key tmb does not know: nope"]);
    await runDoctorCommand(["--fix"], env(), io(answering().ask).io);
    expect(readFileSync(file(), "utf8")).toBe('nope = 1 # mine\ngraph_resolution = "name-based"\n');
    expect(keysFindings().map(({ summary }) => summary.replace(file(), ""))).toEqual([" sets a key tmb does not know: nope"]);
  });

  test("a curator pair is left alone when the project created that role, or when the record cannot tell", async () => {
    const text = `base_branch = "main"\n[role_models.claude-code]\ncurator = ${PAIR}\n`;
    writeFileSync(file(), text);
    expect(keysFindings().map((finding) => finding.status)).toEqual(["warn"]);
    withStore(project, (store) => store.createRole(HUMAN, { name: "curator", purpose: "Keeps the graph.", prompt: "Keep it." }));
    expect(keysFindings().map((finding) => finding.status)).toEqual(["ok"]);
    await runDoctorCommand(["--fix"], env(), io(answering().ask).io);
    expect(readFileSync(file(), "utf8")).toBe(text);
    record.store.close();
    writeFileSync(path.join(project, ".tmb", "trajectory.db"), "not a database");
    expect(keysFindings().map((finding) => finding.status)).toEqual(["ok"]);
  });

  describe("on a record of an older shape", () => {
    /** The config file's retired keys, and the curator's pair, which only a readable record tells from a created role's. */
    const TEXT = `review_mode = "agile"\nhost_billing.codex = "api"\n[role_models.claude-code]\ncurator = ${PAIR}\n`;
    let older: { path: string; version: number };

    beforeEach(() => {
      record.store.close();
      for (const suffix of ["", "-wal", "-shm"]) rmSync(path.join(project, ".tmb", `trajectory.db${suffix}`), { force: true });
      older = makeOlderRecord(project);
      writeFileSync(file(), TEXT);
    });

    const shape = (): number => {
      const db = new Database(older.path, { readonly: true });
      try {
        return (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
      } finally {
        db.close();
      }
    };

    test.each([[[]], [["--json"]], [["--quick"]], [["--fix", "--plan"]]])("doctor %j leaves the record as it was and names the retired keys but the curator's", async (args) => {
      const before = readFileSync(older.path);
      const run = io(null);
      await runDoctorCommand(args, env(), run.io);
      expect(shape()).toBe(older.version);
      expect(readFileSync(older.path).equals(before)).toBe(true);
      const said = run.out.join("\n");
      expect(said).toContain("review_mode, host_billing");
      expect(said).not.toContain("curator");
    });

    test("doctor --fix removes the retired keys but the curator's, and does not upgrade the record", async () => {
      await runDoctorCommand(["--fix", "--apply", "none"], env(), io(null).io);
      expect(readFileSync(file(), "utf8")).toBe(TEXT.split("\n").slice(2).join("\n"));
      expect(shape()).toBe(older.version);
    });
  });

  test("a file that does not parse gives no finding here", () => {
    writeFileSync(file(), "base_branch = = 1\n");
    expect(keysFindings()).toEqual([]);
  });
});
