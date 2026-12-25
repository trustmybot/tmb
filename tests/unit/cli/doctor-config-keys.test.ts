// `tmb doctor` and the config file's retired and unknown keys: a retired key is warned about with its
// replacement and removed by --fix with every other line kept; an unknown key is reported and kept.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
import { readProjectSettings } from "../../../src/engine/index.ts";
import { answering, env, io, of, project, setUpEachTest } from "./doctor-fixtures.ts";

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
    expect(findings[0]!.summary).toContain("retired key host: replaced by host_roles");
    expect(findings[0]!.summary).toContain("host_roles names every host set up");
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

  test("a comment with a key's shape is named by its line, not repeated, and the settings are still read", async () => {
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
    const rest = before.split("\n").filter((line) => !/^(account|checks)\b/.test(line)).join("\n");
    writeFileSync(file(), `${above.join("\n")}\n${rest}\n[dashboard] # ${key}\n`);
    const last = above.length + rest.split("\n").length + 1;
    const findings = keysFindings();
    expect(findings.map((finding) => [finding.status, finding.summary])).toEqual([1, 2, 4, 6, last].map((line) => ["warn", `${file()}:${line}: a comment has the shape of an API key or a private key`]));
    expect(readProjectSettings(project).account).toEqual(["octo"]);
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

  test("the old names a file may still hold, and [repo_defaults], are not unknown", () => {
    writeFileSync(file(), `graph_links = "built-in"\nreview_mode = "agile"\n${readFileSync(file(), "utf8")}`);
    expect(keysFindings().map((finding) => finding.status)).toEqual(["ok"]);
  });

  test("a file that does not parse gives no finding here", () => {
    writeFileSync(file(), "base_branch = = 1\n");
    expect(keysFindings()).toEqual([]);
  });
});
