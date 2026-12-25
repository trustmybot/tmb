setDefaultTimeout(30_000);

// `tmb skill vet` and `tmb skill install --from` (trustmybot/tmb#112): the vet reads only and asks
// nothing; an install from git is always pinned to a commit, so --from without --commit is refused.
// The source is a local git repository in a temporary folder, reached by a file:// url.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { HUMAN, type Runtime, UsageError } from "../../../src/cli/program/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { runSkill } from "../../lib/skill-command.ts";
import { git } from "../../lib/git.ts";

let root: string;
let record: TestRecord;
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
  record = openRecord({ host_roles: { ["fake-host"]: "planner" } }, project);
});

afterEach(() => {
  record.close();
  rmSync(root, { recursive: true, force: true });
});

const skill = (args: string[], adapters: Parameters<typeof runSkill>[2] = [fakeHost()]) => runSkill(project, args, adapters);

const skillRows = () => record.store.listExtensions({ kind: "skill" });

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

describe("multi-host published skill install, restore and remove", () => {
  const excludeText = () => (existsSync(path.join(project, ".git", "info", "exclude")) ? readFileSync(path.join(project, ".git", "info", "exclude"), "utf8") : "");

  test("with Claude Code, Codex and Antigravity set up, installs one copy in .claude/skills and one in .agents/skills, each excluded, and removes both", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner", antigravity: "reviewer" });
    const installed = await skill(["install", "pdf-forms", "--role", "worker", "--from", url, "--path", "pdf-forms", "--commit", commit], "every host");
    expect(installed.code).toBe(0);
    expect(readFileSync(path.join(project, ".claude", "skills", "pdf-forms", "SKILL.md"), "utf8")).toBe(readFileSync(path.join(project, ".agents", "skills", "pdf-forms", "SKILL.md"), "utf8"));
    expect(excludeText()).toContain("/.claude/skills/pdf-forms/");
    expect(excludeText()).toContain("/.agents/skills/pdf-forms/");
    expect(skillRows()[0]!.attachments[0]).toMatchObject({ copies: [".agents/skills/pdf-forms", ".claude/skills/pdf-forms"] });

    // Edit one copy; remove deletes the unedited copy and its exclude line, keeps the edited copy.
    writeFileSync(path.join(project, ".claude", "skills", "pdf-forms", "SKILL.md"), "edited\n");
    const removed = await skill(["remove", "pdf-forms", "--json"], "every host");
    expect(removed.code).toBe(0);
    const json = JSON.parse(removed.out);
    expect(json.folders).toEqual([".agents/skills/pdf-forms"]);
    expect(json.kept).toEqual([{ folder: ".claude/skills/pdf-forms", reason: "edited", delete: "rm -rf .claude/skills/pdf-forms" }]);
    expect(existsSync(path.join(project, ".agents", "skills", "pdf-forms"))).toBe(false);
    expect(existsSync(path.join(project, ".claude", "skills", "pdf-forms"))).toBe(true);
    expect(excludeText()).not.toContain("/.agents/skills/pdf-forms/");
    expect(excludeText()).toContain("/.claude/skills/pdf-forms/");
  });

  test("a refused published install leaves neither a copy nor a row nor an exclude line", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    mkdirSync(path.join(project, ".agents", "skills", "pdf-forms"), { recursive: true });
    writeFileSync(path.join(project, ".agents", "skills", "pdf-forms", "notes.txt"), "mine\n");

    const refused = await skill(["install", "pdf-forms", "--role", "worker", "--from", url, "--path", "pdf-forms", "--commit", commit], "every host");
    expect(refused.code).toBe(1);
    expect(existsSync(path.join(project, ".claude", "skills", "pdf-forms"))).toBe(false);
    expect(readFileSync(path.join(project, ".agents", "skills", "pdf-forms", "notes.txt"), "utf8")).toBe("mine\n");
    expect(excludeText()).not.toContain("pdf-forms");
    expect(skillRows()).toEqual([]);
  });

  test("restore copies an installed published skill to a host added later and adds its exclude line", async () => {
    record.set("host_roles", { "claude-code": "planner" });
    expect((await skill(["install", "pdf-forms", "--role", "worker", "--from", url, "--path", "pdf-forms", "--commit", commit], "every host")).code).toBe(0);
    expect(excludeText()).not.toContain("/.agents/skills/pdf-forms/");

    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    const restored = await skill(["restore"], "every host");
    expect(restored.code).toBe(0);
    expect(readFileSync(path.join(project, ".agents", "skills", "pdf-forms", "SKILL.md"), "utf8")).toBe(readFileSync(path.join(project, ".claude", "skills", "pdf-forms", "SKILL.md"), "utf8"));
    expect(excludeText()).toContain("/.agents/skills/pdf-forms/");
    expect(skillRows()[0]!.attachments[0]).toMatchObject({ copies: [".claude/skills/pdf-forms", ".agents/skills/pdf-forms"] });
  });
});
