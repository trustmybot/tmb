// "Last activity" reaches each command that judges the open runs: run_list through `tmb mcp`, tmb
// doctor, and the planner's session start through each host's hook. Each command runs as a host runs
// it, on a made-up record and made-up host folders. Without the probe a run is "unknown", never "quiet".
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { openProjectStore } from "../../../src/engine/index.ts";
import { writeSettings } from "../../lib/config.ts";
import { signedOutGh } from "../../lib/fake-gh.ts";
import { commitFiles } from "../../lib/project.ts";
import { callAnswer, connect, env, newGitProject, openScratch, removeScratch, run, scratch, tmb, writeBaseBranch } from "./entry-points-harness.ts";

setDefaultTimeout(30_000);

const MINUTE = 60_000;
const THREAD = "019b4c2e-5f1a-7d30-a8e1-3c4d5e6f7a8b";
const startedAt = new Date(Date.now() - 200 * MINUTE);
/** When each host last saw its subagent write. */
const lastActive = { "claude-code": new Date(Date.now() - 95 * MINUTE), codex: new Date(Date.now() - 80 * MINUTE) };

const titles = { "claude-code": "Review imported records", codex: "Update search filters" };
type Host = keyof typeof titles;

let project: string;
let runs: Record<Host, { id: string; taskId: string }>;

/** A host's file under the scratch folder, last written at `at`. */
function written(at: Date, ...parts: string[]): void {
  const file = path.join(scratch, ...parts);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "not a transcript");
  utimesSync(file, at, at);
}

beforeAll(() => {
  openScratch();
  // doctor asks gh.
  env.PATH = `${signedOutGh(scratch).bin}${path.delimiter}${env.PATH}`;
  env.CLAUDE_CONFIG_DIR = path.join(scratch, "claude-home");
  env.CODEX_HOME = path.join(scratch, "codex-home");
  written(lastActive["claude-code"], "claude-home", "projects", "-work-app", "s-claude-code", "subagents", "agent-a1.jsonl");
  written(lastActive.codex, "codex-home", "sessions", "2026", "12", "01", `rollout-2026-12-01T09-00-00-${THREAD}.jsonl`);

  project = newGitProject();
  commitFiles(project, { "README.md": "a project\n" });
  tmb(["init", "--host", "claude-code"], project);
  // Nothing is left from init and every setting is set, so the session start has room for both runs.
  const commitFolders = ["objects", "refs", "logs", "worktrees"].map((folder) => path.join(project, ".git", folder));
  writeFileSync(path.join(env.CODEX_HOME, "config.toml"), `[sandbox_workspace_write]\nwritable_roots = ${JSON.stringify(commitFolders)}\n`);
  writeBaseBranch(project);
  writeSettings(project, { checks: ["true"], sync: { enabled: false }, host_billing: { "claude-code": "subscription", codex: "subscription", antigravity: "subscription" } });
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  const { store } = opened;
  try {
    const openRun = (host: Host, agent: string) => {
      const session = store.openSession({ host, hostSessionId: `s-${host}`, role: "planner" });
      const actor = { kind: "agent", role: "planner", host, session } as const;
      const issueId = store.createIssue(actor, { title: "Project activity" });
      const taskId = store.appendTask(actor, { issueId, title: titles[host], state: "in_progress" });
      const id = store.appendRun(actor, { role: "worker", taskId, startedAt: startedAt.toISOString() });
      store.bindRunAgent(actor, id, agent);
      return { id, taskId };
    };
    runs = { "claude-code": openRun("claude-code", "a1"), codex: openRun("codex", THREAD) };
  } finally {
    store.close();
  }
});
afterAll(removeScratch);

function expectBothJudged(text: string): void {
  const quietWorkers = text.split("\n").filter(line => line.includes("worker run") && line.includes("quiet, last active "));
  expect(quietWorkers).toHaveLength(2);
  for (const host of ["claude-code", "codex"] as const) {
    const timestamp = lastActive[host].toISOString();
    const lines = quietWorkers.filter(line => line.includes(`quiet, last active ${timestamp}`));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(titles[host]);
    expect(lines[0]).not.toContain(runs[host].taskId);
    expect(text).not.toContain(runs[host].id);
  }
}

describe("the hosts' last activity reaches", () => {
  test("run_list through tmb mcp", async () => {
    const client = await connect(project);
    try {
      const listed = await callAnswer(client, "run_list", { state: "stale" });
      for (const host of ["claude-code", "codex"] as const) {
        expect(listed.runs.find((view) => view.id === runs[host].id)?.stall).toMatchObject({ judgment: "quiet", lastActiveAt: lastActive[host].toISOString() });
      }
    } finally {
      await client.close();
    }
  });

  test("tmb doctor", () => {
    expectBothJudged(run(["doctor"], project).stdout);
  });

  for (const host of ["claude-code", "codex", "antigravity"]) {
    test(`the planner's session start on ${host}`, () => {
      const input = { hook_event_name: "SessionStart", source: "startup", cwd: project, workspacePaths: [project], session_id: `new-${host}`, conversationId: `new-${host}` };
      const started = run(["hook", "session-start", "--host", host], project, JSON.stringify(input));
      expect(started.status).toBe(0);
      const text = host === "codex" ? started.stdout : JSON.stringify(JSON.parse(started.stdout), null, 1).replaceAll("\\n", "\n");
      expectBothJudged(text);
    });
  }
});
