setDefaultTimeout(30_000);
// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).

// `tmb skill vet` and `tmb skill install --from` (trustmybot/tmb#112): the vet reads only and asks
// nothing; an install from git is always pinned to a commit, so --from without --commit is refused.
// The source is a local git repository in a temporary folder, reached by a file:// url.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { SkillCommand } from "../../../src/cli/commands/skill.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { HUMAN, type Runtime, UsageError } from "../../../src/cli/program/index.ts";
import { openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";

let root: string;
let project: string;
let url: string;
let commit: string;

const fakeHost = (): HostAdapter =>
  ({
    id: "fake-host",
    name: "Fake Host",
    projectSkills: {
      skillFile: (projectDir: string, name: string) => path.join(projectDir, "host-skills", name, "SKILL.md"),
      isTmbSkill: (file: string) => readFileSync(file, "utf8").includes("# fake mark"),
    },
  }) as unknown as HostAdapter;

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-skill-published-")));
  const repo = path.join(root, "source");
  mkdirSync(path.join(repo, "pdf-forms"), { recursive: true });
  writeFileSync(path.join(repo, "pdf-forms", "SKILL.md"), "---\nname: pdf-forms\ndescription: Fills PDF forms.\nallowed-tools: Read Bash\n---\n\nFill.\n");
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "first");
  commit = git(repo, "rev-parse", "HEAD");
  url = `file://${repo}`;

  project = path.join(root, "project");
  mkdirSync(project);
  git(project, "init", "-q");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  writeSetting(opened.store, HUMAN, "host_roles", { ["fake-host"]: "planner" });
  opened.store.close();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function skill(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new SkillCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => project }, [fakeHost()]).run(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function withStore<T>(read: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return read(opened.store);
  } finally {
    opened.store.close();
  }
}

const skillRows = () => withStore((store) => store.listExtensions({ kind: "skill" }));

describe("tmb skill vet", () => {
  test("reports the tier, commit, files and allowed-tools, ends with the pinned install command, and records nothing", async () => {
    const vetted = await skill(["vet", "--from", url, "--path", "pdf-forms"]);
    expect(vetted.code).toBe(0);
    expect(vetted.out).toContain("pdf-forms: tier unlisted");
    expect(vetted.out).toContain(`commit: ${commit}`);
    expect(vetted.out).toContain("SKILL.md  ");
    expect(vetted.out).toContain("allowed-tools: Read Bash");
    expect(vetted.out).toContain(`skill install pdf-forms --role <role> --from ${url} --path pdf-forms --commit ${commit}`);
    const json = JSON.parse((await skill(["vet", "--from", url, "--path", "pdf-forms", "--json"])).out);
    expect(json).toMatchObject({ tier: "unlisted", name: "pdf-forms", commit, allowedTools: "Read Bash" });
    expect(skillRows()).toEqual([]);
  });

  test("a refused vet names why and exits 1", async () => {
    const refused = await skill(["vet", "--from", url]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("holds no SKILL.md");
  });

  test("needs --from, and takes no skill name", async () => {
    await expect(skill(["vet"])).rejects.toThrow(UsageError);
    await expect(skill(["vet", "pdf-forms", "--from", url])).rejects.toThrow(UsageError);
  });
});

describe("tmb skill install --from", () => {
  test("--from without --commit is refused, and --commit or --path without --from, recording nothing", async () => {
    await expect(skill(["install", "pdf-forms", "--role", "worker", "--from", url])).rejects.toThrow("--commit <sha>");
    await expect(skill(["install", "pdf-forms", "--role", "worker", "--from", url, "--path", "pdf-forms"])).rejects.toThrow(UsageError);
    await expect(skill(["install", "pdf-forms", "--role", "worker", "--commit", commit])).rejects.toThrow(UsageError);
    expect(skillRows()).toEqual([]);
  });

  test("installs at the commit, lists the skill with its source, and removes it with its exclude line", async () => {
    const installed = await skill(["install", "pdf-forms", "--role", "worker", "--from", url, "--path", "pdf-forms", "--commit", commit]);
    expect(installed.code).toBe(0);
    expect(installed.out).toContain("Installed pdf-forms.");
    expect(existsSync(path.join(project, "host-skills", "pdf-forms", "SKILL.md"))).toBe(true);
    const listed = await skill(["list"]);
    expect(listed.out).toContain(`source: ${url}#pdf-forms@${commit}`);
    expect(listed.out).toContain("roles: worker");

    const removed = await skill(["remove", "pdf-forms"]);
    expect(removed.code).toBe(0);
    expect(removed.out).toContain("nothing to commit");
    expect(existsSync(path.join(project, "host-skills", "pdf-forms"))).toBe(false);
    expect(readFileSync(path.join(project, ".git", "info", "exclude"), "utf8")).not.toContain("/host-skills/pdf-forms/");
    expect(skillRows()[0]!.state).toBe("removed");
  });
});

describe("vet needs no permission; install from git is the Human's step", () => {
  const runtime = (attended: boolean, answer: string, asked: string[]) =>
    ({
      attended,
      cwd: () => project,
      err: () => {},
      hookRun: () => ({ unattended: false }),
      openTerminal: () => ({ ask: async (question: string) => (asked.push(question), answer), close: () => {} }),
    }) as unknown as Runtime;

  test("vet runs with no terminal and asks nothing; install --from asks for a yes", async () => {
    const asked: string[] = [];
    expect(await new HumanGate(runtime(false, "", asked)).allows(["skill", "vet", "--from", url])).toBe(true);
    expect(asked).toEqual([]);
    const install = ["skill", "install", "pdf-forms", "--role", "worker", "--from", url, "--commit", commit];
    expect(await new HumanGate(runtime(false, "yes", [])).allows(install)).toBe(false);
    const yes: string[] = [];
    expect(await new HumanGate(runtime(true, "yes", yes)).allows(install)).toBe(true);
    expect(yes).toHaveLength(1);
  });
});
