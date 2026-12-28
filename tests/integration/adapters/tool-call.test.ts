// tool_call: a planner's session on a local model reaches every tool its role may use by exact name,
// with the answers and refusals of a direct call (trustmybot/tmb#1123). No model runs.
import { afterAll, afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool } from "@modelcontextprotocol/server";
import { adapterById } from "../../../src/adapters/index.ts";
import { adapter as codex } from "../../../src/adapters/codex/index.ts";
import { defaultPermissions, localRoleTools, localSessionEnvironment, toolsByToolCall, toolsOutOfReach } from "../../../src/engine/index.ts";
import type { Store } from "../../../src/engine/record/index.ts";
import { TOOL_ANSWER_CAP } from "../../../src/engine/tools/index.ts";
import { listTools, ToolSession } from "../../../src/engine/tools/server.ts";
import { formClient, modernClient, PROTOCOLS } from "../../lib/form-client.ts";
import { severalLogins } from "../../lib/setup-questions.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";
import { readSessionId } from "../../lib/session-meta.ts";
import { CLI, tmbProcesses } from "../../lib/tmb-processes.ts";

setDefaultTimeout(30_000);

const LOCAL = { server: "http://127.0.0.1:9", model: "gpt-oss:20b" };
const HOSTS = ["claude-code", "codex"] as const;
type Kind = "planner" | "worker" | "hosted";

const processes = tmbProcesses("tmb-by-name-cli-");
afterAll(() => processes.cleanup());

let project: string;
let store: Store;
const sessions: ToolSession[] = [];

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-by-name-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  for (const session of sessions.splice(0)) session.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

function toolSession(host: string, kind: Kind = "planner", namesInToolCall = false): ToolSession {
  const none = undefined;
  const start = kind === "worker" ? { id: "start-1", model: LOCAL.model } : none;
  const session = new ToolSession(project, host, false, none, none, none, none, none, none, codex.recommendModels, none, null, none, none, readSessionId, none, none, none, none, none, none, kind === "planner" ? LOCAL : none, none, start, none, none, none, none, none, codex.askInForms, namesInToolCall);
  sessions.push(session);
  return session;
}

const textOf = (answer: { content: unknown[] }) => (answer.content[0] as { text: string }).text;
const refusalOf = async (session: ToolSession, args: Record<string, unknown>) => {
  const answer = await session.call("tool_call", args);
  expect(answer.isError).toBe(true);
  return textOf(answer);
};
const shown = ({ name, description, inputSchema }: Tool) => ({ name, description, inputSchema });

describe.each(HOSTS)("tool_call in a local planner's session on %s", (host) => {
  test("answers a name alone with the tool's description and input schema as tools/list gives them, whole", async () => {
    const session = toolSession(host);
    const listed = session.tools().filter((tool) => tool.name !== "tool_call");
    for (const tool of listed) {
      const text = textOf(await session.call("tool_call", { name: tool.name, role: "planner" }));
      expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(shown(tool))));
      expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    }
  });

  test("runs a tool outside the fixed list with the answer of a direct call, the role on either input", async () => {
    const session = toolSession(host);
    expect(localRoleTools("planner", true)).not.toContain("team_role_list");
    const direct = await session.call("team_role_list", { role: "planner" });
    expect(direct.isError).toBeUndefined();
    expect(await session.call("tool_call", { name: "team_role_list", input: {}, role: "planner" })).toEqual(direct);
    expect(await session.call("tool_call", { name: "team_role_list", input: { role: "planner" } })).toEqual(direct);
  });

  test("records a write as the inner tool's, in the call's session and role", async () => {
    const session = toolSession(host);
    const answer = await session.call("tool_call", { name: "issue_create", input: { title: "By name" }, role: "planner" }, { sessionId: "s-1" });
    const issue = store.getIssue((JSON.parse(textOf(answer)) as { id: string }).id)!;
    expect(issue.createdBy).toEqual({ kind: "agent", role: "planner", host, session: store.sessionOf(host, "s-1")!.id });
  });

  test("cuts an answer over the cap as a direct call does", async () => {
    const session = toolSession(host);
    const { id } = JSON.parse(textOf(await session.call("issue_create", { title: "Long", body: "word ".repeat(9_000) }))) as { id: string };
    const direct = await session.call("issue_get", { id });
    expect(textOf(direct)).toContain("answer_cut");
    expect(await session.call("tool_call", { name: "issue_get", input: { id } })).toEqual(direct);
  });

  test("refuses what the role may not do, and a bad input or role, in the words of a direct call", async () => {
    const session = toolSession(host);
    const calls: [string, Record<string, unknown>][] = [
      ["feature_review", { feature: "feat/x", verdict: "pass", role: "planner" }],
      ["team_role_list", { role: "worker" }],
      ["team_role_list", { nonsense: 1 }],
      ["team_role_list", { role: "human" }],
      ["task_history", {}],
    ];
    for (const [name, input] of calls) expect(await session.call("tool_call", { name, input, role: "planner" })).toEqual(await session.call(name, { role: "planner", ...input }));
    store.recordRoleChange({ kind: "human" }, { role: "planner", permission: "team.role_create", change: "revoke" });
    const role = { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] };
    const refused = await session.call("team_role_create", { ...role, role: "planner" });
    expect(textOf(refused)).toContain("team.role_create");
    expect(await session.call("tool_call", { name: "team_role_create", input: role, role: "planner" })).toEqual(refused);
    expect(store.listRoles()).toEqual([]);
  });

  test("takes a former name as a direct call does, for the definition and the run", async () => {
    const session = toolSession(host);
    const input = { for_role: "worker", permission: "task.abandon", change: "revoke" };
    expect(JSON.parse(textOf(await session.call("tool_call", { name: "team_role_change" }))).name).toBe("team_role_permission_set");
    expect(await session.call("tool_call", { name: "team_role_change", input })).toEqual(await session.call("team_role_change", input));
  });

  test("refuses an unknown name with the nearest ones, itself, and an input that is no object", async () => {
    const session = toolSession(host);
    expect(await refusalOf(session, { name: "task_lst" })).toBe("no tool is named task_lst; the nearest names are task_list");
    expect(await refusalOf(session, { name: "mcp__tmb__code_search", input: {} })).toBe("no tool is named mcp__tmb__code_search; the nearest names are code_search");
    expect((await refusalOf(session, { name: "zzzz" })).split(", ")).toHaveLength(3);
    for (const more of [{}, { input: { name: "task_list", input: {} } }]) expect(await refusalOf(session, { name: "tool_call", ...more })).toContain("cannot call itself");
    expect(await refusalOf(session, { name: "task_list", input: "{}" })).toContain("input must be an object");
    expect(await refusalOf(session, {})).toContain("tool_call needs name");
  });

  test("names the tools the role may use and does not start with, which follow the role's permissions", () => {
    const names = toolsByToolCall(project, true);
    const loaded = localRoleTools("planner", true)!;
    const outOfReach = toolsOutOfReach(defaultPermissions("planner"));
    const listed = toolSession(host).tools().map((tool) => tool.name);
    expect(names).toEqual(listed.filter((name) => !loaded.includes(name) && !outOfReach.includes(name)));
    expect(names).toContain("team_role_create");
    store.recordRoleChange({ kind: "human" }, { role: "planner", permission: "team.role_create", change: "revoke" });
    expect(toolsByToolCall(project)).not.toContain("team_role_create");
  });
});

describe.each(PROTOCOLS)("a tool that asks in a form, reached by tool_call, protocol %s", (protocol) => {
  test("shows the form and completes the answer as a direct call does", async () => {
    severalLogins(store, project);
    const session = toolSession("codex");
    const decline = () => ({ action: "decline" }) as const;
    const client = await formClient(protocol, session, decline);
    try {
      const direct = await client.call("settings_questions", { ask: ["account"], role: "planner" });
      const byName = await client.call("tool_call", { name: "settings_questions", input: { ask: ["account"] }, role: "planner" });
      expect(client.forms).toHaveLength(2);
      expect(client.forms[1]).toEqual(client.forms[0]!);
      expect(byName).toEqual(direct);
      expect(byName.text).toContain("declined");
    } finally {
      await client.close();
    }
  });
});

describe("the sessions without tool_call", () => {
  test.each(["hosted", "worker"] as const)("a %s session lists what it listed before and does not know the name", async (kind) => {
    for (const host of HOSTS) {
      const session = toolSession(host, kind);
      const client = await modernClient(session);
      try {
        const { result } = await client.send("tools/list");
        expect(JSON.stringify(result!.tools)).toBe(JSON.stringify(listTools(session.listing())));
        const { error } = await client.send("tools/call", { name: "tool_call", arguments: { name: "task_list" } });
        expect(error!.message).toContain("Unknown tool: tool_call");
      } finally {
        await client.close();
      }
    }
  });
});

test("a local planner's list adds tool_call alone, whose description names the tools on a host whose instruction does not", () => {
  const plain = toolSession("claude-code").tools();
  expect(plain.slice(0, -1)).toEqual(listTools(toolSession("claude-code").listing()));
  expect(plain.at(-1)!.name).toBe("tool_call");
  expect(plain.at(-1)!.description).not.toContain("team_role_list");
  expect(toolSession("codex", "planner", true).tools().at(-1)!.description).toEndWith(` The names: ${toolsByToolCall(project, true).join(", ")}.`);
});

test("Claude Code's command gives the planner the names in its instruction, and hides none of tool_call", () => {
  const { argv } = adapterById("claude-code").interactiveCommand!({ name: "planner", ...LOCAL }, "", project, project);
  expect(argv[argv.indexOf("--append-system-prompt") + 1]).toContain(`with mcp__tmb__tool_call: ${toolsByToolCall(project).join(", ")}.`);
  expect(argv[argv.indexOf("--disallowedTools") + 1]!.split(",")).not.toContain("mcp__tmb__tool_call");
  expect(codex.namesInToolCall).toBe(true);
});

test("a local planner's own `tmb mcp` serves tool_call through the front, with the names on Codex alone, and a hosted one does not", async () => {
  const served = processes.setUpProject("true");
  for (const [host, local, named] of [["codex", true, true], ["claude-code", true, false], ["codex", false, false]] as const) {
    const client = new Client({ name: "by-name", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--host", host, "--project", served], env: { ...processes.env, ...(local ? localSessionEnvironment(LOCAL) : {}) } as Record<string, string>, stderr: "pipe" }));
    try {
      const toolCall = (await client.listTools()).tools.find(({ name }) => name === "tool_call");
      expect(toolCall !== undefined).toBe(local);
      if (!local) continue;
      expect(toolCall!.description!.includes("The names: ")).toBe(named);
      const direct = await client.callTool({ name: "team_role_list", arguments: { role: "planner" } });
      expect(await client.callTool({ name: "tool_call", arguments: { name: "team_role_list", input: {}, role: "planner" } })).toEqual(direct);
    } finally {
      await client.close();
    }
  }
});
