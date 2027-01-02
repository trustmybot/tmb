// An installed project skill reaches the roles it is attached to, in their SubagentRole.skills, and a
// deleted created role leaves every skill's roles (trustmybot/tmb#437).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore, plannerRole, type Store, subagentRolesOf, writeSetting } from "../../../../src/engine/index.ts";
import { createdSubagentRole, detachRoleFromProjectSkills, projectSkillsOf, registerSkillFile, roleSkillsText, SUBAGENT_ROLES } from "../../../../src/engine/team/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { usingStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;
const PLANNER = { kind: "agent", role: "planner", host: "claude-code" } as const;
const WORKER_OWN = SUBAGENT_ROLES.find((role) => role.name === "worker")!.skills ?? [];

let project: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-skills-")));
  withStore((store) => {
    writeSetting(store, HUMAN, "host_roles", { ["claude-code"]: "planner" });
    store.createRole(PLANNER, { name: "designer", purpose: "Designs pages", prompt: "You design pages." });
  }, true);
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

function withStore<T>(use: (s: Store) => T, create = false): T {
  return usingStore(openProjectStore(project, { create }), use);
}

/** Records a project skill row the way `tmb skill install` writes it. */
function recordSkill(store: Store, name: string, roles: string[]): string {
  return store.recordExtensionInstall({ kind: "skill", name, source: "project", attachments: [{ roles }] }, HUMAN).id;
}

const skillsOf = (role: string) => withStore((store) => subagentRolesOf(store, "host-a").find((each) => each.name === role)!.skills ?? []);

describe("subagentRolesOf lists a role's project skills", () => {
  test("a skill attached to worker and to a created role is in both, after the shipped role's own", () => {
    withStore((store) => recordSkill(store, "tidy-css", ["worker", "designer"]));
    expect(WORKER_OWN.length).toBeGreaterThan(0);
    expect(skillsOf("worker")).toEqual([...WORKER_OWN, "tidy-css"]);
    expect(skillsOf("designer")).toEqual(["tidy-css"]);
    expect(skillsOf("reviewer")).toEqual(SUBAGENT_ROLES.find((role) => role.name === "reviewer")!.skills ?? []);
  });

  test("each name once, oldest skill first; a removed or broken skill is on no role", () => {
    withStore((store) => {
      recordSkill(store, "b-skill", ["designer"]);
      recordSkill(store, "a-skill", ["designer", "designer"]);
      store.markExtensionRemoved(recordSkill(store, "gone-skill", ["designer"]), HUMAN);
      store.markExtensionBroken(recordSkill(store, "broken-skill", ["designer"]), "delete failed", HUMAN);
      recordSkill(store, WORKER_OWN[0]!, ["worker"]);
      expect(projectSkillsOf(store, "designer")).toEqual(["b-skill", "a-skill"]);
    });
    expect(skillsOf("designer")).toEqual(["b-skill", "a-skill"]);
    expect(skillsOf("worker")).toEqual([...WORKER_OWN]);
  });
});

describe("a deleted created role leaves every skill's roles", () => {
  test("team_role_delete drops the role from each skill; a skill on no role stays installed", async () => {
    const [shared, only] = withStore((store) => [recordSkill(store, "tidy-css", ["worker", "designer"]), recordSkill(store, "draw", ["designer"])]);
    const session = new ToolSession(project, "claude-code");
    try {
      const deleted = await session.call("team_role_delete", { name: "designer" });
      expect(deleted.isError).toBeFalsy();
    } finally {
      session.close();
    }
    withStore((store) => {
      expect(store.getExtension(shared!)).toMatchObject({ state: "installed", attachments: [{ roles: ["worker"] }] });
      expect(store.getExtension(only!)).toMatchObject({ state: "installed", attachments: [{ roles: [] }] });
    });
  });

  test("a delete that fails leaves the skills' roles as they were, in the same transaction", () => {
    withStore((store) => {
      const id = recordSkill(store, "tidy-css", ["worker", "designer"]);
      expect(() =>
        store.transaction(() => {
          detachRoleFromProjectSkills(store, "designer", HUMAN);
          throw new Error("the delete failed");
        }),
      ).toThrow("the delete failed");
      expect(store.getExtension(id)!.attachments).toEqual([{ roles: ["worker", "designer"] }]);
    });
  });
});

test("a host outside the project can locate the Planner's skills without preloading planning references", () => {
  const host = "test-planner-worktree";
  const skillFile = (dir: string, name: string) => path.join(dir, ".agents", "skills", name, "SKILL.md");
  registerSkillFile(host, skillFile);
  const installed = ["tmb-software-planning", "tmb-prompt-engineering"];
  for (const name of installed) {
    const file = skillFile(project, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "Installed skill.");
  }
  const instructions = roleSkillsText(project, host, { prompt: plannerRole });
  for (const name of installed) expect(instructions).toContain(skillFile(project, name));
  expect(instructions).not.toContain("Load the skill");
  expect(instructions).not.toContain("references/");
});

describe("roleSkillsText with a former skill name", () => {
  test("does not look for the retained creator for unrelated role prompts", () => {
    const host = "test-irrelevant-collision";
    registerSkillFile(host, undefined, () => {
      throw new Error("the role does not use the creator");
    });
    expect(roleSkillsText(project, host, { prompt: "Edit code using my-tmb-skill-creator or tmb-skill-creator_extra." })).toBe("");
  });

  test("renders an ordinary stored prompt verbatim", () => {
    const prompt = [
      "Use tmb-prompt-engineering and keep a-tmb-skill-creator and tmb-planning_extra.",
      "",
      "> [notes]: <files/notes with spaces.md>",
      "",
      "Read [notes] with `cat -n 'files/notes with spaces.md'`.",
    ].join("\n");
    withStore((store) => store.createRole(PLANNER, { name: "author", purpose: "Authors prompts.", prompt }));
    const role = withStore((store) => subagentRolesOf(store, "test-ordinary-prompt").find(({ name }) => name === "author")!);
    expect(role.prompt.split('\n\nPass `role: "author"`')[0]).toBe(prompt);
  });

  test("keeps the host's retained creator destination and migrates adjacent instructions", () => {
    const host = "test-creator-link-collision";
    const directory = ".agents/skills/tmb-skill-creator";
    const skillFile = path.join(project, directory, "SKILL.md");
    mkdirSync(path.dirname(skillFile), { recursive: true });
    writeFileSync(skillFile, "Custom skill.");
    registerSkillFile(host, undefined, () => skillFile);

    const link = `[Creator](${directory}/SKILL.md#custom:section)`;
    const command = `\`cat ${directory}/SKILL.md | head -n 20\``;
    const prompt = `Read ${link} with ${command}, then call \`team_role_change\`.`;
    withStore((store) => store.createRole(PLANNER, { name: "author", purpose: "Authors prompts.", prompt }));
    const role = withStore((store) => subagentRolesOf(store, host).find(({ name }) => name === "author")!);
    expect(role.prompt).toStartWith(`Read ${link} with ${command}, then call \`team_role_permission_set\`.\n`);
    expect(roleSkillsText(project, host, role)).toContain(`- tmb-skill-creator: ${skillFile}`);
  });

  test("a created role whose stored prompt names a former skill gets the current skill's file listed, while the stored prompt stays unchanged", () => {
    const host = "test-codex-renames";
    const fileOf = (dir: string, name: string) => path.join(dir, ".agents", "skills", name, "SKILL.md");
    registerSkillFile(host, fileOf);
    const cleanupFile = fileOf(project, "tmb-code-cleanup");
    mkdirSync(path.dirname(cleanupFile), { recursive: true });
    writeFileSync(cleanupFile, "---\nname: tmb-code-cleanup\n---\n");

    const prompt = "Load tmb-codebase-upkeep before tidying.";
    withStore((store) => store.createRole(PLANNER, { name: "janitor", purpose: "Tidies code", prompt }));
    const stored = withStore((store) => store.listRoles().find((each) => each.name === "janitor")!);
    const text = roleSkillsText(project, host, createdSubagentRole(stored));
    expect(text).toContain(`- tmb-code-cleanup: ${cleanupFile}`);
    expect(text).not.toContain("tmb-codebase-upkeep");
    expect(stored.prompt).toBe(prompt);

    const partial = createdSubagentRole({ ...stored, prompt: "See my-tmb-codebase-upkeep and tmb-codebase-upkeep-extra." });
    expect(roleSkillsText(project, host, partial)).toBe("");
  });
});

test("legacy review names share one file and links keep their review procedure", () => {
  const host = "test-review-migration";
  const fileOf = (dir: string, name: string) => path.join(dir, name, "SKILL.md");
  registerSkillFile(host, fileOf);
  const main = fileOf(project, "tmb-review");
  mkdirSync(path.dirname(main), { recursive: true });
  writeFileSync(main, "Review.");
  const prompt = [
    "Follow tmb-code-review and tmb-system-review.",
    "[Doc](skills/tmb-doc-review/SKILL.md?view=source#phase-3-a-feature-branchs-review)",
    "Read `tmb-doc-review/references/models.md` and tmb-system-review/SKILL.md.",
    "[audit](tmb-doc-review/references/audit\\.md) Read tmb-code-review/SKILL.md! [custom](tmb-code-review/SKILL.md!)",
    String.raw`[system](my\-skills\/tmb\-system\-review\/SKILL\.md?q=a\+b#my\-section)`,
    "Keep my-tmb-code-review and [custom](tmb-doc-review/references/private.md).",
  ].join("\n");
  withStore((store) => store.createRole(PLANNER, { name: "judge", purpose: "Reviews.", prompt }));
  const role = withStore((store) => subagentRolesOf(store, host).find(({ name }) => name === "judge")!);
  expect(role.prompt).toStartWith([
    "Follow tmb-review (references/code-review.md) and tmb-review (references/system-review.md).",
    "[Doc](skills/tmb-review/references/doc-review.md?view=source#phase-3-a-feature-branchs-review)",
    "Read `tmb-review/references/models.md` and tmb-review/references/system-review.md.",
    "[audit](tmb-review/references/audit\\.md) Read tmb-review/references/code-review.md! [custom](tmb-code-review/SKILL.md!)",
    String.raw`[system](my\-skills\/tmb-review/references/system-review.md?q=a\+b#my\-section)`,
    "Keep my-tmb-code-review and [custom](tmb-doc-review/references/private.md).",
  ].join("\n"));
  expect(roleSkillsText(project, host, role).split(main)).toHaveLength(2);
  expect(withStore((store) => store.listRoles().find(({ name }) => name === "judge")!.prompt)).toBe(prompt);
});

for (const destination of [String.raw`tmb-code-review\/SKILL.md`, String.raw`tmb\-code\-review/SKILL.md`]) {
  test(`migrates a standalone review link to ${destination}`, () => {
    const role = withStore((store) => store.listRoles().find(({ name }) => name === "designer")!);
    expect(createdSubagentRole({ ...role, prompt: `[code](${destination})` }).prompt)
      .toStartWith("[code](tmb-review/references/code-review.md)\n");
  });
}

test("preserves a long embedded text link while migrating a review instruction", () => {
  const role = withStore((store) => store.listRoles().find(({ name }) => name === "designer")!);
  const link = `[fixture](data:text/plain;base64,${Buffer.from("abc".repeat(30000)).toString("base64")})`;
  expect(createdSubagentRole({ ...role, prompt: `Follow tmb-code-review. ${link}` }).prompt)
    .toStartWith(`Follow tmb-review (references/code-review.md). ${link}\n`);
});

test("keeps escaped custom review destinations and unrelated text intact", () => {
  const host = "test-retained-review-links";
  mkdirSync(path.join(project, "tmb-code-review"));
  writeFileSync(path.join(project, "tmb-code-review", "SKILL.md"), "---\nname: tmb-code-review\ndescription: Review\n---\n");
  registerSkillFile(host, undefined, undefined, {
    file: (dir, name) => path.join(dir, name, "SKILL.md"),
    hasMark: () => true,
    formerSkillFile: (dir, name) => name === "tmb-code-review" ? path.join(dir, name, "SKILL.md") : undefined,
    keptReferences: () => ["references/audit.md"],
  });
  const prompt = String.raw`[code](tmb\-code\-review/SKILL.md) [audit](tmb-doc-review\/references\/audit\.md)
[custom](tmb-system-review\/private.md) [other](files\/notes\.md) Keep tmb\-system\-review and \*literal\*.`;
  const role = withStore((store) => store.listRoles().find(({ name }) => name === "designer")!);
  const rendered = createdSubagentRole({ ...role, prompt }, { projectDir: project, host });
  expect(rendered.prompt).toStartWith(prompt + "\n");
  expect(roleSkillsText(project, host, rendered)).toContain(`- tmb-code-review: ${path.join(project, "tmb-code-review", "SKILL.md")}`);
});

for (const suffix of [String.raw`\?view=source#notes`, String.raw`\#notes`]) {
  test(`migrates review links with escaped suffix ${suffix}`, () => {
    const role = withStore((store) => store.listRoles().find(({ name }) => name === "designer")!);
    expect(createdSubagentRole({ ...role, prompt: `[doc](tmb-doc-review/SKILL.md${suffix})` }).prompt)
      .toStartWith(`[doc](tmb-review/references/doc-review.md${suffix})\n`);
  });
}

test("migrates only known self-improvement paths in role prose, links and code", () => {
  const role = withStore((store) => store.listRoles().find(({ name }) => name === "designer")!);
  const prompt = [
    "Use tmb-self-improving and tmb-self-improving/references/tests.md.",
    String.raw`[guide](../tmb\-self\-improving/references/code-review\.md?q=1#notes)`,
    "Read `tmb-self-improving/SKILL.md` and [mine](tmb-self-improving/references/private.md).",
  ].join("\n");
  expect(createdSubagentRole({ ...role, prompt }).prompt).toStartWith([
    "Use tmb-self-improvement and tmb-self-improvement/references/test-process-improvement.md.",
    "[guide](../tmb-self-improvement/references/software-process-improvement.md?q=1#notes)",
    "Read `tmb-self-improvement/SKILL.md` and [mine](tmb-self-improving/references/private.md).",
  ].join("\n"));
});

for (const [before, after] of [
  ["**tmb-self-improving/references/tests.md**.", "**tmb-self-improvement/references/test-process-improvement.md**."],
  ["[guide](tmb-self-improving/references/tests.md?view=1#how-to-try-a-change)", "[guide](tmb-self-improvement/references/test-process-improvement.md?view=1)"],
  ["__tmb-self-improving/references/code-review.md#where-the-evidence-is__,", "__tmb-self-improvement/references/software-process-improvement.md__,"],
  ["`tmb-self-improving/SKILL.md#instructions`", "`tmb-self-improvement/SKILL.md`"],
  ["tmb-self-improving/ and [folder](tmb-self-improving/)", "tmb-self-improvement/ and [folder](tmb-self-improvement/)"],
  ["[time](tmb-self-improving/references/tests.md?q=1#where-does-time-go)", "[time](tmb-self-improvement/references/test-process-improvement.md?q=1#where-does-time-go)"],
] as const) {
  test(`migrates saved self-improvement path ${before}`, () => {
    const role = withStore((store) => store.listRoles().find(({ name }) => name === "designer")!);
    expect(createdSubagentRole({ ...role, prompt: "See " + before }).prompt).toStartWith("See " + after + "\n");
  });
}
