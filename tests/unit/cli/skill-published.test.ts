setDefaultTimeout(30_000);

// A published skill's one way in (trustmybot/tmb#112): `tmb skill vet` reads only, `tmb skill draft`
// fetches it at a commit into a folder no host reads, and `tmb skill install` installs that draft;
// an install from the address itself is refused.
// The source is a local git repository in a temporary folder, reached by a file:// url.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { type Runtime, UsageError } from "../../../src/cli/program/index.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";
import { runSkill } from "../../lib/skill-command.ts";
import { addTestCase, filesHashOf } from "../../lib/skill-folder.ts";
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
  addTestCase(path.join(repo, "pdf-forms"));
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

/** Makes a draft of the published skill and installs it for the worker. */
async function draftAndInstall(adapters?: Parameters<typeof runSkill>[2]) {
  const drafted = await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", commit], adapters);
  expect(drafted.code).toBe(0);
  return skill(["install", "pdf-forms", "--role", "worker"], adapters);
}

const draftDir = () => path.join(project, ".tmb", "skills", "pdf-forms");

const skillRows = () => record.store.listExtensions({ kind: "skill" });

describe("tmb skill vet", () => {
  test("reports the tier, commit, files and allowed-tools, ends with the pinned draft command, and records nothing", async () => {
    const vetted = await skill(["vet", "--from", url, "--path", "pdf-forms"]);
    expect(vetted.code).toBe(0);
    expect(vetted.out).toContain("pdf-forms: tier unlisted");
    expect(vetted.out).toContain(`commit: ${commit}`);
    expect(vetted.out).toContain("SKILL.md  ");
    expect(vetted.out).toContain("allowed-tools: Read Bash");
    expect(vetted.out).toContain(`skill draft --from ${url} --path pdf-forms --commit ${commit}`);
    expect(vetted.out).toContain("read it there");
    expect(vetted.out).not.toContain("Read the files first");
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

describe("tmb skill draft", () => {
  test("copies the commit's files into tmb's own folder with their origin beside them; it records nothing and asks no yes", async () => {
    const drafted = await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", commit]);
    expect(drafted.code).toBe(0);
    expect(drafted.out).toContain("Made a draft of pdf-forms in .tmb/skills/pdf-forms");
    expect(drafted.out).toContain("skill install pdf-forms --role <role>");
    expect(readFileSync(path.join(draftDir(), "SKILL.md"), "utf8")).toContain("Fills PDF forms.");
    expect(JSON.parse(readFileSync(`${draftDir()}.origin.json`, "utf8"))).toMatchObject({ url, path: "pdf-forms", commit });
    expect(readdirSync(draftDir()).sort()).toEqual(["SKILL.md", "evals"]);
    expect(skillRows()).toEqual([]);
    expect(existsSync(path.join(project, "host-skills"))).toBe(false);
  });

  test("refuses a draft that is there already, which keeps its edits, and a commit the source lacks", async () => {
    await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", commit]);
    writeFileSync(path.join(draftDir(), "SKILL.md"), "fitted\n");
    const again = await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", commit]);
    expect(again.code).toBe(1);
    expect(again.err).toContain("there is a draft of pdf-forms already in .tmb/skills/pdf-forms");
    expect(readFileSync(path.join(draftDir(), "SKILL.md"), "utf8")).toBe("fitted\n");
    expect((await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", "0".repeat(40)])).code).toBe(1);
  });

  test("needs --commit with --from, and takes a skill name only without it", async () => {
    await expect(skill(["draft", "--commit", commit])).rejects.toThrow("--from <git url>");
    await expect(skill(["draft", "--from", url])).rejects.toThrow("--commit <sha>");
    await expect(skill(["draft", "pdf-forms", "--from", url, "--commit", commit])).rejects.toThrow(UsageError);
  });
});

describe("tmb skill install --from", () => {
  test("is refused with the draft command for the same address, folder and commit, and writes nothing", async () => {
    const refused = skill(["install", "pdf-forms", "--role", "worker", "--from", url, "--path", "pdf-forms", "--commit", commit]);
    await expect(refused).rejects.toThrow(`skill draft --from ${url} --path pdf-forms --commit ${commit}`);
    await expect(skill(["install", "--from", url])).rejects.toThrow(`skill draft --from ${url} --commit <sha>`);
    await expect(skill(["install", "pdf-forms", "--role", "worker", "--from", url])).rejects.toThrow("the planner fits the draft first");
    await expect(skill(["install", "pdf-forms", "--role", "worker", "--commit", commit])).rejects.toThrow(UsageError);
    expect(skillRows()).toEqual([]);
    expect([existsSync(draftDir()), existsSync(path.join(project, "host-skills"))]).toEqual([false, false]);
  });
});

describe("tmb skill install of a published skill's draft", () => {
  test("installs the files as fitted, lists the skill with its source, and removes it with its exclude line", async () => {
    await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", commit]);
    writeFileSync(path.join(draftDir(), "notes.md"), "fitted\n");
    const installed = await skill(["install", "pdf-forms", "--role", "worker"]);
    expect(installed.code).toBe(0);
    expect(readFileSync(path.join(project, "host-skills", "pdf-forms", "notes.md"), "utf8")).toBe("fitted\n");
    expect(readdirSync(path.join(project, ".tmb", "skills"))).toEqual([]);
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

describe("the user's yes", () => {
  /** The gate's answer to `args` on a terminal that says yes, or on none, with the lines it printed and the questions it asked. */
  async function gated(args: string[], attended = true) {
    const out: string[] = [];
    const asked: string[] = [];
    const runtime = {
      attended,
      cwd: () => project,
      out: (line: string) => out.push(line),
      err: () => {},
      openTerminal: () => ({ ask: async (question: string) => (asked.push(question), "yes"), close: () => {} }),
    } as unknown as Runtime;
    return { allowed: (await new HumanGate(runtime).ask(["skill", ...args])).allowed, out, asked };
  }

  test("is not asked for a vet, a draft or a refused install --from, and is asked for an install", async () => {
    for (const args of [["vet", "--from", url], ["draft", "--from", url, "--commit", commit], ["install", "pdf-forms", "--role", "worker", "--from", url]]) {
      expect(await gated(args, false)).toEqual({ allowed: true, out: [], asked: [] });
    }
    // Words the command would not read as an address never get past the gate.
    for (const args of [["install", "pdf-forms", "--role", "worker"], ["install", "pdf-forms", "--role", "worker", "--", "--from"]]) {
      expect((await gated(args, false)).allowed).toBe(false);
    }
    // With nothing to install, the command refuses in its own words, so there is no yes to ask for.
    expect((await gated(["install", "pdf-forms", "--role", "worker"])).asked).toEqual([]);
    await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", commit]);
    record.set("host_roles", { "claude-code": "planner" });
    expect((await gated(["install", "pdf-forms", "--role", "worker"])).asked).toHaveLength(1);
  });

  test("is asked after the folders, hosts, files, origin, roles and last scores", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    await skill(["draft", "--from", url, "--path", "pdf-forms", "--commit", commit], "every host");
    const install = ["install", "pdf-forms", "--role", "worker", "--role", "reviewer"];
    const { out } = await gated(install);
    expect(out).toContain("  .claude/skills/pdf-forms  (read by Claude Code)");
    expect(out).toContain("  .agents/skills/pdf-forms  (read by Codex)");
    expect(out.slice(-5)).toEqual(["Files: the draft in .tmb/skills/pdf-forms", `Origin: ${url}#pdf-forms@${commit}`, expect.stringContaining("delete .tmb/skills/pdf-forms.origin.json first"), "Roles: worker, reviewer", "Last evaluation: none, so it has no scores"]);

    // A run as Claude Code's skill_eval leaves it.
    const run = path.join(project, ".tmb", "skill-evals", "20260102T030405000Z-abcdef");
    mkdirSync(run, { recursive: true });
    const scored = (sha256?: string) => writeFileSync(path.join(run, "run.json"), JSON.stringify({ startedAt: "2026-01-02T03:04:05.000Z", skill: draftDir(), sha256, arms: [] }));
    for (const [arm, score] of [["with-skill", 0.9], ["without-skill", 0.5]] as const) {
      writeFileSync(path.join(run, `${arm}.exit`), "0\n");
      writeFileSync(path.join(run, `${arm}.json`), JSON.stringify({ cases: [], aggregates: { overallScore: score } }));
    }
    const line = "Last evaluation: 0.90 with the skill, 0.50 without it, in the run of 2026-01-02T03:04:05.000Z";
    for (const [sha256, expected] of [[filesHashOf(draftDir()), line], [undefined, line], ["0", `${line}; the files have changed since that run`]] as const) {
      scored(sha256);
      expect((await gated(install)).out.at(-1)).toBe(expected);
    }

    // With no draft, the files are the installed copy's.
    expect((await skill(install, "every host")).code).toBe(0);
    expect((await gated(install)).out).toContain("Files: .claude/skills/pdf-forms");
  });
});

describe("multi-host published skill install, restore and remove", () => {
  const excludeText = () => (existsSync(path.join(project, ".git", "info", "exclude")) ? readFileSync(path.join(project, ".git", "info", "exclude"), "utf8") : "");

  test("with Claude Code, Codex and Antigravity set up, installs one copy in .claude/skills and one in .agents/skills, each excluded, and removes both", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner", antigravity: "reviewer" });
    const installed = await draftAndInstall("every host");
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

    const refused = await draftAndInstall("every host");
    expect(refused.code).toBe(1);
    expect(existsSync(path.join(project, ".claude", "skills", "pdf-forms"))).toBe(false);
    expect(readFileSync(path.join(project, ".agents", "skills", "pdf-forms", "notes.txt"), "utf8")).toBe("mine\n");
    expect(excludeText()).not.toContain("pdf-forms");
    expect(skillRows()).toEqual([]);
  });

  test("restore copies an installed published skill to a host added later and adds its exclude line", async () => {
    record.set("host_roles", { "claude-code": "planner" });
    expect((await draftAndInstall("every host")).code).toBe(0);
    expect(excludeText()).not.toContain("/.agents/skills/pdf-forms/");

    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    const restored = await skill(["restore"], "every host");
    expect(restored.code).toBe(0);
    expect(readFileSync(path.join(project, ".agents", "skills", "pdf-forms", "SKILL.md"), "utf8")).toBe(readFileSync(path.join(project, ".claude", "skills", "pdf-forms", "SKILL.md"), "utf8"));
    expect(excludeText()).toContain("/.agents/skills/pdf-forms/");
    expect(skillRows()[0]!.attachments[0]).toMatchObject({ copies: [".claude/skills/pdf-forms", ".agents/skills/pdf-forms"] });
  });

  test("one whose approved files are gone is not restored: the draft is made again", async () => {
    record.set("host_roles", { "claude-code": "planner", codex: "planner" });
    expect((await draftAndInstall("every host")).code).toBe(0);
    rmSync(path.join(project, ".agents"), { recursive: true });
    writeFileSync(path.join(project, ".claude", "skills", "pdf-forms", "notes.md"), "edited\n");
    const restored = await skill(["restore"], "every host");
    expect(restored.code).toBe(1);
    expect(restored.out).toContain(`make the draft again with \``);
    expect(restored.out).toContain(`skill draft --from ${url} --path pdf-forms --commit ${commit}`);
    expect(restored.out).not.toContain("skill install pdf-forms --role <role> --from");
  });
});
