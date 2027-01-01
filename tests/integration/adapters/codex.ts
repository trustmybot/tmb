// Codex for the shared adapter tests: the tool server in the user's config.toml, the hooks in its
// hooks.json, in the scratch CODEX_HOME every test run gets (tests/lib/isolate-state.ts), Codex's JSON on stdin, plain text on stdout, and a deny as exit code 2 with the
// reason on stderr. A subagent's start is the main agent's PreToolUse on the spawn tool, its stop a
// SubagentStop; Codex's PreToolUse fires for no failed spawn, so it raises no start failure.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../src/adapters/codex/index.ts";
import { isTmbHookCommand } from "../../../src/adapters/codex/hooks-json.ts";
import type { ContractEvent, HostHarness } from "./harness.ts";

const HOOKS = path.join(".codex", "hooks.json");

type Hooks = { hooks?: Record<string, { hooks?: { command?: unknown }[] }[]> };

/** One shell command that runs each tmb hook setup wired for the Codex hook event on the same input, as Codex runs them all. */
function wiredCommand(hookEvent: string): string {
  const content = JSON.parse(readFileSync(path.join(process.env.CODEX_HOME!, "hooks.json"), "utf8")) as Hooks;
  const commands = (content.hooks?.[hookEvent] ?? []).flatMap((group) => (group.hooks ?? []).map((hook) => hook.command));
  const wired = commands.filter((candidate): candidate is string => typeof candidate === "string" && isTmbHookCommand(candidate));
  if (wired.length === 0) throw new Error(`setup wired no tmb hook for ${hookEvent}`);
  return wired.length === 1 ? wired[0]! : `input=$(cat); ${wired.map((command) => `printf '%s' "$input" | ${command}`).join("; ")}`;
}

/** Codex's input for a hook, as codex-cli 0.179.0 sends it; `cwd` is the session's folder. SessionEnd names no model. */
function input(cwd: string, hookEvent: string, fields: Record<string, unknown>): string {
  const model = hookEvent === "SessionEnd" ? {} : { model: "gpt-6-luna" };
  return JSON.stringify({ session_id: "contract", transcript_path: "/none/rollout.jsonl", cwd, hook_event_name: hookEvent, ...model, permission_mode: "default", ...fields });
}

/** The id Codex gives the contract's one subagent, its thread id. */
const AGENT_ID = "019b0000-0000-7000-8000-000000000001";

/** Codex names the agent type and id inside a subagent and neither in the main agent's session. */
function agentFields(role: string, agentId = AGENT_ID): Record<string, string> {
  return role === "planner" ? {} : { agent_type: role, agent_id: agentId };
}

/** A PreToolUse input for one of tmb's tools, made from `cwd`, from the agent `agent` names. */
function toolCall(cwd: string, tool: string, toolInput: Record<string, unknown>, agent: Record<string, string> = {}) {
  return {
    command: wiredCommand("PreToolUse"),
    input: input(cwd, "PreToolUse", { ...agent, turn_id: "turn-1", tool_name: `mcp__tmb__${tool}`, tool_input: toolInput, tool_use_id: "exec-1" }),
  };
}

/** The spawn's `message` as a hook sees it: Codex encrypts it, so no hook can read the prompt in it. */
function ciphertext(prompt: string): string {
  return `gAAAAA${Buffer.from(new Bun.CryptoHasher("sha256").update(prompt).digest()).toString("base64url")}`;
}

export const codexHarness: HostHarness = {
  adapter,

  fakeHost(dir) {
    const folder = path.join(dir, "fake-codex");
    mkdirSync(folder, { recursive: true });
    const program = path.join(folder, "codex");
    writeFileSync(program, `#!/bin/sh\n[ "$1" = "--version" ] || exit 9\necho 'codex-cli 0.77.0'\n`);
    chmodSync(program, 0o755);
    return folder;
  },

  seedHumanFiles(project) {
    mkdirSync(path.join(project, ".codex"), { recursive: true });
    writeFileSync(path.join(project, ".codex", "config.toml"), `model = "o3"\n\n[mcp_servers.mine]\ncommand = "my-server"\nargs = ["--x"]\n`);
    writeFileSync(path.join(project, HOOKS), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }, null, 2) + "\n");
  },

  hookCall(project, event: ContractEvent) {
    switch (event.type) {
      case "session-start":
        return { command: wiredCommand("SessionStart"), input: input(event.folder ?? project, "SessionStart", { source: "startup" }), ...(event.folder === undefined ? {} : { env: { TMB_TEST: "" } }) };
      case "main-agent-prompt":
        return { command: wiredCommand("UserPromptSubmit"), input: input(event.folder, "UserPromptSubmit", { turn_id: "turn-1", prompt: event.prompt }), env: { TMB_TEST: "" } };
      case "main-agent-stop":
        return { command: wiredCommand("Stop"), input: input(event.folder, "Stop", { turn_id: "turn-1", stop_hook_active: false, last_assistant_message: "Done." }), env: { TMB_TEST: "" } };
      case "session-end":
        return { command: wiredCommand("SessionEnd"), input: input(project, "SessionEnd", { reason: "other" }) };
      case "before-agent-start":
        // The main agent's spawn, as codex-cli 0.179.0 sends it: the task in the plain task_name, the message encrypted.
        return {
          command: wiredCommand("PreToolUse"),
          input: input(project, "PreToolUse", {
            turn_id: "turn-1",
            tool_name: "collaborationspawn_agent",
            tool_input: { agent_type: event.role, task_name: event.spawnName ?? event.role, fork_turns: "none", message: ciphertext(event.prompt) },
            tool_use_id: "call-1",
          }),
        };
      case "after-agent-stop": {
        const transcript = path.join(project, "agent-rollout.jsonl");
        if (event.spawnName !== undefined) {
          const thread_spawn = { agent_path: `/root/${event.spawnName}`, parent_thread_id: "contract" };
          const meta = { type: "session_meta", payload: { id: AGENT_ID, source: { subagent: { thread_spawn } } } };
          writeFileSync(transcript, JSON.stringify(meta) + "\n");
        }
        return {
          command: wiredCommand("SubagentStop"),
          input: input(project, "SubagentStop", {
            turn_id: "turn-2",
            ...agentFields(event.role),
            stop_hook_active: false,
            ...(event.spawnName === undefined ? {} : { agent_transcript_path: transcript }),
          }),
        };
      }
      case "worker-in-folder":
        // Inside a worker, Codex names the worker and gives its own folder as cwd. Codex sets no variable naming the project,
        // so tmb climbs from that folder to the record, which a test run turns off unless TMB_TEST is cleared (tests/lib/test-flag.ts).
        return {
          ...toolCall(event.folder, event.closing === true ? "task_close" : "task_brief", { id: event.task, role: "worker" }, agentFields("worker")),
          env: { TMB_TEST: "" },
        };
      case "agent-tool-call":
        return toolCall(project, "feature_brief", { name: "contract" }, agentFields(event.role, event.agentId));
      case "agent-start-failed":
        return null;
    }
  },

  readAnswer(_event, { status, stdout, stderr }) {
    if (status === 2) {
      if (stdout !== "") throw new Error(`a Codex deny prints nothing on stdout, got ${JSON.stringify(stdout)}`);
      return { deny: stderr.trim(), context: null };
    }
    if (status !== 0) throw new Error(`a Codex hook exits 0 or, to deny, 2; got ${status}: ${stderr}`);
    const text = stdout.trim();
    return { deny: null, context: text === "" ? null : text };
  },

  toolServer() {
    const config = Bun.TOML.parse(readFileSync(path.join(process.env.CODEX_HOME!, "config.toml"), "utf8")) as { mcp_servers: Record<string, { command: string; args: string[] }> };
    const entry = config.mcp_servers.tmb!;
    return { command: entry.command, args: entry.args };
  },
};
