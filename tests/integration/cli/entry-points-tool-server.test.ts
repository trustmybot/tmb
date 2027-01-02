// The tool server over stdio, as a host starts it: it answers initialize, lists and runs every
// tool, and refuses a role or an input it does not allow, and a project with no readable record.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { call, callAnswer, connect, env, human, newGitProject, openScratch, removeScratch, tmb, TOOLS, writeBaseBranch } from "./entry-points-harness.ts";
import { runningName, version } from "../../../src/engine/index.ts";
import { SRC } from "../../lib/paths.ts";

setDefaultTimeout(30_000);

beforeAll(openScratch);
afterAll(removeScratch);

describe("tool server", () => {
  test("answers initialize, lists every tool and runs each one", async () => {
    const project = newGitProject();
    tmb(["init"], project);
    writeBaseBranch(project);
    const client = await connect(project);
    try {
      const serverInfo = client.getServerVersion();
      const icons = serverInfo?.icons ?? [];
      expect(serverInfo).toEqual({ name: "tmb", version, icons });
      expect(icons.map(({ theme }) => theme)).toEqual(["light", "dark"]);
      for (const { mimeType, src, theme } of icons) {
        const dashboardMark = readFileSync(path.join(SRC, "dashboard", "web", "assets", `trustmybot-mark-${theme}.svg`));
        const prefix = "data:image/svg+xml;base64,";
        expect(mimeType).toBe("image/svg+xml");
        expect(src).toStartWith(prefix);
        expect(Buffer.from(src.slice(prefix.length), "base64")).toEqual(dashboardMark);
      }
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOLS].sort());
      for (const tool of tools) {
        expect(tool.description?.length ?? 0).toBeGreaterThan(40);
        expect(Object.keys(tool.inputSchema.properties ?? {})).toContain("role");
        expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
        expect(typeof tool.annotations?.openWorldHint).toBe("boolean");
      }
      const served = new Map(tools.map((tool) => [tool.name, tool.annotations]));
      expect(served.get("task_brief")).toEqual({ readOnlyHint: false, openWorldHint: false });
      expect(served.get("task_close")).toEqual({ readOnlyHint: false, openWorldHint: true });

      const byWorker = await call(client, "issue_create", { title: "Served issue", role: "worker" });
      expect(byWorker.isError).toBe(true);
      expect(byWorker.content[0]?.text).toContain("the worker may not record an issue (issue.create)");
      const issue = await callAnswer(client, "issue_create", { title: "Served issue", body: "From the tool server", role: "planner" });
      expect(issue.createdBy).toEqual({ kind: "agent", role: "planner", host: "test" });
      expect((await callAnswer(client, "issue_list", {})).issues.map((summary: { id: string }) => summary.id)).toEqual([issue.id]);
      const decision = await callAnswer(client, "issue_note", { issue_id: issue.id, kind: "decision", body: "Serve over stdio" });
      expect(decision.createdBy).toEqual({ kind: "agent", role: "planner", host: "test" });
      expect(await callAnswer(client, "issue_get", { id: issue.id })).toMatchObject({ newestDecision: { id: decision.id } });
      expect((await callAnswer(client, "issue_update", { id: issue.id, milestone: "Level 1" })).changed).toEqual(["milestone"]);
      expect((await callAnswer(client, "issue_search", { query: "stdio" }))[0]!.id).toBe(decision.id);
      expect((await callAnswer(client, "issue_history", { id: issue.id })).map((event) => event.type)).toEqual(["created", "updated"]);

      expect(await callAnswer(client, "run_list", { state: "ended" })).toEqual({ runs: [], total: 0 });
      expect(await callAnswer(client, "doc", { action: "list" })).toEqual([]);
      const noTask = await call(client, "task_history", { id: issue.id });
      expect(noTask.isError).toBe(true);
      expect(noTask.content[0]?.text).toContain(issue.id);
      const commit = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "start"], { cwd: project, env, timeout: 10_000 });
      expect(commit.status).toBe(0);
      const noForms = await callAnswer(client, "issue_form_list", {});
      expect(noForms.forms).toEqual([]);
      expect(noForms.note).toContain("the project has no issue forms");
      const dryRun = await callAnswer(client, "check_dry_run", { commands: ["true"] });
      expect(dryRun.passed).toBe(true);
      expect(dryRun.results.at(-1)).toMatchObject({ command: "true", status: "passed", exitCode: 0 });
      expect(dryRun.cleanupProblem).toBeUndefined();

      const refused = await call(client, "issue_create", { title: "x", role: "boss" });
      expect(refused.isError).toBe(true);
      expect(refused.content[0]?.text).toContain("the boss may not record an issue (issue.create)");
      const human = await call(client, "issue_list", { role: "human" });
      expect(human.isError).toBe(true);
      expect(human.content[0]?.text).toContain("role must be planner, worker, reviewer or a role the project created");
      const invalid = await call(client, "issue_list", { state: "done" });
      expect(invalid.isError).toBe(true);
      expect(invalid.content[0]?.text).toContain("state must be one of open, closed, all");
    } finally {
      await client.close();
    }
  });

  test.each([
    ["claude-code", "Claude"],
    ["codex", "Codex"],
    ["antigravity", "Gemini"],
  ])("a decision an agent on %s records with no attribution line is the planner's own, of the family %s", async (host, family) => {
    const project = newGitProject();
    tmb(["init"], project);
    const client = await connect(project, host);
    try {
      const issue = await callAnswer(client, "issue_create", { title: "Served issue", role: "planner" });
      const decision = await callAnswer(client, "issue_note", { issue_id: issue.id, kind: "decision", body: "Go", role: "planner" });
      expect(decision).toMatchObject({ author: `planner (${family})`, unsigned: expect.stringContaining("not the user's") });
    } finally {
      await client.close();
    }
  });

  test.each([
    ["claude-code", "gpt-oss:20b", "gpt-oss"],
    ["codex", "qwen3.8:27b", "qwen3-8"],
    ["claude-code", "hf.co/x/Llama-3:Q4", "Llama-3"],
    ["codex", "7b", "Local"],
  ])("in a local planner session on %s with %s, an unsigned note is stored with %s", async (host, model, family) => {
    const project = newGitProject();
    tmb(["init"], project);
    const client = await connect(project, host, { TMB_LOCAL_SERVER: "http://127.0.0.1:11434", TMB_LOCAL_MODEL: model });
    try {
      const issue = await callAnswer(client, "issue_create", { title: "Local issue", role: "planner" });
      const note = await callAnswer(client, "issue_note", { issue_id: issue.id, kind: "note", body: "Local note", role: "planner" });
      expect(note.author).toBe(`planner (${family})`);
    } finally {
      await client.close();
    }
  });

  test.each([
    ["claude-code", "worker", "task_id=01TESTTASK0000000000000001", "gpt-oss:20b", "gpt-oss"],
    ["codex", "reviewer", "feature=feat/local", "qwen3.8:27b", "qwen3-8"],
  ])("in a local %s %s start (%s) on %s, an unsigned note is stored with %s", async (host, role, line, model, family) => {
    const project = newGitProject();
    tmb(["init"], project);
    human(["role", "grant", role, "issue.note"], project);
    const planner = await connect(project, host);
    let issueId: string;
    try {
      issueId = (await callAnswer(planner, "issue_create", { title: "Local role issue", role: "planner" })).id;
    } finally {
      await planner.close();
    }
    const client = await connect(project, host, { TMB_START_LINE: line, TMB_START_ID: `start-${role}`, TMB_START_MODEL: model, TMB_START_LOCAL: "1" });
    try {
      const note = await callAnswer(client, "issue_note", { issue_id: issueId, kind: "note", body: "From local role", role });
      expect(note.author).toBe(`planner (${family})`);
    } finally {
      await client.close();
    }
  });

  test("tells the agent to run tmb init when the project's config file has no record beside it", async () => {
    const project = newGitProject();
    mkdirSync(path.join(project, ".tmb"));
    writeFileSync(path.join(project, ".tmb", "config.toml"), "");
    const client = await connect(project);
    try {
      const result = await call(client, "issue_list", {});
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(`${runningName()} init`);
    } finally {
      await client.close();
    }
  });

  test("names the cause when the record cannot be read", async () => {
    const project = newGitProject();
    mkdirSync(path.join(project, ".tmb"));
    writeFileSync(path.join(project, ".tmb", "trajectory.db"), "not a database, just text long enough for a header");
    const client = await connect(project);
    try {
      const result = await call(client, "issue_list", {});
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("is not a readable SQLite database");
    } finally {
      await client.close();
    }
  });
});
