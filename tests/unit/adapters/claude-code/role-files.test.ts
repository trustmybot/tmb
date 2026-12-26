import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { adapter, roleFiles, settingsFile, skillFiles } from "../../../../src/adapters/claude-code/index.ts";
import { CHECKSUM_LINE_PREFIX, LOCAL_RUN, MARKERS } from "../../../../src/adapters/claude-code/host.ts";
import { isTmbFile, roleCommand, roleFileLimits, roleFileText, tmbToolNames, type ToolServerInstall } from "../../../../src/adapters/claude-code/role-files.ts";
import { isKeptGap } from "../../../../src/adapters/index.ts";
import type { SubagentRole } from "../../../../src/engine/index.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";
import { openRecord } from "../../../lib/record.ts";
import { withoutChecksum } from "./checksum-fixtures.ts";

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
  });

  test("the worker's and the reviewer's agent files deny every tmb tool whose action the role lacks, by the project server's names", () => {
    adapter.setup(project, BINARY);
    expect(roleFiles.install(project)).toEqual({ kind: "project" });
    for (const role of ["worker", "reviewer"]) {
      const tmbDenied = deniedIn(readFileSync(roleFiles.filePath(project, role), "utf8")).filter((name) => name.startsWith("mcp__"));
      expect(tmbDenied.length).toBeGreaterThan(0);
      for (const name of tmbDenied) expect(name).toStartWith("mcp__tmb__");
    }
    const worker = deniedIn(readFileSync(roleFiles.filePath(project, "worker"), "utf8"));
    for (const kept of ["task_brief", "task_close", "code_graph_map", "code_graph_find", "code_graph_symbol", "code_graph_scope", "code_graph_concept_list", "code_graph_area_list"]) {
      expect(worker).not.toContain(`mcp__tmb__${kept}`);
    }
    expect(worker).toContain("mcp__tmb__task_start");
    expect(worker).toContain("mcp__tmb__feature_review");
    const reviewer = deniedIn(readFileSync(roleFiles.filePath(project, "reviewer"), "utf8"));
    for (const kept of ["feature_review", "feature_brief", "task_brief", "code_graph_scope"]) expect(reviewer).not.toContain(`mcp__tmb__${kept}`);
    expect(reviewer).toContain("mcp__tmb__task_close");
    expect(reviewer).toContain("mcp__tmb__task_start");
  });

  test("a role's own permissions decide its tmb tools: a granted permission keeps its tool, and an input-dependent tool stays for any permission it can need", () => {
    const worker: SubagentRole = { ...PLAIN, name: "helper", permissions: ["task.close"] };
    const plain = deniedIn(roleFileText(worker, { hostWorktree: true, toolServer: { kind: "project" } }));
    expect(plain).toContain("mcp__tmb__settings_set");
    expect(plain).toContain("mcp__tmb__settings_answer");
    expect(plain).toContain("mcp__tmb__task_start");
    const granted: SubagentRole = { ...worker, permissions: ["task.close", "settings.set", "task.start"] };
    const text = deniedIn(roleFileText(granted, { hostWorktree: true, toolServer: { kind: "project" } }));
    const settable: SubagentRole = { ...worker, permissions: ["task.close", "settings.set"] };
    expect(deniedIn(roleFileText(settable, { hostWorktree: true, toolServer: { kind: "project" } }))).not.toContain("mcp__tmb__settings_answer");
    expect(text).not.toContain("mcp__tmb__task_start");
    expect(plain).not.toContain("mcp__tmb__task_close");
    const revoked: SubagentRole = { ...worker, permissions: [] };
    expect(deniedIn(roleFileText(revoked, { hostWorktree: true, toolServer: { kind: "project" } }))).toContain("mcp__tmb__task_close");
  });

  test("denied tmb tools are named as the server is installed: the project server, a plugin, or both forms when not known", () => {
    const reviewer: SubagentRole = { ...PLAIN, permissions: ["review.record"] };
    const tmbDenied = (toolServer: ToolServerInstall) => deniedIn(roleFileText(reviewer, { hostWorktree: true, toolServer })).filter((name) => name.startsWith("mcp__"));
    const projectNames = tmbDenied({ kind: "project" });
    expect(projectNames).toContain("mcp__tmb__task_close");
    for (const name of projectNames) expect(name).toStartWith("mcp__tmb__");
    const out = projectNames.map((name) => name.slice("mcp__tmb__".length));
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
      `${path.join(".claude", "agents", "fixture-worker.md")} differs from what tmb wrote and is kept as yours; tmb leaves it alone`,
      `${path.join(".claude", "agents", "plain.md")} differs from what tmb wrote and is kept as yours, for a role this version no longer has; tmb leaves it alone`,
    ]);
    expect(roleFiles.gaps(project, [FIXTURE]).every(isKeptGap)).toBe(true);
    // An unchanged file that is not this version's keeps today's line.
    rmSync(roleFiles.filePath(project, "fixture-worker"));
    roleFiles.write(project, [FIXTURE]);
    expect(roleFiles.gaps(project, [{ ...FIXTURE, model: "opus" }])[0]).toBe(`${path.join(".claude", "agents", "fixture-worker.md")} is not this version's fixture-worker role`);
    expect(isKeptGap(roleFiles.gaps(project, [{ ...FIXTURE, model: "opus" }])[0]!)).toBe(false);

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


  test("a role on the session's pair gets inherit and no effort; a model with no effort gets no effort; a role that names no model gets neither", () => {
    const onSession = roleFileText({ ...PLAIN, model: "session" }).split(/^---$/m)[1]!;
    expect(onSession).toMatch(/^model: "inherit"$/m);
    expect(onSession).not.toMatch(/^effort:/m);
    const modelOnly = roleFileText({ ...PLAIN, model: "sonnet" }).split(/^---$/m)[1]!;
    expect(modelOnly).toMatch(/^model: "sonnet"$/m);
    expect(modelOnly).not.toMatch(/^effort:/m);
    expect(roleFileText(PLAIN)).not.toMatch(/^(model|effort):/m);
  });

  test("the shipped roles' files carry their header's model, effort and turns; the worker's preloads the tmb-programming skill and the reviewer's the tmb-code-review skill", () => {
    adapter.setup(project, BINARY);
    const frontmatterOf = (name: string) => readFileSync(roleFiles.filePath(project, name), "utf8").split(/^---$/m)[1]!;
    expect(frontmatterOf("worker")).toMatch(/^skills: \["tmb-programming"\]$/m);
    expect(frontmatterOf("reviewer")).toMatch(/^skills: \["tmb-code-review"\]$/m);
    for (const role of ["worker", "reviewer"]) {
      const header = Bun.YAML.parse(readFileSync(path.join(REPO_ROOT, "prompts", "roles", role, "ROLE.md"), "utf8").split(/^---$/m)[1]!) as { model: string; effort: string; "max-turns"?: number };
      expect(frontmatterOf(role)).toContain(`model: ${JSON.stringify(header.model)}`);
      expect(frontmatterOf(role)).toContain(`effort: ${JSON.stringify(header.effort)}`);
      if (header["max-turns"] !== undefined) expect(frontmatterOf(role)).toMatch(new RegExp(`^maxTurns: ${header["max-turns"]}$`, "m"));
    }
  });

  test("refuse a role name that is not a plain file name", () => {
    expect(() => roleFiles.write(project, [{ ...PLAIN, name: "../escape" }])).toThrow(/role name/);
  });
});

describe("adapter setup and remove with roles", () => {
  test("the adapter hands over the edited role and skill files it kept as data, none once settled (trustmybot/tmb#461)", () => {
    adapter.setup(project, BINARY);
    expect(adapter.conflicts(project)).toEqual([]);
    const worker = "worker";
    const skill = "tmb-planning";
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

  test("setup with the engine's list writes the worker in a worktree of its own and the reviewer and the curator denied the file-editing tools", () => {
    // Claude Code cuts a subagent's worktree only from a git work tree.
    expect(spawnSync("git", ["init", "-q"], { cwd: project, timeout: 10_000 }).status).toBe(0);
    const helper = writeHumanAgent("helper", "---\nname: helper\ndescription: mine\n---\n\nHelp.\n");
    adapter.setup(project, BINARY);
    expect(readdirSync(roleFiles.dir(project)).sort()).toEqual(["curator.md", "helper.md", "reviewer.md", "worker.md"]);

    const worker = readFileSync(roleFiles.filePath(project, "worker"), "utf8");
    const reviewer = readFileSync(roleFiles.filePath(project, "reviewer"), "utf8");
    expect(worker).toContain('name: "worker"');
    expect(reviewer).toContain('name: "reviewer"');
    expect(worker).toContain("# You are a worker");
    expect(reviewer).toContain("# You are the reviewer");

    const hostTools = (text: string) => deniedIn(text).filter((name) => !name.startsWith("mcp__"));
    expect(hostTools(worker)).toEqual([]);
    expect(hostTools(reviewer)).toEqual(["Edit", "Write", "NotebookEdit"]);
    const curator = readFileSync(roleFiles.filePath(project, "curator"), "utf8");
    expect(hostTools(curator)).toEqual(["Edit", "Write", "NotebookEdit"]);
    expect(curator).toContain("# You are the curator");
    expect(curator).toContain("tmb-code-graph-knowledge");
    expect(curator).not.toContain("isolation:");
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

  test("setup writes a created role with former skill and tool names updated, leaving the stored prompt unchanged", () => {
    const prompt = "Load tmb-codebase-upkeep, call team_role_change, and ignore my-tmb-codebase-upkeep or team_role_change_log.";
    const opened = openRecord({}, project);
    try {
      opened.store.createRole({ kind: "human" }, { name: "janitor", purpose: "Tidies code.", prompt });
    } finally {
      opened.store.close();
    }
    adapter.setup(project, BINARY);
    const written = readFileSync(roleFiles.filePath(project, "janitor"), "utf8");
    expect(written).toContain("Load tmb-code-cleanup, call team_role_permission_set, and ignore my-tmb-codebase-upkeep or team_role_change_log.");

    const reread = openRecord({}, project);
    try {
      expect(reread.store.listRoles().find((entry) => entry.name === "janitor")!.prompt).toBe(prompt);
    } finally {
      reread.store.close();
    }
  });
});

describe("roleCommand", () => {
  const WORKER = { name: "worker", model: "claude-opus-5-5", effort: "medium" } as const;
  const BASE_HEAD = ["claude", "-p", "task_id=1", "--agent", "worker", "--model", "claude-opus-5-5", "--effort", "medium"];
  const BASE_TAIL = ["--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", "--allowedTools", "Bash", "mcp__tmb"];

  function flagValue(argv: readonly string[], flag: string): string | undefined {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  }

  test("in a workspace folder in no git work tree, names the project folder, tmb's hooks alone and tmb's tool server for a role in a worktree", () => {
    adapter.setup(project, BINARY);
    const settingsPath = settingsFile.path(project);
    const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: Record<string, { matcher?: string; hooks: unknown[] }[]>; [key: string]: unknown };
    raw.env = { SECRET_TOKEN: "keep-out" };
    raw.permissions = { allow: ["Bash(ls)"] };
    raw.hooks.SessionStart!.unshift({ matcher: "startup", hooks: [{ type: "command", command: "echo human-session" }] });
    raw.hooks.PreToolUse![0]!.hooks.push({ type: "command", command: "echo human-guard" });
    raw.hooks.Notification = [{ hooks: [{ type: "command", command: "echo human-notify" }] }];
    writeFileSync(settingsPath, JSON.stringify(raw, null, 2));

    const worktree = path.join(project, ".tmb", "worktrees", "a");
    mkdirSync(worktree, { recursive: true });

    const { argv } = adapter.roleCommand(WORKER, "task_id=1", worktree, project);
    expect(argv.slice(0, BASE_HEAD.length)).toEqual(BASE_HEAD);
    expect(argv.slice(-BASE_TAIL.length)).toEqual(BASE_TAIL);
    expect(flagValue(argv, "--add-dir")).toBe(project);

    const settingsJson = flagValue(argv, "--settings");
    expect(settingsJson).toBeDefined();
    expect(settingsJson).not.toContain("SECRET_TOKEN");
    expect(settingsJson).not.toContain("human-session");
    expect(settingsJson).not.toContain("human-guard");
    expect(settingsJson).not.toContain("human-notify");
    const parsedSettings = JSON.parse(settingsJson!) as Record<string, unknown>;
    expect(Object.keys(parsedSettings)).toEqual(["hooks"]);
    const hooks = parsedSettings.hooks as Record<string, { matcher?: string; hooks: { command: string }[] }[]>;
    expect(hooks.Notification).toBeUndefined();
    expect(hooks.SessionStart).toHaveLength(2);
    expect(hooks.PreToolUse).toHaveLength(1);
    expect(hooks.PreToolUse![0]!.matcher).toBe(raw.hooks.PreToolUse![0]!.matcher);
    expect(hooks.PreToolUse![0]!.hooks).toHaveLength(1);

    const mcpJson = flagValue(argv, "--mcp-config");
    expect(mcpJson).toBeDefined();
    expect(JSON.parse(mcpJson!)).toEqual({
      mcpServers: { tmb: { command: BINARY[0], args: ["mcp", "--host", "claude-code"] } },
    });
  });

  test("in a project of one repo, for a role in the project folder, or with no projectDir, the command is unchanged", () => {
    const expected = [...BASE_HEAD, ...BASE_TAIL];
    // No projectDir given.
    expect(roleCommand(WORKER, "task_id=1").argv).toEqual(expected);

    // Workspace folder, but role runs in the project folder itself (such as a created agent).
    adapter.setup(project, BINARY);
    expect(adapter.roleCommand(WORKER, "task_id=1", project, project).argv).toEqual(expected);

    // Project of one repo: project folder is a git work tree.
    expect(spawnSync("git", ["init", "-q"], { cwd: project, timeout: 10_000 }).status).toBe(0);
    const worktree = path.join(project, ".tmb", "worktrees", "a");
    mkdirSync(worktree, { recursive: true });
    expect(adapter.roleCommand(WORKER, "task_id=1", worktree, project).argv).toEqual(expected);
  });

  test("writes no file and leaves out --settings or --mcp-config when its file is absent or cannot be read", () => {
    const worktree = path.join(project, ".tmb", "worktrees", "a");
    mkdirSync(worktree, { recursive: true });

    // Neither file exists yet.
    const empty = adapter.roleCommand(WORKER, "task_id=1", worktree, project).argv;
    expect(empty).toEqual([...BASE_HEAD, "--add-dir", project, ...BASE_TAIL]);
    expect(readdirSync(worktree)).toEqual([]);
    expect(existsSync(settingsFile.path(project))).toBe(false);
    expect(existsSync(path.join(project, ".mcp.json"))).toBe(false);

    // Both files exist but cannot be read as JSON.
    mkdirSync(path.dirname(settingsFile.path(project)), { recursive: true });
    writeFileSync(settingsFile.path(project), "{ not json");
    writeFileSync(path.join(project, ".mcp.json"), "{ not json");
    const broken = adapter.roleCommand(WORKER, "task_id=1", worktree, project).argv;
    expect(broken).toEqual([...BASE_HEAD, "--add-dir", project, ...BASE_TAIL]);
    expect(readdirSync(worktree)).toEqual([]);
    expect(readFileSync(settingsFile.path(project), "utf8")).toBe("{ not json");
    expect(readFileSync(path.join(project, ".mcp.json"), "utf8")).toBe("{ not json");
  });

  describe("on a local model server", () => {
    const SERVER = "http://127.0.0.1:11434";
    const LIST_FLAGS = new Set(["--add-dir", "--mcp-config", "--tools", "--disallowedTools", "--allowedTools"]);
    const WORKER_TOOLS = ["task_brief", "task_history", "task_close", "code_graph_find", "code_graph_symbol"];
    const REVIEWER_TOOLS = ["feature_brief", "task_history", "feature_review", "issue_get", "code_graph_find", "code_graph_symbol", "code_graph_impact"];

    function flagCount(argv: readonly string[], flag: string): number {
      return argv.filter((arg) => arg === flag).length;
    }

    /** Verifies no two variadic list flags sit adjacent in `argv` and `--allowedTools` is the last flag before any `--`. */
    function expectSafeListFlags(argv: readonly string[], lastFlag = "--allowedTools"): void {
      const stop = argv.indexOf("--");
      const beforeStop = stop === -1 ? argv : argv.slice(0, stop);
      const flags = beforeStop.filter((arg) => arg.startsWith("--") || arg === "-p");
      for (let i = 0; i < flags.length - 1; i++) {
        expect(LIST_FLAGS.has(flags[i]!) && LIST_FLAGS.has(flags[i + 1]!)).toBe(false);
      }
      expect(flags.at(-1)).toBe(lastFlag);
    }

    test("leaves a role with no server with no env and no unsetEnvPrefixes", () => {
      const cmd = roleCommand(WORKER, "task_id=1");
      expect(cmd.env).toBeUndefined();
      expect(cmd.unsetEnvPrefixes).toBeUndefined();
      expect(cmd.argv).not.toContain("--settings");
    });

    test("for a worker in a single-repo project, maps the older model name, sets the effort, limits tools and scrubs env", () => {
      expect(spawnSync("git", ["init", "-q"], { cwd: project, timeout: 10_000 }).status).toBe(0);
      adapter.setup(project, BINARY);
      const worktree = path.join(project, ".tmb", "worktrees", "a");
      mkdirSync(worktree, { recursive: true });

      const role = {
        name: "worker",
        model: "gpt-oss:20b",
        effort: "low",
        server: SERVER,
        capabilities: ["read-files", "edit-files", "run-commands"] as const,
      };
      const { argv, env, unsetEnvPrefixes } = adapter.roleCommand(role, "task_id=1", worktree, project);

      expectSafeListFlags(argv);
      expect(unsetEnvPrefixes).toEqual(["ANTHROPIC_"]);
      const workerPrompt = flagValue(argv, "-p");
      expect(workerPrompt).toBe(
        `task_id=1\n\nDo the whole task now, without asking anything except with mcp__tmb__question_ask. tmb's tools are named mcp__tmb__task_brief, mcp__tmb__task_history, mcp__tmb__task_close, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol, mcp__tmb__question_ask. On each call to a tool of tmb's, pass role "worker". You are done only when task_close says the task is closed. Leave out each optional input of a tool that you do not need.`,
      );
      expect(workerPrompt?.split("\n")[0]).toBe("task_id=1");
      expect(flagValue(argv, "--model")).toBe(LOCAL_RUN.model);
      expect(flagValue(argv, "--effort")).toBe("low");
      expect(argv).not.toContain("--add-dir");
      expect(argv).toContain("--disable-slash-commands");
      expect(argv).toContain("--strict-mcp-config");
      expect(flagValue(argv, "--tools")).toBe("Read,Edit,Write,Bash");

      expect(flagCount(argv, "--settings")).toBe(1);
      const parsedSettings = JSON.parse(flagValue(argv, "--settings")!) as Record<string, unknown>;
      const blankedEnv = Object.fromEntries(LOCAL_RUN.unsetEnv.map((name) => [name, ""]));
      expect(parsedSettings).toEqual({
        apiKeyHelper: "",
        customHeadersHelper: "",
        modelOverrides: { [LOCAL_RUN.model]: "gpt-oss:20b" },
        env: {
          ...blankedEnv,
          ANTHROPIC_BASE_URL: SERVER,
          ANTHROPIC_AUTH_TOKEN: LOCAL_RUN.authToken,
          ANTHROPIC_API_KEY: "",
          CLAUDE_CODE_AUTO_COMPACT_WINDOW: "100000",
          CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "55",
          CLAUDE_CODE_MAX_OUTPUT_TOKENS: "12000",
        },
      });

      expect(flagCount(argv, "--mcp-config")).toBe(1);
      expect(JSON.parse(flagValue(argv, "--mcp-config")!)).toEqual({
        mcpServers: { tmb: { type: "stdio", command: BINARY[0], args: ["mcp", "--host", "claude-code"], env: {} } },
      });

      const disallowed = new Set(flagValue(argv, "--disallowedTools")!.split(","));
      for (const tool of WORKER_TOOLS) expect(disallowed.has(`mcp__tmb__${tool}`)).toBe(false);
      for (const extra of ["feature_brief", "feature_review", "feature_start", "issue_get", "task_start", "code_graph_impact", "code_graph_map", "settings_set"]) {
        expect(disallowed.has(`mcp__tmb__${extra}`)).toBe(true);
      }

      expect(env).toEqual({
        ...Object.fromEntries(LOCAL_RUN.unsetEnv.map((name) => [name, undefined])),
        ANTHROPIC_BASE_URL: SERVER,
        ANTHROPIC_AUTH_TOKEN: LOCAL_RUN.authToken,
        ANTHROPIC_API_KEY: "",
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "100000",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "55",
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "12000",
      });
    });

    test("for a reviewer in a multi-repo workspace, merges hooks into one --settings, keeps one --mcp-config, omits --effort when absent, and uses reviewer tools", () => {
      adapter.setup(project, BINARY);
      const settingsPath = settingsFile.path(project);
      const raw = JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks: Record<string, { matcher?: string; hooks: unknown[] }[]>; [key: string]: unknown };
      raw.env = { SECRET_TOKEN: "keep-out" };
      raw.hooks.SessionStart!.unshift({ matcher: "startup", hooks: [{ type: "command", command: "echo human-session" }] });
      writeFileSync(settingsPath, JSON.stringify(raw, null, 2));

      const worktree = path.join(project, ".tmb", "worktrees", "review");
      mkdirSync(worktree, { recursive: true });

      const role = {
        name: "reviewer",
        model: "qwen3:32b",
        server: SERVER,
        capabilities: ["read-files", "run-commands"] as const,
      };
      const { argv } = adapter.roleCommand(role, "feature=feat/x", worktree, project);

      expectSafeListFlags(argv);
      const reviewerPrompt = flagValue(argv, "-p");
      expect(reviewerPrompt).toBe(
        `feature=feat/x\n\nDo the whole review now, without asking anything except with mcp__tmb__question_ask. tmb's tools are named mcp__tmb__feature_brief, mcp__tmb__task_history, mcp__tmb__feature_review, mcp__tmb__issue_get, mcp__tmb__code_graph_find, mcp__tmb__code_graph_symbol, mcp__tmb__code_graph_impact, mcp__tmb__question_ask. On each call to a tool of tmb's, pass role "reviewer". You are done only when feature_review has recorded your verdict. Leave out each optional input of a tool that you do not need.`,
      );
      expect(reviewerPrompt?.split("\n")[0]).toBe("feature=feat/x");
      expect(flagValue(argv, "--model")).toBe(LOCAL_RUN.model);
      expect(argv).not.toContain("--effort");
      expect(flagValue(argv, "--add-dir")).toBe(project);
      expect(flagValue(argv, "--tools")).toBe("Read,Bash");
      expect(argv).toContain("--strict-mcp-config");
      expect(argv).toContain("--disable-slash-commands");

      expect(flagCount(argv, "--settings")).toBe(1);
      const settingsRaw = flagValue(argv, "--settings")!;
      expect(settingsRaw).not.toContain("SECRET_TOKEN");
      expect(settingsRaw).not.toContain("human-session");
      const parsedSettings = JSON.parse(settingsRaw) as { apiKeyHelper?: unknown; customHeadersHelper?: unknown; hooks?: unknown; modelOverrides?: unknown; env?: unknown };
      expect(Object.keys(parsedSettings).sort()).toEqual(["apiKeyHelper", "customHeadersHelper", "env", "hooks", "modelOverrides"]);
      expect(parsedSettings.apiKeyHelper).toBe("");
      expect(parsedSettings.customHeadersHelper).toBe("");
      expect(parsedSettings.modelOverrides).toEqual({ [LOCAL_RUN.model]: "qwen3:32b" });
      expect(parsedSettings.env).toEqual({
        ...Object.fromEntries(LOCAL_RUN.unsetEnv.map((name) => [name, ""])),
        ANTHROPIC_BASE_URL: SERVER,
        ANTHROPIC_AUTH_TOKEN: LOCAL_RUN.authToken,
        ANTHROPIC_API_KEY: "",
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "100000",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "55",
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "12000",
      });

      expect(flagCount(argv, "--mcp-config")).toBe(1);
      expect(JSON.parse(flagValue(argv, "--mcp-config")!)).toEqual({
        mcpServers: { tmb: { command: BINARY[0], args: ["mcp", "--host", "claude-code"] } },
      });

      const disallowed = new Set(flagValue(argv, "--disallowedTools")!.split(","));
      for (const tool of REVIEWER_TOOLS) expect(disallowed.has(`mcp__tmb__${tool}`)).toBe(false);
      for (const extra of ["task_brief", "task_close", "task_start", "feature_start", "code_graph_map", "settings_set"]) {
        expect(disallowed.has(`mcp__tmb__${extra}`)).toBe(true);
      }
    });

    test("for a created role, keeps every tmb tool its permissions allow and passes empty --tools when it has no capabilities", () => {
      adapter.setup(project, BINARY);
      const designer = {
        name: "designer",
        model: "gpt-oss:20b",
        effort: "medium",
        server: SERVER,
        capabilities: ["read-files", "edit-files", "run-commands"] as const,
        permissions: ["record.read", "code_graph.read"] as const,
      };
      const { argv } = adapter.roleCommand(designer, "agent=designer\nDraw it.", project, project);

      expectSafeListFlags(argv);
      const designerPrompt = flagValue(argv, "-p");
      expect(designerPrompt).toBe(
        `agent=designer\nDraw it.\n\nDo the whole work now, without asking anything except with mcp__tmb__question_ask. On each call to a tool of tmb's, pass role "designer". Leave out each optional input of a tool that you do not need.`,
      );
      expect(designerPrompt?.split("\n")[0]).toBe("agent=designer");
      expect(flagValue(argv, "--model")).toBe(LOCAL_RUN.model);
      expect(flagValue(argv, "--effort")).toBe("medium");
      expect(flagValue(argv, "--tools")).toBe("Read,Edit,Write,Bash");
      expect(flagCount(argv, "--settings")).toBe(1);
      expect(flagCount(argv, "--mcp-config")).toBe(1);

      const disallowed = new Set(flagValue(argv, "--disallowedTools")!.split(","));
      // Permitted tools stay available to the created role.
      for (const allowed of ["task_brief", "issue_get", "feature_list", "code_graph_find", "code_graph_impact"]) {
        expect(disallowed.has(`mcp__tmb__${allowed}`)).toBe(false);
      }
      // Unpermitted tools are disallowed.
      for (const denied of ["task_close", "feature_start", "feature_review", "feature_waive"]) {
        expect(disallowed.has(`mcp__tmb__${denied}`)).toBe(true);
      }

      const noCaps = adapter.roleCommand({ ...designer, capabilities: [] }, "agent=designer", project, project);
      expect(flagValue(noCaps.argv, "--tools")).toBe("");
    });

    test("interactiveCommand opens interactive claude for a local planner in manual mode with tmb tools and the wired role start command allowed", () => {
      adapter.setup(project, BINARY);
      const planner = { name: "planner", model: "gpt-oss:20b", effort: "medium", server: SERVER };
      const { argv, env, unsetEnvPrefixes } = adapter.interactiveCommand!(planner, "fix the login bug", project, project);

      expectSafeListFlags(argv);
      expect(unsetEnvPrefixes).toEqual(["ANTHROPIC_"]);
      expect(argv.slice(-2)).toEqual(["--", "fix the login bug"]);
      expect(argv).not.toContain("-p");
      expect(argv).not.toContain("--agent");
      expect(argv).not.toContain("--output-format");
      expect(argv).not.toContain("--verbose");
      expect(argv).not.toContain("--disable-slash-commands");
      expect(flagValue(argv, "--permission-mode")).toBe(LOCAL_RUN.plannerPermissionMode);
      const allowedIndex = argv.indexOf("--allowedTools");
      const stopIndex = argv.indexOf("--");
      expect(allowedIndex).toBeGreaterThan(-1);
      expect(stopIndex).toBeGreaterThan(allowedIndex);
      const allowed = argv.slice(allowedIndex + 1, stopIndex);
      expect(allowed).toEqual(["mcp__tmb", `Bash('${BINARY[0]}' role start *)`]);
      expect(flagValue(argv, "--model")).toBe(LOCAL_RUN.model);
      expect(flagValue(argv, "--effort")).toBe("medium");
      expect(argv).toContain("--strict-mcp-config");
      expect(flagValue(argv, "--tools")).toBe("Read,Edit,Write,Bash,Skill");
      const appended = flagValue(argv, "--append-system-prompt");
      expect(appended).toContain('pass role "planner"');
      expect(appended).toContain("Start a worker or a reviewer only by running the startOn command of its brief with Bash in the background, then read task_brief or feature_brief when it ends.");
      expect(appended).not.toMatch(/without asking/i);
      expect(appended).toMatch(/other tools of tmb's with mcp__tmb__tool_call: (\w+, )+\w+\./);

      expect(env).toEqual({
        ...Object.fromEntries(LOCAL_RUN.unsetEnv.map((name) => [name, undefined])),
        ANTHROPIC_BASE_URL: SERVER,
        ANTHROPIC_AUTH_TOKEN: LOCAL_RUN.authToken,
        ANTHROPIC_API_KEY: "",
        CLAUDE_CODE_AUTO_COMPACT_WINDOW: "100000",
        CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "55",
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: "12000",
        CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "1",
      });

      const parsedSettings = JSON.parse(flagValue(argv, "--settings")!) as { apiKeyHelper?: unknown; customHeadersHelper?: unknown; modelOverrides?: unknown; env?: unknown };
      expect(parsedSettings).toEqual({
        modelOverrides: { [LOCAL_RUN.model]: "gpt-oss:20b" },
        apiKeyHelper: "",
        customHeadersHelper: "",
        env: {
          ...Object.fromEntries(LOCAL_RUN.unsetEnv.map((name) => [name, ""])),
          ANTHROPIC_BASE_URL: SERVER,
          ANTHROPIC_AUTH_TOKEN: LOCAL_RUN.authToken,
          ANTHROPIC_API_KEY: "",
          CLAUDE_CODE_AUTO_COMPACT_WINDOW: "100000",
          CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: "55",
          CLAUDE_CODE_MAX_OUTPUT_TOKENS: "12000",
          CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "1",
        },
      });
      expect(JSON.parse(flagValue(argv, "--mcp-config")!)).toEqual({
        mcpServers: { tmb: { command: BINARY[0], args: ["mcp", "--host", "claude-code"] } },
      });

      const disallowed = new Set(flagValue(argv, "--disallowedTools")!.split(","));
      for (const kept of ["tool_call", "issue_create", "task_start", "task_brief", "feature_brief", "code_graph_scope", "code_graph_find", "settings_get"]) {
        expect(disallowed.has(`mcp__tmb__${kept}`)).toBe(false);
      }
      for (const hidden of ["settings_set", "settings_questions", "doc", "rules_scan", "paper_scan", "skill_eval", "feedback_draft", "code_graph_map"]) {
        expect(disallowed.has(`mcp__tmb__${hidden}`)).toBe(true);
      }

      // Multi-word wired command (such as running from source) is shell-quoted word by word.
      const fromSource = [path.join(tmpdir(), "my bun", "bun"), path.join(tmpdir(), "tmb src", "cli.ts")];
      adapter.setup(project, fromSource);
      const sourceCmd = adapter.interactiveCommand!(planner, "plan it", project, project);
      const sourceAllowed = sourceCmd.argv.slice(sourceCmd.argv.indexOf("--allowedTools") + 1, sourceCmd.argv.indexOf("--"));
      expect(sourceAllowed).toEqual(["mcp__tmb", `Bash('${fromSource[0]}' '${fromSource[1]}' role start *)`]);
      expect(sourceCmd.argv.slice(-2)).toEqual(["--", "plan it"]);

      // Opening prompts stay last after `--`; a one-word prompt gets a trailing newline so Claude Code does not match it as a subcommand.
      for (const [input, expected] of [
        ["- list issues", "- list issues"],
        ["mcp", "mcp\n"],
        ["  mcp  ", "mcp\n"],
        ["mcp\n", "mcp\n"],
        ["features", "features\n"],
      ] as const) {
        const trickyCmd = adapter.interactiveCommand!(planner, input, project, project);
        expect(trickyCmd.argv.slice(-2)).toEqual(["--", expected]);
        expectSafeListFlags(trickyCmd.argv);
      }

      // With no wired tool server entry, the allowed rule falls back to the running program name.
      const unwired = adapter.interactiveCommand!(planner, "", project, undefined);
      const unwiredAllowed = unwired.argv.slice(unwired.argv.indexOf("--allowedTools") + 1);
      expect(unwiredAllowed[0]).toBe("mcp__tmb");
      expect(unwiredAllowed[1]).toMatch(/^Bash\(\S+ role start \*\)$/);
      expect(unwired.argv).not.toContain("--");

      // With no opening words and no effort, neither is passed.
      const bare = adapter.interactiveCommand!({ name: "planner", model: "gpt-oss:20b", server: SERVER }, "", project, project);
      expect(bare.argv[0]).toBe("claude");
      expect(bare.argv[1]).toBe("--model");
      expect(bare.argv).not.toContain("--effort");
      expect(bare.argv).not.toContain("--");
      expectSafeListFlags(bare.argv);
    });

    describe("scrubs every listed credential, provider and model variable for both local role and local planner", () => {
      const LISTED_SCRUBBED_NAMES = [
        "CLAUDE_CODE_ENTRYPOINT",
        "CLAUDE_CODE_OAUTH_TOKEN",
        "CLAUDE_CODE_USE_BEDROCK",
        "CLAUDE_CODE_USE_VERTEX",
        "CLAUDE_CODE_USE_FOUNDRY",
        "CLAUDE_CODE_USE_MANTLE",
        "CLAUDE_CODE_USE_ANTHROPIC_AWS",
        "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
        "CLAUDE_CODE_USE_GATEWAY",
        "ANTHROPIC_CUSTOM_HEADERS",
        "ANTHROPIC_BETAS",
        "CLAUDE_CODE_EXTRA_BODY",
        "CLAUDE_CODE_EXTRA_METADATA",
        "ANTHROPIC_UNIX_SOCKET",
        "ANTHROPIC_PROFILE",
        "ANTHROPIC_IDENTITY_TOKEN",
        "ANTHROPIC_IDENTITY_TOKEN_FILE",
        "ANTHROPIC_FEDERATION_RULE_ID",
        "ANTHROPIC_AWS_API_KEY",
        "ANTHROPIC_FOUNDRY_API_KEY",
        "ANTHROPIC_FOUNDRY_AUTH_TOKEN",
        "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
        "CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
        "CLAUDE_CODE_OAUTH_REFRESH_TOKEN",
        "CLAUDE_CODE_SESSION_ACCESS_TOKEN",
        "CLAUDE_CODE_HOST_AUTH_ENV_VAR",
        "CLAUDE_CODE_HOST_CREDS_FILE",
        "CLAUDE_CODE_HOST_GATEWAY_KEY_HELPER",
        "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
        "ANTHROPIC_MODEL",
        "ANTHROPIC_DEFAULT_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
        "ANTHROPIC_DEFAULT_FABLE_MODEL",
        "ANTHROPIC_CUSTOM_MODEL_OPTION",
        "CLAUDE_CODE_SUBAGENT_MODEL",
        "CLAUDE_CODE_SUBAGENT_MODEL_FORCE",
      ] as const;

      test.each(LISTED_SCRUBBED_NAMES)("removes %s from env and blanks it in inline --settings for local role and local planner", (name) => {
        const localWorker = adapter.roleCommand({ name: "worker", model: "gpt-oss:20b", server: SERVER, capabilities: ["read-files"] }, "task_id=1", project, project);
        const localPlanner = adapter.interactiveCommand!({ name: "planner", model: "gpt-oss:20b", server: SERVER }, "", project, project);
        for (const cmd of [localWorker, localPlanner]) {
          expect(Object.hasOwn(cmd.env ?? {}, name)).toBe(true);
          expect(cmd.env?.[name]).toBeUndefined();
          expect(cmd.unsetEnvPrefixes).toContain("ANTHROPIC_");
          const settings = JSON.parse(flagValue(cmd.argv, "--settings")!) as { apiKeyHelper?: unknown; customHeadersHelper?: unknown; env: Record<string, unknown> };
          expect(settings.apiKeyHelper).toBe("");
          expect(settings.customHeadersHelper).toBe("");
          expect(settings.env[name]).toBe("");
        }
      });
    });
  });
});
