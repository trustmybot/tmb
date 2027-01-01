// What the shared adapter tests need to know about one host: how to fake its program, how it
// runs a hook setup wired and with what input, how it reads tmb's answer, and where setup
// registered the tool server. Everything else in the suite is the same for every host.
import type { HostAdapter } from "../../../src/adapters/index.ts";

/**
 * A host-neutral event the suite raises through the host's own hook. The role is the agent's the
 * event comes from: "planner" is the host's main agent, any other role a subagent of that role.
 */
export type ContractEvent =
  /** The main session starts, or ends, in `folder`, the project when it names none. */
  | { type: "session-start"; folder?: string }
  | { type: "session-end" }
  /** The first prompt of a main session working in `folder`, by the hook that carries it to tmb. */
  | { type: "main-agent-prompt"; prompt: string; folder: string }
  /** The end of the main agent's turn in `folder`. */
  | { type: "main-agent-stop"; folder: string }
  | { type: "before-agent-start"; role: string; prompt: string; spawnName?: string; sessionModel?: string }
  /** An agent start that failed after tmb allowed it, so no agent runs (trustmybot/tmb#285). */
  | { type: "agent-start-failed"; role: string; prompt: string }
  | { type: "after-agent-stop"; role: string; spawnName?: string }
  /** A resumed subagent calling a tool that needs its run open, so the engine can reopen the run (trustmybot/tmb#736). */
  | { type: "agent-tool-call"; role: string; agentId: string }
  /** A worker naming its task from its folder: with `closing`, the call closes the task, else it reads the brief. */
  | { type: "worker-in-folder"; task: string; folder: string; closing?: boolean };

/** One hook run as the host would run it: a shell command from the host's config, its stdin, and the variables the host sets. */
export type HookCall = { command: string; input: string; env?: Record<string, string> };

/** tmb's answer as the host reads it. */
export type HookAnswer = { deny: string | null; context: string | null };

/** What the hook's process left for the host: its exit code, stdout and stderr. */
export type HookOutput = { status: number | null; stdout: string; stderr: string };

export type HostHarness = {
  adapter: HostAdapter;
  /** Makes a program that answers --version as the host does, in a new folder under `dir`; returns that folder. */
  fakeHost(dir: string): string;
  /** Writes the Human's own config for the host into the project, so remove must keep it. */
  seedHumanFiles(project: string): void;
  /** How the host runs the hook setup wired for the event, or null when the host raises no such event. */
  hookCall(project: string, event: ContractEvent): HookCall | null;
  /** Reads the hook's output as the host would; throws on output the host would not take as an answer. */
  readAnswer(event: ContractEvent, output: HookOutput): HookAnswer;
  /** The tool server command setup registered. */
  toolServer(project: string): { command: string; args: string[] };
};
