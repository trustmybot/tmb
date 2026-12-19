// Codex for the shared adapter tests: the tool server in .codex/config.toml, the hooks in
// .codex/hooks.json, Codex's JSON on stdin, plain text on stdout, and a deny as exit code 2 with the
// reason on stderr. Codex has no subagent wired yet, so it raises no agent start, start failure or stop.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../src/adapters/codex/index.ts";
import { isTmbHookCommand } from "../../../src/adapters/codex/hooks-json.ts";
import type { ContractEvent, HostHarness } from "./harness.ts";

const HOOKS = path.join(".codex", "hooks.json");

type Hooks = { hooks?: Record<string, { hooks?: { command?: unknown }[] }[]> };

/** The one tmb command setup wired for the Codex hook event. */
function wiredCommand(project: string, hookEvent: string): string {
  const content = JSON.parse(readFileSync(path.join(project, HOOKS), "utf8")) as Hooks;
  const commands = (content.hooks?.[hookEvent] ?? []).flatMap((group) => (group.hooks ?? []).map((hook) => hook.command));
  const wired = commands.filter((candidate): candidate is string => typeof candidate === "string" && isTmbHookCommand(candidate));
  if (wired.length !== 1) throw new Error(`setup wired ${wired.length} tmb hooks for ${hookEvent}, not one`);
  return wired[0]!;
}

/** Codex's input for a hook, as codex-cli 0.179.0 sends it; `cwd` is the session's folder. SessionEnd names no model. */
function input(cwd: string, hookEvent: string, fields: Record<string, unknown>): string {
  const model = hookEvent === "SessionEnd" ? {} : { model: "gpt-6-luna" };
  return JSON.stringify({ session_id: "contract", transcript_path: null, cwd, hook_event_name: hookEvent, ...model, permission_mode: "default", ...fields });
}

/** A PreToolUse input for one of tmb's tools, made from `cwd`. */
function toolCall(project: string, cwd: string, tool: string, toolInput: Record<string, unknown>) {
  return {
    command: wiredCommand(project, "PreToolUse"),
    input: input(cwd, "PreToolUse", { turn_id: "turn-1", tool_name: `mcp__tmb__${tool}`, tool_input: toolInput, tool_use_id: "exec-1" }),
  };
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
        return { command: wiredCommand(project, "SessionStart"), input: input(project, "SessionStart", { source: "startup" }) };
      case "session-end":
        return { command: wiredCommand(project, "SessionEnd"), input: input(project, "SessionEnd", { reason: "other" }) };
      case "worker-in-folder":
        // Codex names no agent and runs no worker of its own yet: the call is its main agent's, from the project's folder, not the event's.
        return toolCall(project, project, event.closing === true ? "task_close" : "task_brief", { id: event.task, role: "worker" });
      case "agent-tool-call":
        // Codex names no agent, so the event's role and agent id have no field; the call is its main agent's.
        return toolCall(project, project, "feature_brief", { name: "contract" });
      case "before-agent-start":
      case "agent-start-failed":
      case "after-agent-stop":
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

  toolServer(project) {
    const config = Bun.TOML.parse(readFileSync(path.join(project, ".codex", "config.toml"), "utf8")) as { mcp_servers: Record<string, { command: string; args: string[] }> };
    const entry = config.mcp_servers.tmb!;
    return { command: entry.command, args: entry.args };
  },
};
