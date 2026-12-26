// A role can call each tool its brief names where the brief was cut: its own answer's cut texts and cut advice, on a
// local model, whose command keeps a short list of tmb's tools, as on a hosted one.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { adapterById } from "../../../src/adapters/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { OPERATIONS, servedCodeGraphToolNames, toolsByToolCall, toolsOutOfReach, writeSetting } from "../../../src/engine/index.ts";
import { defaultPermissions } from "../../../src/engine/gates/index.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import { ANSWER_CUT_FIELD } from "../../../src/engine/tools/answer-cap.ts";
import { taskClose, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { allDone } from "../../lib/checklist.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { commitWork, context, FEATURE, HUMAN, PLANNER, project, spec, store, useTaskProject, WORKER } from "../../unit/engine/tools/handlers/tasks-fixtures.ts";

setDefaultTimeout(30_000);
useTaskProject();
isolateCodexHome();

const HOSTS = ["claude-code", "codex"] as const;
const ROLES = ["planner", "worker", "reviewer", "designer"] as const;
const LOCAL = { model: "gpt-oss:20b", server: "http://127.0.0.1:11434" };
const ALL_TOOLS = [...Object.keys(OPERATIONS), ...servedCodeGraphToolNames()];
const LONG = "The rule holds in each case but one. ".repeat(700);

let openTaskId: string;
beforeEach(async () => {
  codex.parts.userWide.config.put(["/opt/tmb/bin/tmb"]);
  writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner", codex: "planner" });
  const landed = taskStart(store, PLANNER, spec({ review: "deep", review_reason: LONG }), context());
  answeredQuestion(landed.id, "s1");
  commitWork(landed.worktree);
  await taskClose(store, WORKER, allDone(store, landed.id), context());
  openTaskId = taskStart(store, PLANNER, spec(), context()).id;
  answeredQuestion(openTaskId, "s2");
});

function answeredQuestion(taskId: string, hostSessionId: string): void {
  const session = store.openSession({ host: "host-a", hostSessionId, role: "worker" });
  const actor: Actor = { kind: "agent", role: "worker", host: "host-a", session };
  const run = store.appendRun(actor, { role: "worker", host: "host-a", taskId });
  store.bindRunAgent(actor, run, hostSessionId, `start-${run}`);
  const { id } = store.questions.ask(actor, { runId: run, question: "Which cases?" });
  store.endRun(actor, run, { outcome: "stopped", stopCause: "input_required" });
  store.questions.answer(PLANNER, id, LONG, "user");
}

/** The tools of tmb's that the command of a role on a local model leaves it, and those the planner reaches by tool_call. */
function localTools(host: (typeof HOSTS)[number], role: string): string[] {
  const adapter = adapterById(host);
  const run = role === "planner" ? adapter.interactiveCommand! : adapter.roleCommand;
  const { argv } = run.call(adapter, { name: role, ...LOCAL }, "start", project, project);
  const byName = role === "planner" ? toolsByToolCall(project) : [];
  if (host === "codex") {
    const enabled = argv.find((word) => word.startsWith("mcp_servers.tmb.enabled_tools="));
    return enabled === undefined ? hostedTools(role) : [...(JSON.parse(enabled.slice(enabled.indexOf("=") + 1)) as string[]), ...byName];
  }
  const denied = argv[argv.indexOf("--disallowedTools") + 1]!.split(",");
  return [...ALL_TOOLS.filter((tool) => !denied.includes(`mcp__tmb__${tool}`)), ...byName];
}

function hostedTools(role: string): string[] {
  const outOfReach = toolsOutOfReach(defaultPermissions(role));
  return ALL_TOOLS.filter((tool) => !outOfReach.includes(tool));
}

/** Every `cut` text in an answer. */
function cutTexts(value: unknown): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) => (key === "cut" && typeof inner === "string" ? [inner] : cutTexts(inner)));
}

async function cutTextsOf(host: string, role: string, local: boolean, tool: string, input: Record<string, unknown>): Promise<{ texts: string[]; advice?: string }> {
  const localSession = local && role === "planner" ? LOCAL : undefined;
  const localRoleStart = local && role !== "planner" ? { id: "start-local", model: LOCAL.model } : undefined;
  const session = new ToolSession(project, host, false, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, localSession, undefined, localRoleStart);
  try {
    const answer = await session.call(tool, { ...input, role });
    const { text } = answer.content[0] as { text: string };
    if (answer.isError) throw new Error(text);
    const shown = JSON.parse(text) as { [ANSWER_CUT_FIELD]?: string };
    return { texts: cutTexts(shown), advice: shown[ANSWER_CUT_FIELD] };
  } finally {
    session.close();
  }
}

const namedIn = (texts: readonly string[]): string[] => ALL_TOOLS.filter((tool) => texts.some((text) => new RegExp(`\\b${tool}\\b`, "u").test(text)));

describe("each tool a cut brief names is one its role can call", () => {
  for (const host of HOSTS) {
    for (const local of [true, false]) {
      test(`on ${host}, ${local ? "a local" : "a hosted"} model`, async () => {
        const uncallable: { role: string; brief: string; tool: string }[] = [];
        for (const role of ROLES) {
          const tools = local ? localTools(host, role) : hostedTools(role);
          const briefs = ([["task_brief", { id: openTaskId }], ["feature_brief", { feature: FEATURE }]] as const).filter(([brief]) => tools.includes(brief));
          expect(briefs).not.toBeEmpty();
          for (const [brief, input] of briefs) {
            const { texts, advice } = await cutTextsOf(host, role, local, brief, input);
            expect(namedIn(texts)).toContain("task_history");
            if (brief === "feature_brief") expect(namedIn([advice ?? ""])).toContain("task_history");
            uncallable.push(...namedIn([...texts, advice ?? ""]).filter((tool) => !tools.includes(tool)).map((tool) => ({ role, brief, tool })));
          }
        }
        expect(uncallable).toEqual([]);
      });
    }
  }
});
