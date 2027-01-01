// Antigravity for the shared adapter tests: the tool server in .agents/mcp_config.json, the hooks in tmb's
// set of .agents/hooks.json, agy's camelCase JSON on stdin, and a JSON object on stdout with exit 0, a deny
// being `{"decision":"deny","reason":...}`. A subagent's start is the main agent's PreToolUse of
// invoke_subagent; the subagent's later hooks carry only its own conversationId, so each is raised right
// after the PostToolUse of its start, which names that conversation, as agy raises them. agy has no session
// end event and raises no start failure. The inputs follow real agy 1.6.1 payloads, trimmed and made generic.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../src/adapters/antigravity/index.ts";
import type { ContractEvent, HookCall, HostHarness } from "./harness.ts";

const AGENTS = ".agents";
const HOOKS = path.join(AGENTS, "hooks.json");

/** The main agent's conversation, and the contract's one subagent's. */
const ROOT_CONVERSATION = "07f3ccfe-cc3b-4716-9723-a1f35232b80e";
const SUBAGENT_CONVERSATION = "03a43331-c922-4d29-a1fb-68fbcec0c83b";

type HookSet = Record<string, { command?: unknown; hooks?: { command?: unknown }[] }[]>;

/** The one command tmb's hook set runs for the agy hook event. */
function wiredCommand(project: string, hookEvent: string): string {
  const content = JSON.parse(readFileSync(path.join(project, HOOKS), "utf8")) as Record<string, HookSet>;
  const commands = (content.tmb?.[hookEvent] ?? []).flatMap((entry) => (entry.hooks ?? [entry]).map((hook) => hook.command));
  const wired = commands.filter((candidate): candidate is string => typeof candidate === "string");
  if (wired.length !== 1) throw new Error(`setup wired ${wired.length} tmb hooks for ${hookEvent}, not one`);
  return wired[0]!;
}

/** agy's input for a hook of the conversation `conversationId`; `cwd` is the agent's folder, the project for the main agent and a subagent alike. */
function input(project: string, hookEvent: string, conversationId: string, fields: Record<string, unknown>, cwd = project): string {
  const brain = `/home/user/.gemini/antigravity-cli/brain/${conversationId}`;
  return JSON.stringify({
    artifactDirectoryPath: brain,
    conversationId,
    cwd,
    hookEventName: hookEvent,
    lastUserInput: conversationId === ROOT_CONVERSATION ? "Start the subagent." : "",
    modelName: "gemini-helium-low",
    rootConversationId: ROOT_CONVERSATION,
    transcriptPath: `${brain}/.system_generated/logs/transcript_full.jsonl`,
    workspacePaths: [project],
    ...fields,
  });
}

/** The main agent's invoke_subagent call, with the plain `Prompt` and the agent file's name as `TypeName`. */
function spawnCall(role: string, prompt: string) {
  return { args: { Prompt: prompt, Role: role, TypeName: role }, id: "call_15652249895036747809", name: "invoke_subagent" };
}

/** What agy gives PostToolUse of a start: the new subagent's conversation as JSON after "Created the following subagent:". */
function spawnResult(project: string, conversationId: string): string {
  const named = { conversationId, logAbsoluteUri: `file:///home/user/.gemini/antigravity-cli/brain/${conversationId}/.system_generated/logs/transcript.jsonl`, workspaceUris: [`file://${project}`] };
  return `Created the following subagent:\n${JSON.stringify(named, null, 2)}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.`;
}

const quoted = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** The subagent's hook, raised after the PostToolUse of its start, which tells tmb the role its conversation runs. */
function afterStart(project: string, role: string, conversationId: string, call: HookCall): HookCall {
  const started = input(project, "PostToolUse", ROOT_CONVERSATION, { error: "", result: spawnResult(project, conversationId), stepIdx: 2, toolCall: spawnCall(role, `Run as the ${role}.`) });
  return { ...call, command: `printf '%s' ${quoted(started)} | ${wiredCommand(project, "PostToolUse")} >/dev/null && ${call.command}` };
}

/** A subagent's PreToolUse of one of tmb's tools, through call_mcp_tool, made from `cwd`. */
function tmbToolCall(project: string, conversationId: string, cwd: string, tool: string, args: Record<string, unknown>): HookCall {
  const toolCall = { args: { Arguments: args, ServerName: "tmb", ToolName: tool }, id: "call_12945239569233692921", name: "call_mcp_tool" };
  return { command: wiredCommand(project, "PreToolUse"), input: input(project, "PreToolUse", conversationId, { stepIdx: 4, toolCall }, cwd) };
}

export const antigravityHarness: HostHarness = {
  adapter,

  fakeHost(dir) {
    const folder = path.join(dir, "fake-agy");
    mkdirSync(folder, { recursive: true });
    const program = path.join(folder, "agy");
    writeFileSync(program, `#!/bin/sh
case "$1" in
  --version) echo 'agy 1.6.1' ;;
  models) printf '%s\\n' gemini-4-neon-low gemini-4-neon-medium gemini-helium-low ;;
  *) exit 9 ;;
esac
`);
    chmodSync(program, 0o755);
    return folder;
  },

  seedHumanFiles(project) {
    mkdirSync(path.join(project, AGENTS), { recursive: true });
    writeFileSync(path.join(project, AGENTS, "mcp_config.json"), JSON.stringify({ mcpServers: { mine: { command: "my-server", args: ["--x"] } } }, null, 2) + "\n");
    writeFileSync(path.join(project, HOOKS), JSON.stringify({ mine: { SessionStart: [{ type: "command", command: "echo mine" }] } }, null, 2) + "\n");
  },

  hookCall(project, event: ContractEvent) {
    switch (event.type) {
      case "session-start":
        return { command: wiredCommand(project, "SessionStart"), input: input(project, "SessionStart", ROOT_CONVERSATION, {}, event.folder), ...(event.folder === undefined ? {} : { env: { TMB_TEST: "" } }) };
      case "main-agent-prompt":
        // agy has no prompt hook; its session start carries the first prompt.
        return { command: wiredCommand(project, "SessionStart"), input: input(project, "SessionStart", ROOT_CONVERSATION, { lastUserInput: event.prompt, workspacePaths: [event.folder] }, event.folder), env: { TMB_TEST: "" } };
      case "main-agent-stop":
        return { command: wiredCommand(project, "Stop"), input: input(project, "Stop", ROOT_CONVERSATION, { continuationActive: false, error: "", executionNum: 0, fullyIdle: true, terminationReason: "NO_TOOL_CALL", workspacePaths: [event.folder] }, event.folder), env: { TMB_TEST: "" } };
      case "before-agent-start":
        return { command: wiredCommand(project, "PreToolUse"), input: input(project, "PreToolUse", ROOT_CONVERSATION, { stepIdx: 2, toolCall: spawnCall(event.role, event.prompt), ...(event.sessionModel === undefined ? {} : { modelName: event.sessionModel }) }) };
      case "after-agent-stop": {
        const stop = input(project, "Stop", SUBAGENT_CONVERSATION, { continuationActive: false, error: "", executionNum: 0, fullyIdle: true, terminationReason: "NO_TOOL_CALL" });
        return afterStart(project, event.role, SUBAGENT_CONVERSATION, { command: wiredCommand(project, "Stop"), input: stop });
      }
      case "worker-in-folder":
        // agy sets no variable naming the project, so tmb climbs from the folder to the record, which a test run turns off unless TMB_TEST is cleared (tests/lib/test-flag.ts).
        return {
          ...afterStart(project, "worker", SUBAGENT_CONVERSATION, tmbToolCall(project, SUBAGENT_CONVERSATION, event.folder, event.closing === true ? "task_close" : "task_brief", { id: event.task, role: "worker" })),
          env: { TMB_TEST: "" },
        };
      case "agent-tool-call":
        return afterStart(project, event.role, event.agentId, tmbToolCall(project, event.agentId, project, "feature_brief", { name: "contract" }));
      case "session-end":
      case "agent-start-failed":
        return null;
    }
  },

  readAnswer(_event, { status, stdout, stderr }) {
    if (status !== 0) throw new Error(`an agy hook exits 0, a deny included; got ${status}: ${stderr}`);
    const answer = JSON.parse(stdout) as { decision?: string; reason?: string; injectSteps?: { systemMessage?: { systemMessage?: string } }[] };
    if (answer.decision === "deny") return { deny: answer.reason ?? "", context: null };
    const context = (answer.injectSteps ?? []).map((step) => step.systemMessage?.systemMessage ?? "").join("\n");
    return { deny: null, context: context === "" ? null : context };
  },

  toolServer(project) {
    const config = JSON.parse(readFileSync(path.join(project, AGENTS, "mcp_config.json"), "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> };
    const entry = config.mcpServers.tmb!;
    return { command: entry.command, args: entry.args };
  },
};
