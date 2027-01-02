// tmb's own skills: each a procedure from prompts/skills/, named for tmb, with a one-line trigger.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LOADED_FILES, parseSkillFolder, SKILLS, SUBAGENT_ROLES, subagentRolesOf } from "../../../../src/engine/index.ts";
import { FORMER_SKILLS, registerSkillFile, searchSkills } from "../../../../src/engine/team/index.ts";
import { anchorsOf } from "../../../../scripts/markdown-links.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { openRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const SKILLS_DIR = path.join(REPO_ROOT, "prompts", "skills");

/**
 * Every skill name a user's role may still load: those of today, and each one renamed since. A new skill's name is
 * added; none is taken out. A name that is no skill any more goes in FORMER_SKILLS, with the skill to load instead.
 */
const SHIPPED = [
  "tmb-software-planning",
  "tmb-docs",
  "tmb-recovery",
  "tmb-code-graph-knowledge",
  "tmb-feedback",
  "tmb-onboarding",
  "tmb-programming",
  "tmb-review",
  "tmb-code-review",
  "tmb-parallel-sessions",
  "tmb-skill-creator",
  "tmb-prompt-engineering",
  "tmb-doc-review",
  "tmb-system-review",
  "tmb-paper-review",
  "tmb-code-cleanup",
  "tmb-self-improving",
  "tmb-self-improvement",
  "tmb-codebase-upkeep",
  "tmb-truest",
  "tmb-spec",
];

describe("tmb's own skills", () => {
  test("the list holds each skill once, in the order tmb writes them", () => {
    expect(SKILLS.map((skill) => skill.name)).toEqual(["tmb-software-planning", "tmb-docs", "tmb-recovery", "tmb-code-graph-knowledge", "tmb-feedback", "tmb-onboarding", "tmb-programming", "tmb-parallel-sessions", "tmb-prompt-engineering", "tmb-review", "tmb-paper-review", "tmb-code-cleanup", "tmb-self-improvement"]);
  });

  test("tmb-software-planning ships its title rule as a reference and names it where an issue, a task and a pull request get their titles", () => {
    const planning = SKILLS.find((skill) => skill.name === "tmb-software-planning")!;
    const file = readFileSync(path.join(SKILLS_DIR, "tmb-software-planning", "references", "titles.md"), "utf8");
    expect(planning.references).toContainEqual({ path: "references/titles.md", text: file });
    expect(file).toContain("3 to 7 words, 10 at most");
    const references = new Map(planning.references?.map(({ path, text }) => [path, text]));
    const instructions = [
      ["references/issue-setup.md", references.get("references/issue-setup.md")!],
      ["SKILL.md", planning.prompt.split("## Step 5.")[1]!.split("## Step 6.")[0]!],
      ["references/delivery.md", references.get("references/delivery.md")!.split("## Open and merge")[1]!],
    ] as const;
    for (const [source, text] of instructions) {
      const target = text.match(/\[[^\]]*title[^\]]*\]\(([^)]+)\)/iu)?.[1];
      expect(target, source).toBeDefined();
      expect(path.posix.join(path.posix.dirname(source), target!)).toBe("references/titles.md");
    }
    expect(references.get("references/acceptance.md")).toContain("../SKILL.md#step-5-write-the-spec");
    expect(planning.prompt).not.toMatch(/title[^\n]*\d+ characters/);
  });

  test("ordinary planning through task start needs only the main file and fits in 7,608 UTF-8 bytes", () => {
    const folder = path.join(SKILLS_DIR, "tmb-software-planning");
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const ordinary = planning.prompt.split("## While it runs")[0]!;
    for (const contract of ["issue_get", "code_graph_scope", "check_dry_run", "task_start", "task_id=<id>", "Test scope:", "review_reason"]) {
      expect(ordinary).toContain(contract);
    }
    expect(ordinary).toMatch(/launch from the brief returned by `task_start`/iu);
    const evidence = ordinary.split("\n").find((line) => line.startsWith("In `scope_evidence`"));
    expect(evidence).toBeDefined();
    for (const field of ["`base`", "full commit", "freshness.feature.commit", "freshness.commit", "`source`", "lookup", "`anchors`", "`gaps`", "eight", "Omit `scope_evidence`"]) {
      expect(evidence).toContain(field);
    }

    const conditionalRoutes = [
      [/for issue filing/iu, "issue-setup.md"],
      [/for checklist exceptions/iu, "acceptance.md#the-issues-checklist"],
      [/before you change a decision/iu, "planning-details.md#change-a-decision"],
      [/for consequential choices/iu, "planning-details.md#evaluate-a-consequential-choice"],
      [/for a reported defect/iu, "defects.md"],
      [/for uncertain reach/iu, "planning-details.md#trace-the-affected-contracts"],
      [/for substantial work/iu, "review-strategy.md#find-the-reach"],
      [/for substantial work/iu, "review-strategy.md#pick"],
      [/for exceptions/iu, "titles.md"],
      [/for unusual test reach/iu, "acceptance.md#the-task-spec"],
      [/for a failed dry run/iu, "planning-details.md#troubleshooting"],
      [/for rework/iu, "rework-cause.md"],
      [/for docs or prompts/iu, "planning-details.md#docs-tasks"],
      [/for alternate routing or a failed launch/iu, "planning-details.md#launch-on-a-host-or-model"],
    ] as const;
    const reads = [...ordinary.matchAll(/\]\(references\/([^)]+)\)/gu)].map((match) => ({
      context: ordinary.slice(ordinary.lastIndexOf("\n\n", match.index) + 2, match.index),
      target: match[1]!,
    }));
    expect(reads.map(({ target }) => target).sort()).toEqual(conditionalRoutes.map(([, target]) => target).sort());
    for (const [condition, target] of conditionalRoutes) {
      expect(reads.find((read) => read.target === target)?.context, target).toMatch(condition);
    }
    expect(readFileSync(path.join(folder, "SKILL.md")).byteLength).toBeLessThanOrEqual(7_608);
  });

  test("task start checks dependency notices before launch and the Worker supplies the failing-first test", () => {
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const start = planning.prompt.split("## Step 7.")[1]!.split("## While it runs")[0]!;
    const notices = start.split(/launch from the brief/iu)[0]!;
    expect(notices).toMatch(/`notLinked`.*main folder/iu);
    expect(notices).toMatch(/`notLinkedStale`.*lockfile.*worker.*install.*worktree/iu);
    const checks = planning.prompt.split("## Step 6.")[1]!.split("## Step 7.")[0]!;
    expect(checks).toMatch(/`check_dry_run`.*before dispatch/iu);
    expect(checks).toMatch(/worker adds the test.*fails for the reported behavior before the fix/iu);
  });

  test("monitoring follows recorded next steps and escalates only when a run may be stalled", () => {
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const monitoring = planning.prompt.split("## While it runs")[1]!.split("## After a close")[0]!;
    expect(monitoring).toContain("task_brief({id, status: true})");
    expect(monitoring).toMatch(/full brief for launch or details/iu);
    expect(monitoring).toContain("`next`");
    expect(monitoring).toMatch(/check in if progress is unclear/iu);
    expect(monitoring).toMatch(/if still unclear.*?run_list.*?state: "stale".*?tmb-recovery/iu);
    expect(monitoring).toMatch(/wait (?:only )?while .*?progress/iu);
    expect(monitoring).not.toMatch(/wait while .*?active/iu);
    expect(monitoring).toMatch(/worker handles a refused close/iu);
    expect(monitoring).toMatch(/you handle docs tasks/iu);
  });

  test("issue filing resolves required repo metadata before a create that can auto-post", () => {
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const filing = planning.references?.find(({ path }) => path === "references/issue-setup.md")?.text;
    expect(filing).toBeDefined();
    const [preflight, creation] = filing!.split("`issue_create`", 2);
    expect(preflight).toMatch(/effective `required`.*`settings_get`/iu);
    expect(preflight).toMatch(/available labels, types, fields and milestones/iu);
    expect(preflight).toMatch(/pass.*required metadata to\s*$/iu);
    expect(creation).toContain("`posting`");
  });

  test("delivery resumed at the PR step checks repo metadata before opening", () => {
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const delivery = planning.references?.find(({ path }) => path === "references/delivery.md")?.text;
    expect(delivery).toBeDefined();
    const open = delivery!.split("## Open and merge")[1]!;
    expect(open).toMatch(/before opening, including on resume, .*?repo.*?`required`.*?`settings_get`.*?sidebar/iu);
    expect(open).toContain("labels, types, fields and milestones");
    expect(open).toContain("`lacks`");
  });

  test("opening or merging a PR requires the product check even when resumed at delivery", () => {
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const delivery = planning.references?.find(({ path }) => path === "references/delivery.md")?.text;
    const open = delivery?.split("## Open and merge")[1];
    expect(open).toBeDefined();
    expect(open).toMatch(/before opening or merging, including on resume, .*refresh issue intent.*\]\(acceptance\.md#the-product-check\)/iu);
    expect(open).toMatch(/missing or stale .*evidence.*without rerunning successful Worker checks/iu);
    expect(open).toMatch(/merge only .*Planner's merge permission/iu);
  });

  test("product acceptance refreshes issue intent, including parent decisions, before ticking outcomes", () => {
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const acceptance = (planning.references ?? []).find(({ path }) => path === "references/acceptance.md")!.text;
    const productCheck = acceptance.split("## The product check")[1]!.split("## The delivery report")[0]!;
    expect(productCheck).toMatch(/before ticking.*`issue_get`.*`intent`/iu);
    expect(productCheck).toMatch(/parent decisions.*even if the child issue.*unchanged/iu);
    expect(productCheck).toMatch(/reuse evidence.*current revision, inputs and environment/iu);
    expect(productCheck).toMatch(/run only the missing representative checks/iu);
    expect(productCheck).toMatch(/intermediate PR.*open outcomes.*state which are open/iu);
  });

  test("an unopened review can only launch a local reading pass and defers the verdict", () => {
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const review = (planning.references ?? []).find(({ path }) => path === "references/review-strategy.md")!.text;
    const reading = review.split("## Let the reviewer read first")[1]!.split("## Run a panel")[0]!;
    expect(reading).toMatch(/feature_brief.*without `review`/iu);
    expect(reading).toMatch(/locally available.*`feature=<name>` from the known feature name/iu);
    expect(reading).toMatch(/unopened brief may lack `reviewLine`, `startOn`/iu);
    expect(reading).toMatch(/after .*review opens, resume .* to record a verdict/iu);
  });

  test("the Planner routes prompt authoring, skill installation and evaluation, and prompt audits to prompt engineering", () => {
    const role = readFileSync(path.join(REPO_ROOT, "prompts/roles/planner/ROLE.md"), "utf8");
    expect(role.split("\n").filter((line) => line.includes("tmb-prompt-engineering"))).toEqual([
      "- Skill, role or shared rule authoring, skill installation or evaluation, and prompt audits: tmb-prompt-engineering.",
    ]);
    expect(role).not.toContain("tmb-skill-creator");
  });

  test("the Planner routes deep or requested system reviews directly to system review", () => {
    const role = readFileSync(path.join(REPO_ROOT, "prompts/roles/planner/ROLE.md"), "utf8");
    expect(role.split("\n")).toContain("- Deep or requested system review: tmb-review (references/system-review.md).");
  });

  test("only the Reviewer preloads review and starts with the branch procedure", () => {
    const review = SKILLS.find(({ name }) => name === "tmb-review")!;
    const reviewers = SUBAGENT_ROLES.filter((role) => role.skills?.includes(review.name));
    expect(reviewers.map(({ name }) => name)).toEqual(["reviewer"]);
    expect(reviewers[0]!.prompt).toContain("references/code-review.md");
    const planner = readFileSync(path.join(REPO_ROOT, "prompts/roles/planner/ROLE.md"), "utf8");
    expect(planner).toContain("tmb-review (references/doc-review.md)");
    for (const kind of ["code", "doc", "system"]) {
      const route = `references/${kind}-review.md`;
      expect(review.prompt).toContain(`](${route})`);
      expect(review.references).toContainEqual({ path: route, text: readFileSync(path.join(SKILLS_DIR, review.name, route), "utf8") });
    }
  });

  test("every planning reference ships and is linked from the stage that needs it", () => {
    const folder = path.join(SKILLS_DIR, "tmb-software-planning");
    const planning = SKILLS.find(({ name }) => name === "tmb-software-planning")!;
    const references = planning.references ?? [];
    const files = readdirSync(path.join(folder, "references")).map((file) => `references/${file}`).sort();
    expect(references.map(({ path }) => path).sort()).toEqual(files);
    for (const { path: reference, text } of references) {
      expect(text).toBe(readFileSync(path.join(folder, reference), "utf8"));
      expect(planning.prompt).toContain(`](${reference}`);
    }
    const throughStart = planning.prompt.split("## While it runs")[0]!;
    expect(throughStart).not.toContain("references/delivery.md");
    expect(throughStart.split("## Step 3.")[1]!.split("## Step 4.")[0]).toContain("references/defects.md");
    expect(planning.prompt.split("## After a close")[1]).toContain("references/delivery.md");
  });

  test("tmb-self-improvement ships both its reference files, and no subagent role preloads it", () => {
    const skill = SKILLS.find(({ name }) => name === "tmb-self-improvement")!;
    const text = (file: string) => readFileSync(path.join(SKILLS_DIR, skill.name, file), "utf8");
    for (const ref of skill.references!) expect(skill.prompt).toContain(`](${ref.path})`);
    expect(skill.references).toEqual(["references/software-process-improvement.md", "references/test-process-improvement.md"].map((file) => ({ path: file, text: text(file) })));
    expect(SUBAGENT_ROLES.filter((role) => role.skills?.includes(skill.name))).toEqual([]);
  });

  test("prompt engineering ships the six references it links to and is available on demand", () => {
    const skill = SKILLS.find(({ name }) => name === "tmb-prompt-engineering")!;
    const routes = ["audit", "evaluation", "installation", "roles", "rules", "skills"].map((name) => `references/${name}.md`);
    expect(skill.references).toEqual(routes.map((file) => ({
      path: file,
      text: readFileSync(path.join(SKILLS_DIR, skill.name, file), "utf8"),
    })));
    for (const route of routes) expect(skill.prompt).toContain(`](${route})`);
    expect(SUBAGENT_ROLES.filter((role) => role.skills?.includes(skill.name))).toEqual([]);
  });

  test("a stored role naming the former skill loads the current name without changing the record", () => {
    const project = openRecord();
    try {
      const prompt = "Read tmb-skill-creator/SKILL.md. Keep custom-tmb-skill-creator intact.";
      project.store.createRole({ kind: "human" }, { name: "author", purpose: "Authors prompts.", prompt });
      const role = subagentRolesOf(project.store, "test-host").find(({ name }) => name === "author")!;
      expect(role.prompt).toContain("Read tmb-prompt-engineering/SKILL.md. Keep custom-tmb-skill-creator intact.");
      expect(project.store.listRoles().find(({ name }) => name === "author")?.prompt).toBe(prompt);
    } finally {
      project.close();
    }
  });

  test("stored role references resolve to shipped prompt engineering files", () => {
    const project = openRecord();
    try {
      const skill = SKILLS.find(({ name }) => name === "tmb-prompt-engineering")!;
      const references = [
        ["SKILL.md", [
          "SKILL.md", "SKILL.md#", "SKILL.md#creating-installing-and-evaluating-a-skill",
          "SKILL.md#instructions", "SKILL.md#examples", "SKILL.md#troubleshooting", "SKILL.md#custom.section",
          "SKILL.md#custom:section", "SKILL.md#custom/section",
        ]],
        ["references/skills.md", [
          "SKILL.md#phase-1-create", "SKILL.md#step-1-decide-it-is-a-skill-at-all", "SKILL.md#step-2-write-the-use-cases",
          "SKILL.md#step-3-write-the-skill", "SKILL.md#one-text-for-every-host",
          "references/patterns.md", "references/patterns.md#workflow-examples",
          "references/patterns.md#the-five-skill-patterns-over-tmbs-tools", "references/patterns.md#1-sequential-workflow-orchestration",
          "references/patterns.md#2-multi-mcp-coordination", "references/patterns.md#3-iterative-refinement",
          "references/patterns.md#4-context-aware-tool-selection", "references/patterns.md#5-domain-specific-intelligence",
          "references/patterns.md#tool-first-or-problem-first",
          "references/templates.md", "references/templates.md#a-short-skill", "references/templates.md#templates-for-a-tmb-skill",
          "references/templates.md#contents", "references/templates.md#1-skill-folder", "references/templates.md#2-frontmatter",
          "references/templates.md#3-description", "references/templates.md#4-body-one-phase", "references/templates.md#5-body-several-phases",
          "references/templates.md#6-step-lines", "references/templates.md#7-troubleshooting-entry",
        ]],
        ["references/skills.md#authoring-checks", [
          "SKILL.md#step-8-walk-the-checklist", "references/checklist.md#authoring-checks",
          "references/checklist.md#a-before-you-write", "references/checklist.md#b-folder-and-file",
          "references/checklist.md#c-frontmatter", "references/checklist.md#d-description",
          "references/checklist.md#e-tool-steps", "references/checklist.md#f-body-and-wording",
        ]],
        ["references/audit.md#prompt-audit", ["references/checklist.md#prompt-audit"]],
        ["references/installation.md#published-skills", [
          "SKILL.md#a-published-skill-vet-it-draft-it-fit-it", "references/checklist.md#published-skills",
        ]],
        ["references/installation.md#install-and-verify", ["SKILL.md#step-9-hand-it-to-the-user", "references/checklist.md#after-installation"]],
        ["references/installation.md#rollout-and-rollback", ["references/checklist.md#j-after-shipping"]],
        ["references/installation.md", ["SKILL.md#phase-3-ship"]],
        ["SKILL.md", [
          "references/checklist.md", "references/checklist.md#skill-checklist", "references/checklist.md#contents", "references/checklist.md#custom-section",
        ]],
        ["references/evaluation.md", [
          "SKILL.md#phase-2-evaluate", "references/checklist.md#i-evaluation", "references/evaluation.md",
          "references/evaluation.md#contents", "references/evaluation.md#8-comparing-versions-by-what-they-produce",
          "references/evaluation.md#before-the-first-new-version", "references/evaluation.md#a-round",
          "references/evaluation.md#reading-the-result", "references/evaluation.md#when-to-stop",
          "references/evaluation.md#what-it-costs-to-get-wrong", "references/evaluation.md#custom-section",
        ]],
        ["references/evaluation.md#evaluate-prompt-behavior", ["references/evaluation.md#evaluate-skill-behavior"]],
        ["references/evaluation.md#skill-fixtures", [
          "SKILL.md#step-4-write-its-cases", "references/evaluation.md#minimal-fixture", "references/evaluation.md#a-skills-cases",
          "references/evaluation.md#1-the-folder", "references/evaluation.md#2-promptmd", "references/evaluation.md#3-caseyaml",
          "references/evaluation.md#4-a-grader", "references/evaluation.md#5-a-load-case-and-a-near-miss", "references/evaluation.md#6-input-files",
        ]],
        ["references/evaluation.md#run-and-diagnose", [
          "SKILL.md#step-5-start-a-run", "SKILL.md#step-6-read-the-result", "SKILL.md#step-7-improve-and-run-again",
          "references/evaluation.md#7-when-it-misfires", "references/evaluation.md#run-and-interpret",
          "references/evaluation.md#run-and-diagnose",
        ]],
      ] as const;
      const paths = references.flatMap(([current, former]) => former.map((old) => ({
        before: `[Read](prompts/skills/tmb-skill-creator/${old})`,
        after: `[Read](prompts/skills/${skill.name}/${current})`,
        destination: `prompts/skills/${skill.name}/${current}`,
      })));
      paths.push({
        before: "See tmb-skill-creator/references/checklist.md#after-installation.",
        after: "See tmb-prompt-engineering/references/installation.md#install-and-verify.",
        destination: "prompts/skills/tmb-prompt-engineering/references/installation.md#install-and-verify",
      });
      const nameOnly = "Use the tmb-skill-creator skill.";
      const unrelated = [
        "Keep references/patterns.md and custom-tmb-skill-creator/references/checklist.md intact.",
        "[My skill](tmb-prompt-engineering/SKILL.md#a-published-skill-vet-it-draft-it-fit-it)",
        "[My evaluation](tmb-prompt-engineering/references/evaluation.md#evaluate-skill-behavior)",
        "[My checklist](tmb-prompt-engineering/references/checklist.md#authoring-checks)",
        "[My templates](tmb-prompt-engineering/references/templates.md#a-short-skill)",
        "[My patterns](tmb-prompt-engineering/references/patterns.md#workflow-examples)",
        "[My tool notes](tmb-prompt-engineering/references/team_role_change.md#tmb-skill-creator)",
      ].join("\n");
      const prompt = [...paths.map(({ before }) => before), nameOnly, unrelated].join("\n");
      project.store.createRole({ kind: "human" }, { name: "author", purpose: "Authors prompts.", prompt });
      const role = subagentRolesOf(project.store, "test-host").find(({ name }) => name === "author")!;

      for (const { after, destination } of paths) {
        expect(role.prompt).toContain(after);
        const [file, fragment] = destination.split("#");
        expect(LOADED_FILES).toContain(file!);
        if (fragment) expect(anchorsOf(readFileSync(path.join(REPO_ROOT, file!), "utf8")).has(fragment)).toBe(true);
      }
      const expected = [...paths.map(({ after }) => after), "Use the tmb-prompt-engineering skill.", unrelated].join("\n");
      expect(role.prompt.split("\n\n")[0]).toBe(expected);
      expect(project.store.listRoles().find(({ name }) => name === "author")?.prompt).toBe(prompt);
    } finally {
      project.close();
    }
  });

  test("stored role prompt migration treats each Markdown destination as a whole", () => {
    const project = openRecord();
    try {
      const former = ".agents/skills/tmb-skill-creator";
      const current = ".agents/skills/tmb-prompt-engineering";
      const oldLink = `[Old](${former}/SKILL.md#custom(nested(section))).`;
      const escapedOldLink = String.raw`[Escaped old](${former}/SKILL\.md#step\-8-walk-the-checklist)`;
      const currentLinks = [
        `[Balanced](${current}/references/(tmb-skill-creator).md)`,
        String.raw`[Escaped](${current}/references/\(team_role_change\).md)`,
        `[Angle](<${current}/references/notes team_role_change.md> "My notes")`,
        `[Custom old](${former}/references/(tmb-skill-creator).md)`,
        `[Similar filename](${former}/SKILL.md(backup))`,
      ].join(" ");
      const codePath = `\`\`${current}/references/notes team_role_change.md\`\``;
      const oldCode = `\`${former}/SKILL.md#custom/section\``;
      const prose = "Use tmb-planning and `team_role_change`.";
      const keepRef = `[notes]: <${current}/references/notes team_role_change.md>`;
      const oldRef = `[guide]: <${former}/SKILL.md#custom:section> "Guide"`;
      const command = `\`cat -n ${former}/SKILL.md | head -n 20\``;
      const quotedCommand = `\`cat "${current}/references/notes team_role_change.md" "${former}/references/checklist.md"\``;
      const queriedLink = `[Source](${former}/SKILL.md?view=source#step-8-walk-the-checklist)`;
      const customRef = "> [tool notes]: <files/notes team_role_change.md>";
      const prompt = [
        `\uFEFF${oldLink} ${escapedOldLink} ${currentLinks} ${queriedLink}`,
        `Read ${codePath} and ${oldCode}. ${prose}`,
        `Run ${command} or ${quotedCommand}.`,
        "[notes] and [guide].",
        "",
        keepRef,
        oldRef,
        "",
        "> [tool notes] and [quoted guide].",
        ">",
        customRef,
        `> [quoted guide]: <${former}/SKILL.md?view=source> "Guide"`,
      ].join("\n");
      const expected = [
        `\uFEFF[Old](${current}/SKILL.md). [Escaped old](${current}/references/skills.md#authoring-checks) ${currentLinks} [Source](${current}/references/skills.md?view=source#authoring-checks)`,
        `Read ${codePath} and \`${current}/SKILL.md\`. Use tmb-software-planning and \`team_role_permission_set\`.`,
        `Run \`cat -n ${current}/SKILL.md | head -n 20\` or \`cat "${current}/references/notes team_role_change.md" "${current}/SKILL.md"\`.`,
        "[notes] and [guide].",
        "",
        keepRef,
        `[guide]: <${current}/SKILL.md> "Guide"`,
        "",
        "> [tool notes] and [quoted guide].",
        ">",
        customRef,
        `> [quoted guide]: <${current}/SKILL.md?view=source> "Guide"`,
      ].join("\n");

      project.store.createRole({ kind: "human" }, { name: "author", purpose: "Authors prompts.", prompt });
      const written = subagentRolesOf(project.store, "test-host").find(({ name }) => name === "author")!.prompt;
      const migrated = written.split('\n\nPass `role: "author"`')[0]!;
      expect(migrated).toBe(expected);
      const rendered = Bun.markdown.html(migrated);
      expect(rendered).toContain(`href="${current}/references/(tmb-skill-creator).md"`);
      expect(rendered).toContain(`href="${current}/references/(team_role_change).md"`);
      expect(rendered).toContain(`href="${current}/references/notes%20team_role_change.md"`);
      expect(rendered).toContain(`href="${current}/SKILL.md" title="Guide"`);
      expect(project.store.listRoles().find(({ name }) => name === "author")?.prompt).toBe(prompt);
    } finally {
      project.close();
    }
  });

  test("each skill is named tmb-…, has a one-line description and its prompt from its SKILL.md's header and body", () => {
    for (const skill of SKILLS) {
      expect(skill.name).toMatch(/^tmb-[a-z0-9-]+$/);
      expect(skill.description).not.toContain("\n");
      expect(skill.description.length).toBeGreaterThan(0);
      const file = parseSkillFolder(skill.name, readFileSync(path.join(SKILLS_DIR, skill.name, "SKILL.md"), "utf8"));
      expect(skill.description).toBe(file.description);
      expect(skill.prompt).toBe(file.body);
      expect([skill.license, skill.compatibility, skill.metadata, skill.allowedTools]).toEqual([file.license, file.compatibility, file.metadata, file.allowedTools]);
    }
  });

  test("the planner and skills name shipped skills, and unlisted skills are discoverable by exact name", () => {
    const role = readFileSync(path.join(REPO_ROOT, "prompts/roles/planner/ROLE.md"), "utf8");
    const namedIn = (text: string) => [...new Set(text.match(/\btmb-[a-z0-9-]+(?= skill)/g) ?? [])];
    // The role's Skills section names each skill bare ("- <situation>: tmb-<name>."), so only its tmb- names count: a
    // skill or a program name such as `tmb-dev` named elsewhere in the role does not.
    const skillsSection = (text: string) => text.match(/^## Skills\n([\s\S]*?)(?=^## |(?![\s\S]))/m)?.[1] ?? "";
    const namedInRole = (text: string) => [...new Set(skillsSection(text).match(/\btmb-[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [])];
    const names = SKILLS.map((skill) => skill.name);
    for (const name of [...namedInRole(role), ...SKILLS.map((skill) => skill.prompt).flatMap(namedIn)]) expect(names).toContain(name);
    expect(namedInRole(role).length).toBeGreaterThan(0);
    const preloaded = new Set(SUBAGENT_ROLES.flatMap((subagent) => subagent.skills ?? []));
    expect(preloaded.size).toBeGreaterThan(0);
    expect(namedInRole(role).filter((name) => preloaded.has(name))).toEqual(["tmb-review"]);
    const project = openRecord();
    const host = "skills-test";
    const file = (root: string, name: string) => path.join(root, name, "SKILL.md");
    const mark = "# shipped skill";
    registerSkillFile(host, undefined, undefined, { file, hasMark: (text) => text.startsWith(`---\n${mark}\n`) });
    try {
      for (const { name, description } of SKILLS) {
        const destination = file(project.dir, name);
        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, `---\n${mark}\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\nProcedure.\n`);
      }
      for (const { name } of SKILLS) {
        if (namedInRole(role).includes(name) || preloaded.has(name)) continue;
        expect(searchSkills(project.store, project.dir, host, "planner", name, 1)[0]?.name).toBe(name);
      }
    } finally {
      project.close();
    }
  });

  test("each skill name tmb shipped is a skill of today or is kept in FORMER_SKILLS, and each of today is in the list", () => {
    const names = SKILLS.map((skill) => skill.name);
    expect(SHIPPED.filter((name) => !names.includes(name) && !Object.hasOwn(FORMER_SKILLS, name))).toEqual([]);
    expect(names.filter((name) => !SHIPPED.includes(name))).toEqual([]);
  });

  test("each former skill name is no skill of today and leads to one that is", () => {
    const names = new Set(SKILLS.map((skill) => skill.name));
    expect(Object.keys(FORMER_SKILLS).length).toBeGreaterThan(0);
    for (const [old, now] of Object.entries(FORMER_SKILLS)) expect([names.has(old), names.has(now)]).toEqual([false, true]);
  });
});
