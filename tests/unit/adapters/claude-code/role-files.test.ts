import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { adapter, roleFiles, settingsFile, skillFiles } from "../../../../src/adapters/claude-code/index.ts";
import { CHECKSUM_LINE_PREFIX, MARKERS } from "../../../../src/adapters/claude-code/host.ts";
import { isTmbFile, roleFileLimits, roleFileText, tmbToolNames, type ToolServerInstall } from "../../../../src/adapters/claude-code/role-files.ts";
import { type Permission, PERMISSIONS, defaultPermissions, SKILLS, type SubagentRole, SUBAGENT_ROLES, toolsOutOfReach, withRoleModels } from "../../../../src/engine/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const FIXTURE: SubagentRole = {
  name: "fixture-worker",
  description: "Implements one spec: a test role, with a colon",
  prompt: "# You are the fixture worker\n\nDo the task.\n",
  capabilities: ["read-files", "edit-files", "run-commands"],
  model: "sonnet",
  effort: "high",
};
const PLAIN: SubagentRole = { name: "plain", description: "No model or effort", prompt: "Plain prompt.", capabilities: ["read-files"] };
const BINARY = [path.join(tmpdir(), "tmb bin", "tmb")];

let project: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-roles-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** The deny list in an agent file's frontmatter, one name per item; none when the file has no deny list. */
function deniedIn(agentFileText: string): string[] {
  const frontmatter = agentFileText.split(/^---$/m)[1]!;
  expect(frontmatter).not.toMatch(/^tools:/m);
  const line = /^disallowedTools: (.*)$/m.exec(frontmatter);
  return line ? (JSON.parse(line[1]!) as string).split(", ") : [];
}

/** The text with its checksum line taken out, as a build before checksums wrote it. */
function withoutChecksum(text: string): string {
  return text.split("\n").filter((line) => !line.startsWith(CHECKSUM_LINE_PREFIX)).join("\n");
}

/** A hand edit to a file of tmb's: a line added to its prompt. */
function editByHand(file: string): string {
  const edited = `${readFileSync(file, "utf8")}My own line.\n`;
  writeFileSync(file, edited);
  return edited;
}

function writeHumanAgent(name: string, text: string): string {
  const file = roleFiles.filePath(project, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

describe("role files", () => {
  test("write each role as a Claude Code agent file with its frontmatter and prompt, marked as tmb's", () => {
    expect(roleFiles.write(project, [FIXTURE, PLAIN])).toEqual({ written: ["fixture-worker", "plain"], current: [], notOurs: [], edited: [], removed: [], editedGone: [] });

    const text = readFileSync(roleFiles.filePath(project, "fixture-worker"), "utf8");
    expect(text).toBe(roleFileText(FIXTURE));
    const [, frontmatter, body] = text.split(/^---$/m);
    expect(frontmatter).toContain("# Written by tmb init");
    expect(frontmatter).toContain('name: "fixture-worker"');
    expect(frontmatter).toContain('description: "Implements one spec: a test role, with a colon"');
    expect(frontmatter).toContain('model: "sonnet"');
    expect(frontmatter).toContain('effort: "high"');
    expect(body!.trim()).toBe(FIXTURE.prompt.trim());

    const plain = readFileSync(roleFiles.filePath(project, "plain"), "utf8");
    expect(plain).not.toContain("model:");
    expect(plain).not.toContain("effort:");
  });

  test("the deny list holds the host tools of the capabilities the role lacks, and a role that lacks nothing has no tool list at all", () => {
    const hostTools = (text: string) => deniedIn(text).filter((name) => !name.startsWith("mcp__"));
    expect(hostTools(roleFileText(FIXTURE))).toEqual([]);
    expect(hostTools(roleFileText(PLAIN))).toEqual(["Edit", "Write", "NotebookEdit", "Bash"]);
    const holdsAll: SubagentRole = { ...FIXTURE, permissions: Object.keys(PERMISSIONS) as Permission[] };
    expect(roleFileText(holdsAll)).not.toContain("disallowedTools");
  });

  test("the worker's and the reviewer's agent files deny every tmb tool whose action the role lacks, by the project server's names", () => {
    adapter.setup(project, BINARY);
    expect(roleFiles.install(project)).toEqual({ kind: "project" });
    for (const role of ["worker", "reviewer"]) {
      const denied = deniedIn(readFileSync(roleFiles.filePath(project, role), "utf8"));
      const tmbDenied = denied.filter((name) => name.startsWith("mcp__")).sort();
      expect(tmbDenied).toEqual(toolsOutOfReach(defaultPermissions(role)).map((tool) => `mcp__tmb__${tool}`).sort());
    }
    const worker = deniedIn(readFileSync(roleFiles.filePath(project, "worker"), "utf8"));
    for (const kept of ["task_brief", "task_close", "code_graph_map", "code_graph_find", "code_graph_symbol", "code_graph_scope", "code_graph_concept_list", "code_graph_area_list"]) {
      expect(worker).not.toContain(`mcp__tmb__${kept}`);
    }
    expect(worker).toContain("mcp__tmb__task_start");
    expect(worker).toContain("mcp__tmb__feature_review");
    const reviewer = deniedIn(readFileSync(roleFiles.filePath(project, "reviewer"), "utf8"));
    for (const kept of ["feature_review", "task_review", "feature_brief", "task_brief", "code_graph_scope"]) expect(reviewer).not.toContain(`mcp__tmb__${kept}`);
    expect(reviewer).toContain("mcp__tmb__task_close");
    expect(reviewer).toContain("mcp__tmb__task_start");
  });

  test("a role's own permissions decide its tmb tools: a granted permission keeps its tool, and an input-dependent tool stays for any permission it can need", () => {
    const worker = SUBAGENT_ROLES[0]!;
    const plain = deniedIn(roleFileText(worker, { hostWorktree: true, toolServer: { kind: "project" } }));
    expect(plain).toContain("mcp__tmb__settings_set");
    expect(plain).toContain("mcp__tmb__settings_answer");
    expect(plain).toContain("mcp__tmb__task_start");
    const granted: SubagentRole = { ...worker, permissions: [...defaultPermissions("worker"), "settings.branching-strategy", "task.start"] };
    const text = deniedIn(roleFileText(granted, { hostWorktree: true, toolServer: { kind: "project" } }));
    expect(text).not.toContain("mcp__tmb__settings_set");
    // settings_answer sets no review mode, so settings.review-mode does not reach it.
    expect(text).toContain("mcp__tmb__settings_answer");
    const settable: SubagentRole = { ...worker, permissions: [...defaultPermissions("worker"), "settings.set"] };
    expect(deniedIn(roleFileText(settable, { hostWorktree: true, toolServer: { kind: "project" } }))).not.toContain("mcp__tmb__settings_answer");
    expect(text).not.toContain("mcp__tmb__task_start");
    const revoked: SubagentRole = { ...worker, permissions: [...defaultPermissions("worker")].filter((action) => action !== "task.close") };
    expect(deniedIn(roleFileText(revoked, { hostWorktree: true, toolServer: { kind: "project" } }))).toContain("mcp__tmb__task_close");
  });

  test("denied tmb tools are named as the server is installed: the project server, a plugin, or both forms when not known", () => {
    const reviewer = SUBAGENT_ROLES[1]!;
    const tmbDenied = (toolServer: ToolServerInstall) => deniedIn(roleFileText(reviewer, { hostWorktree: true, toolServer })).filter((name) => name.startsWith("mcp__"));
    const out = toolsOutOfReach(defaultPermissions("reviewer"));
    expect(tmbDenied({ kind: "project" })).toEqual(out.map((tool) => `mcp__tmb__${tool}`));
    expect(tmbDenied({ kind: "plugin", plugin: "tmbeval" })).toEqual(out.map((tool) => `mcp__plugin_tmbeval_tmb__${tool}`));
    expect(tmbDenied({ kind: "unknown" })).toEqual(out.flatMap((tool) => [`mcp__tmb__${tool}`, `mcp__plugin_tmbeval_tmb__${tool}`]));
    expect(tmbToolNames("task_close", { kind: "plugin", plugin: "other" })).toEqual(["mcp__plugin_other_tmb__task_close"]);
  });

  test("the writer names the project server's tools once .mcp.json registers tmb's server, and both forms before or when it cannot read the file", () => {
    expect(roleFiles.install(project)).toEqual({ kind: "unknown" });
    roleFiles.write(project, [PLAIN]);
    expect(deniedIn(readFileSync(roleFiles.filePath(project, "plain"), "utf8"))).toContain("mcp__plugin_tmbeval_tmb__task_close");
    writeFileSync(path.join(project, ".mcp.json"), JSON.stringify({ mcpServers: { tmb: { command: "tmb", args: ["mcp", "--host", "claude-code"] } } }));
    expect(roleFiles.install(project)).toEqual({ kind: "project" });
    roleFiles.write(project, [PLAIN]);
    const denied = deniedIn(readFileSync(roleFiles.filePath(project, "plain"), "utf8"));
    expect(denied).toContain("mcp__tmb__task_close");
    expect(denied.some((name) => name.startsWith("mcp__plugin_"))).toBe(false);
    writeFileSync(path.join(project, ".mcp.json"), "{ not json");
    expect(roleFiles.install(project)).toEqual({ kind: "unknown" });
  });

  test("a second write changes nothing, and a changed role rewrites tmb's own file", () => {
    roleFiles.write(project, [FIXTURE]);
    expect(roleFiles.write(project, [FIXTURE])).toEqual({ written: [], current: ["fixture-worker"], notOurs: [], edited: [], removed: [], editedGone: [] });

    const changed = { ...FIXTURE, model: "opus" };
    expect(roleFiles.write(project, [changed]).written).toEqual(["fixture-worker"]);
    expect(readFileSync(roleFiles.filePath(project, "fixture-worker"), "utf8")).toBe(roleFileText(changed));
  });

  test("never overwrite an agent file tmb did not write", () => {
    const human = "---\nname: fixture-worker\ndescription: mine\n---\n\nThe Human's own agent.\n";
    const file = writeHumanAgent("fixture-worker", human);
    expect(roleFiles.write(project, [FIXTURE])).toEqual({ written: [], current: [], notOurs: ["fixture-worker"], edited: [], removed: [], editedGone: [] });
    expect(readFileSync(file, "utf8")).toBe(human);
  });

  test("a role this version no longer has loses its file of tmb's, and a file of the Human's stays", () => {
    const human = writeHumanAgent("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    roleFiles.write(project, [FIXTURE, PLAIN]);

    expect(roleFiles.write(project, [PLAIN])).toEqual({ written: [], current: ["plain"], notOurs: [], edited: [], removed: [roleFiles.filePath(project, "fixture-worker")], editedGone: [] });
    expect(existsSync(roleFiles.filePath(project, "fixture-worker"))).toBe(false);
    expect(existsSync(human)).toBe(true);
    expect(roleFiles.write(project, [PLAIN]).removed).toEqual([]);
  });

  test("remove deletes only tmb's files, and the folder once it is empty", () => {
    const human = writeHumanAgent("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    roleFiles.write(project, [FIXTURE, PLAIN]);

    expect(roleFiles.remove(project)).toEqual([roleFiles.filePath(project, "fixture-worker"), roleFiles.filePath(project, "plain")]);
    expect(existsSync(human)).toBe(true);
    expect(roleFiles.remove(project)).toEqual([]);

    rmSync(human);
    roleFiles.write(project, [PLAIN]);
    roleFiles.remove(project);
    expect(existsSync(roleFiles.dir(project))).toBe(false);
  });

  test("recognise a file an earlier build marked as written by tmb setup: init replaces it and remove deletes it", () => {
    mkdirSync(roleFiles.dir(project), { recursive: true });
    // An earlier build wrote no checksum line.
    const earlier = withoutChecksum(roleFileText(PLAIN)).replace("# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.", "# Written by tmb setup and deleted by tmb remove; tmb setup replaces any edit.");
    expect(earlier).not.toBe(roleFileText(PLAIN));
    writeFileSync(roleFiles.filePath(project, "plain"), earlier);
    expect(roleFiles.write(project, [PLAIN])).toEqual({ written: ["plain"], current: [], notOurs: [], edited: [], removed: [], editedGone: [] });
    expect(readFileSync(roleFiles.filePath(project, "plain"), "utf8")).toBe(roleFileText(PLAIN));
    writeFileSync(roleFiles.filePath(project, "plain"), earlier);
    roleFiles.remove(project);
    expect(existsSync(roleFiles.dir(project))).toBe(false);
  });

  test("each role file carries a sha256 checksum line right after the marker, of its whole text without that line", () => {
    const lines = roleFileText(FIXTURE).split("\n");
    expect(lines[0]).toBe("---");
    expect(lines[1]).toStartWith("# Written by tmb init");
    expect(lines[2]).toMatch(/^# checksum: sha256:[0-9a-f]{64}$/);
    const rest = [...lines.slice(0, 2), ...lines.slice(3)].join("\n");
    // The checksum covers the disallowedTools line too: it is in place before the checksum is taken.
    expect(rest).toMatch(/^disallowedTools: ".*mcp__tmb__/m);
    expect(lines[2]).toBe(`${CHECKSUM_LINE_PREFIX}sha256:${createHash("sha256").update(rest).digest("hex")}`);
    expect(roleFileText(FIXTURE)).toBe(roleFileText(FIXTURE));
  });

  test("a role file tmb wrote and the Human edited is kept by write and setUp, which says how to take tmb's back", () => {
    roleFiles.write(project, [FIXTURE]);
    const file = roleFiles.filePath(project, "fixture-worker");
    const edited = editByHand(file);

    const changed = { ...FIXTURE, model: "opus" };
    expect(roleFiles.write(project, [changed])).toEqual({ written: [], current: [], notOurs: [], edited: ["fixture-worker"], removed: [], editedGone: [] });
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(roleFiles.setUp(project, [changed])).toContain(
      `${path.join(".claude", "agents", "fixture-worker.md")} differs from what tmb wrote, so it was kept as yours; delete it and run tmb init --host <host> to take tmb's fixture-worker role back.`,
    );
    expect(readFileSync(file, "utf8")).toBe(edited);

    // Deleting it and running init --host <host> again takes tmb's back.
    rmSync(file);
    expect(roleFiles.write(project, [changed]).written).toEqual(["fixture-worker"]);
    expect(readFileSync(file, "utf8")).toBe(roleFileText(changed));
  });

  test("an edit to the checksum line itself counts as an edit", () => {
    roleFiles.write(project, [FIXTURE]);
    const file = roleFiles.filePath(project, "fixture-worker");
    writeFileSync(file, readFileSync(file, "utf8").replace(/sha256:[0-9a-f]{64}/, `sha256:${"0".repeat(64)}`));
    expect(roleFiles.write(project, [FIXTURE]).edited).toEqual(["fixture-worker"]);
  });

  test("a file of tmb's under an earlier build's marker with no checksum line counts as unchanged and is replaced", () => {
    mkdirSync(roleFiles.dir(project), { recursive: true });
    const file = roleFiles.filePath(project, "fixture-worker");
    for (const marker of MARKERS.earlier) {
      writeFileSync(file, `${withoutChecksum(roleFileText(FIXTURE)).replace(MARKERS.current, marker)}An older line.\n`);
      expect(roleFiles.write(project, [FIXTURE])).toEqual({ written: ["fixture-worker"], current: [], notOurs: [], edited: [], removed: [], editedGone: [] });
      expect(readFileSync(file, "utf8")).toBe(roleFileText(FIXTURE));
      expect(roleFiles.gaps(project, [FIXTURE])).toEqual([]);
    }
  });

  test("a file under this build's marker whose checksum line was deleted along with an edit is kept as edited and named as a conflict", () => {
    roleFiles.write(project, [FIXTURE]);
    const file = roleFiles.filePath(project, "fixture-worker");
    const edited = `${withoutChecksum(readFileSync(file, "utf8"))}My own line.\n`;
    writeFileSync(file, edited);
    expect(roleFiles.write(project, [FIXTURE])).toEqual({ written: [], current: [], notOurs: [], edited: ["fixture-worker"], removed: [], editedGone: [] });
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(roleFiles.conflicts(project, [FIXTURE])).toEqual([{ file: ".claude/agents/fixture-worker.md", shipped: true }]);
  });

  test("a line inserted right after the marker, which moves the checksum line down, is kept as edited and named as a conflict", () => {
    roleFiles.write(project, [FIXTURE]);
    const file = roleFiles.filePath(project, "fixture-worker");
    const edited = readFileSync(file, "utf8").replace(`${MARKERS.current}\n`, `${MARKERS.current}\n# my own note\n`);
    writeFileSync(file, edited);
    expect(roleFiles.write(project, [FIXTURE])).toEqual({ written: [], current: [], notOurs: [], edited: ["fixture-worker"], removed: [], editedGone: [] });
    expect(readFileSync(file, "utf8")).toBe(edited);
    expect(roleFiles.conflicts(project, [FIXTURE])).toEqual([{ file: ".claude/agents/fixture-worker.md", shipped: true }]);
  });

  test("an untouched file tmb wrote is still current", () => {
    roleFiles.write(project, [FIXTURE]);
    expect(roleFiles.write(project, [FIXTURE])).toEqual({ written: [], current: ["fixture-worker"], notOurs: [], edited: [], removed: [], editedGone: [] });
    expect(roleFiles.conflicts(project, [FIXTURE])).toEqual([]);
  });

  test("a role this version no longer has keeps its file when the Human edited it, and loses it when not", () => {
    roleFiles.write(project, [FIXTURE, PLAIN]);
    const fixture = roleFiles.filePath(project, "fixture-worker");
    const plain = roleFiles.filePath(project, "plain");
    const edited = editByHand(fixture);

    expect(roleFiles.write(project, [])).toEqual({ written: [], current: [], notOurs: [], edited: [], removed: [plain], editedGone: [fixture] });
    expect(readFileSync(fixture, "utf8")).toBe(edited);
    expect(existsSync(plain)).toBe(false);
    expect(roleFiles.setUp(project, [])).toEqual([
      `${path.join(".claude", "agents", "fixture-worker.md")} differs from what tmb wrote, so it was kept as yours; this version no longer has that role, so delete the file once you no longer want it.`,
    ]);
    expect(readFileSync(fixture, "utf8")).toBe(edited);
  });

  test("the marker says tmb init keeps edits; a file under either earlier marker, edited or not, still counts as tmb's (trustmybot/tmb#461)", () => {
    expect(MARKERS.current).toBe("# Written by tmb init and deleted by tmb remove; tmb init keeps your edits.");
    expect(roleFileText(PLAIN).split("\n")[1]).toBe(MARKERS.current);
    expect(MARKERS.earlier).toEqual([
      "# Written by tmb init and deleted by tmb remove; tmb init replaces any edit.",
      "# Written by tmb setup and deleted by tmb remove; tmb setup replaces any edit.",
    ]);
    mkdirSync(roleFiles.dir(project), { recursive: true });
    const file = roleFiles.filePath(project, "plain");
    for (const marker of MARKERS.earlier) {
      // A file the previous build wrote, with its checksum over the earlier marker.
      const lines = withoutChecksum(roleFileText(PLAIN)).replace(MARKERS.current, marker).split("\n");
      const rest = lines.join("\n");
      lines.splice(2, 0, `${CHECKSUM_LINE_PREFIX}sha256:${createHash("sha256").update(rest).digest("hex")}`);
      writeFileSync(file, lines.join("\n"));
      expect(isTmbFile(file)).toBe(true);
      expect(roleFiles.write(project, [PLAIN]).written).toEqual(["plain"]);
      expect(readFileSync(file, "utf8")).toBe(roleFileText(PLAIN));

      writeFileSync(file, `${lines.join("\n")}My own line.\n`);
      expect(roleFiles.write(project, [PLAIN]).edited).toEqual(["plain"]);
      expect(roleFiles.conflicts(project, [PLAIN])).toEqual([{ file: ".claude/agents/plain.md", shipped: true }]);
    }
  });

  test("deleting tmb's marker line makes a file the Human's: write leaves it, it is no conflict, and remove keeps it", () => {
    roleFiles.write(project, [PLAIN]);
    const file = roleFiles.filePath(project, "plain");
    editByHand(file);
    expect(roleFiles.conflicts(project, [PLAIN])).toHaveLength(1);

    const settled = readFileSync(file, "utf8").replace(`${MARKERS.current}\n`, "");
    writeFileSync(file, settled);
    expect(isTmbFile(file)).toBe(false);
    expect(roleFiles.write(project, [PLAIN])).toEqual({ written: [], current: [], notOurs: ["plain"], edited: [], removed: [], editedGone: [] });
    expect(roleFiles.conflicts(project, [PLAIN])).toEqual([]);
    expect(roleFiles.remove(project)).toEqual([]);
    expect(readFileSync(file, "utf8")).toBe(settled);
  });

  test("conflicts names each edited file of tmb's, with whether this version still ships it, and no unchanged or foreign file", () => {
    writeHumanAgent("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    roleFiles.write(project, [FIXTURE, PLAIN]);
    expect(roleFiles.conflicts(project, [FIXTURE, PLAIN])).toEqual([]);
    editByHand(roleFiles.filePath(project, "fixture-worker"));
    editByHand(roleFiles.filePath(project, "plain"));
    expect(roleFiles.conflicts(project, [FIXTURE])).toEqual([
      { file: ".claude/agents/fixture-worker.md", shipped: true },
      { file: ".claude/agents/plain.md", shipped: false },
    ]);
  });

  test("doctor names an edited file as kept as the Human's, and tmb remove still deletes it", () => {
    roleFiles.write(project, [FIXTURE, PLAIN]);
    editByHand(roleFiles.filePath(project, "fixture-worker"));
    editByHand(roleFiles.filePath(project, "plain"));
    expect(roleFiles.gaps(project, [FIXTURE])).toEqual([
      `${path.join(".claude", "agents", "fixture-worker.md")} differs from what tmb wrote and is kept as yours; delete it and run tmb init --host <host> to take tmb's back`,
      `${path.join(".claude", "agents", "plain.md")} differs from what tmb wrote and is kept as yours, for a role this version no longer has`,
    ]);
    // An unchanged file that is not this version's keeps today's line.
    rmSync(roleFiles.filePath(project, "fixture-worker"));
    roleFiles.write(project, [FIXTURE]);
    expect(roleFiles.gaps(project, [{ ...FIXTURE, model: "opus" }])[0]).toBe(`${path.join(".claude", "agents", "fixture-worker.md")} is not this version's fixture-worker role`);

    expect(roleFiles.tearDown(project)).toEqual([
      `Removed tmb's role file ${path.join(".claude", "agents", "fixture-worker.md")}.`,
      `Removed tmb's role file ${path.join(".claude", "agents", "plain.md")}.`,
    ]);
    expect(existsSync(roleFiles.dir(project))).toBe(false);
  });

  test("the role header's skills, turns and cache time are written under Claude Code's own keys; an empty skill list is left out", () => {
    const headed: SubagentRole = { ...PLAIN, skills: ["tmb-a", "tmb-b"], maxTurns: 150, cacheTtl: "1h" };
    const frontmatter = roleFileText(headed).split(/^---$/m)[1]!;
    expect(frontmatter).toContain('skills: ["tmb-a","tmb-b"]');
    expect(frontmatter).toMatch(/^maxTurns: 150$/m);
    expect(frontmatter).toContain('experimental:\n  cacheTtl: "1h"\n');
    expect(roleFileLimits(headed)).toEqual([]);
    const none = roleFileText({ ...headed, skills: [] });
    expect(none).not.toContain("skills:");
    expect(roleFileText(PLAIN)).not.toMatch(/maxTurns|experimental|skills/);
  });

  test("a cache time Claude Code does not take is not written, and is reported as a limit", () => {
    const odd: SubagentRole = { ...PLAIN, cacheTtl: "30m" };
    expect(roleFileText(odd)).not.toMatch(/experimental|cacheTtl/);
    expect(roleFileLimits(odd)).toEqual(["The plain role's cache time 30m is not written: Claude Code takes 5m or 1h, so it keeps its own."]);
    expect(adapter.setup(project, BINARY, [odd])).toContain(roleFileLimits(odd)[0]!);
  });

  test("the shipped roles' files carry the header's model and effort, unless the project set its own", () => {
    const [worker, reviewer] = SUBAGENT_ROLES;
    const headerOnly = roleFileText(worker!);
    expect(headerOnly).toContain(`model: ${JSON.stringify(worker!.model)}`);
    expect(headerOnly).toContain(`effort: ${JSON.stringify(worker!.effort)}`);
    expect(headerOnly).toMatch(new RegExp(`^maxTurns: ${worker!.maxTurns}$`, "m"));
    const [, overridden] = withRoleModels(SUBAGENT_ROLES, { "claude-code": { reviewer: { model: "sonnet", effort: "high" } } }, "claude-code");
    const text = roleFileText(overridden!);
    expect(text).toContain('model: "sonnet"');
    expect(text).toContain('effort: "high"');
    expect(text).not.toContain(`model: ${JSON.stringify(reviewer!.model)}`);
  });

  test("a role on the session's pair gets inherit and no effort; a model with no effort gets no effort; a role with nothing stored keeps its header's", () => {
    const [worker, reviewer] = withRoleModels(SUBAGENT_ROLES, { "claude-code": { worker: { model: "session" }, reviewer: { model: "sonnet" } } }, "claude-code");
    const onSession = roleFileText(worker!).split(/^---$/m)[1]!;
    expect(onSession).toMatch(/^model: "inherit"$/m);
    expect(onSession).not.toMatch(/^effort:/m);
    const modelOnly = roleFileText(reviewer!).split(/^---$/m)[1]!;
    expect(modelOnly).toMatch(/^model: "sonnet"$/m);
    expect(modelOnly).not.toMatch(/^effort:/m);
    const [unset] = withRoleModels(SUBAGENT_ROLES, { "claude-code": { reviewer: { model: "session" } } }, "claude-code");
    const header = SUBAGENT_ROLES[0]!;
    expect(unset).toMatchObject({ model: header.model, effort: header.effort });
    // A role the project created has no header: with nothing stored it names no model, so it runs on the session's.
    const [created, createdOnSession] = withRoleModels([PLAIN, { ...PLAIN, name: "other" }], { "claude-code": { other: { model: "session" } } }, "claude-code");
    expect(roleFileText(created!)).not.toMatch(/^(model|effort):/m);
    expect(roleFileText(createdOnSession!)).toMatch(/^model: "inherit"$/m);
  });

  test("the shipped worker's agent file preloads the tmb-programming skill, and the reviewer's preloads the tmb-code-review skill", () => {
    adapter.setup(project, BINARY);
    const frontmatterOf = (name: string) => readFileSync(roleFiles.filePath(project, name), "utf8").split(/^---$/m)[1]!;
    expect(frontmatterOf("worker")).toMatch(/^skills: \["tmb-programming"\]$/m);
    expect(frontmatterOf("reviewer")).toMatch(/^skills: \["tmb-code-review"\]$/m);
  });

  test("refuse a role name that is not a plain file name", () => {
    expect(() => roleFiles.write(project, [{ ...PLAIN, name: "../escape" }])).toThrow(/role name/);
  });
});

describe("adapter setup and remove with roles", () => {
  test("the adapter hands over the edited role and skill files it kept as data, none once settled (trustmybot/tmb#461)", () => {
    adapter.setup(project, BINARY);
    expect(adapter.conflicts(project)).toEqual([]);
    const worker = SUBAGENT_ROLES[0]!.name;
    const skill = SKILLS[0]!.name;
    editByHand(roleFiles.filePath(project, worker));
    editByHand(skillFiles.filePath(project, skill));

    expect(adapter.setup(project, BINARY).filter((line) => line.includes("kept as yours"))).toHaveLength(2);
    expect(adapter.conflicts(project)).toEqual([
      { file: `.claude/agents/${worker}.md`, shipped: true },
      { file: `.claude/skills/${skill}/SKILL.md`, shipped: true },
    ]);
    rmSync(roleFiles.filePath(project, worker));
    rmSync(skillFiles.filePath(project, skill));
    adapter.setup(project, BINARY);
    expect(adapter.conflicts(project)).toEqual([]);
  });

  test("setup writes the given roles, says so, and changes nothing the second time; remove deletes them", () => {
    const first = adapter.setup(project, BINARY, [FIXTURE]);
    expect(first).toContain(`Wrote the fixture-worker role to ${path.join(".claude", "agents", "fixture-worker.md")}.`);
    const text = readFileSync(roleFiles.filePath(project, "fixture-worker"), "utf8");

    const second = adapter.setup(project, BINARY, [FIXTURE]);
    expect(second.every((line) => /already|kept/.test(line))).toBe(true);
    expect(readFileSync(roleFiles.filePath(project, "fixture-worker"), "utf8")).toBe(text);

    const removed = adapter.remove(project);
    expect(removed).toContain(`Removed tmb's role file ${path.join(".claude", "agents", "fixture-worker.md")}.`);
    expect(existsSync(settingsFile.path(project))).toBe(false);
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
  });

  test("setup keeps the Human's agent file of the same name and says the role was not written", () => {
    const file = writeHumanAgent("fixture-worker", "The Human's own.\n");
    const lines = adapter.setup(project, BINARY, [FIXTURE]);
    expect(lines.some((line) => line.includes("is not tmb's"))).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("The Human's own.\n");
    adapter.remove(project);
    expect(readFileSync(file, "utf8")).toBe("The Human's own.\n");
  });

  test("setup with the engine's list writes the worker in a worktree of its own and the reviewer denied the file-editing tools", () => {
    // Claude Code cuts a subagent's worktree only from a git work tree.
    expect(spawnSync("git", ["init", "-q"], { cwd: project, timeout: 10_000 }).status).toBe(0);
    const helper = writeHumanAgent("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    adapter.setup(project, BINARY);
    expect(readdirSync(roleFiles.dir(project)).sort()).toEqual(["helper.md", "reviewer.md", "worker.md"]);

    const worker = readFileSync(roleFiles.filePath(project, "worker"), "utf8");
    const reviewer = readFileSync(roleFiles.filePath(project, "reviewer"), "utf8");
    expect(worker).toContain('name: "worker"');
    expect(reviewer).toContain('name: "reviewer"');
    expect(worker).toContain("# You are a worker");
    expect(reviewer).toContain("# You are the reviewer");

    const hostTools = (text: string) => deniedIn(text).filter((name) => !name.startsWith("mcp__"));
    expect(hostTools(worker)).toEqual([]);
    expect(hostTools(reviewer)).toEqual(["Edit", "Write", "NotebookEdit"]);
    expect(worker).toMatch(/^isolation: "worktree"$/m);
    expect(reviewer).not.toContain("isolation");

    expect(adapter.setup(project, BINARY).filter((line) => !/already|kept/.test(line))).toEqual([]);
    expect(readFileSync(roleFiles.filePath(project, "worker"), "utf8")).toBe(worker);
    expect(readFileSync(roleFiles.filePath(project, "reviewer"), "utf8")).toBe(reviewer);

    expect(adapter.remove(project)).toEqual(
      expect.arrayContaining([
        `Removed tmb's role file ${path.join(".claude", "agents", "reviewer.md")}.`,
        `Removed tmb's role file ${path.join(".claude", "agents", "worker.md")}.`,
      ]),
    );
    expect(readdirSync(roleFiles.dir(project))).toEqual(["helper.md"]);
    expect(readFileSync(helper, "utf8")).toBe("---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
  });

  test("in a workspace folder that is no git work tree the worker starts without the host's worktree, and doctor finds no gap (trustmybot/tmb#463)", () => {
    adapter.setup(project, BINARY);
    const worker = readFileSync(roleFiles.filePath(project, "worker"), "utf8");
    expect(worker).toContain('name: "worker"');
    expect(worker).not.toContain("isolation");
    expect(adapter.wiringGaps!(project, BINARY).filter((gap) => gap.includes("role"))).toEqual([]);

    // Once the folder is a git work tree, the worker's file asks for the host's worktree again.
    expect(spawnSync("git", ["init", "-q"], { cwd: project, timeout: 10_000 }).status).toBe(0);
    expect(adapter.wiringGaps!(project, BINARY)).toContain(`${path.join(".claude", "agents", "worker.md")} is not this version's worker role`);
    adapter.setup(project, BINARY);
    expect(readFileSync(roleFiles.filePath(project, "worker"), "utf8")).toMatch(/^isolation: "worktree"$/m);
  });
});
