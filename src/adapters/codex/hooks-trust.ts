// Whether Codex trusts and runs tmb's hooks, asked of Codex itself: `codex app-server` speaks JSON-RPC over
// stdio, one message a line, and its `hooks/list` gives each hook a session in a folder has, with the user's
// trust in it (codex-cli 0.180.0, `codex app-server generate-json-schema`, v2/HooksListResponse.json).
import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { version, withoutHandOverVariables } from "../../engine/index.ts";
import { isObject, type JsonObject, programCall } from "../common/index.ts";
import { type HookEvent, type HookName, isSharedHookCommand, isTmbHookCommand, TMB_HOOKS } from "./hooks-json.ts";

/** How long Codex may take to list its hooks, its start included; it took 0.4 s on codex-cli 0.180.0. */
export const HOOKS_LIST_TIMEOUT_MS = 3_000;
/** The same at the start of a chat, which waits for the answer. */
export const START_HOOKS_LIST_TIMEOUT_MS = 1_000;

/** An event as `hooks/list` spells it: `sessionStart` for SessionStart. */
const listedEvent = (event: HookEvent) => `${event[0]!.toLowerCase()}${event.slice(1)}`;
/** The trust with which Codex runs a hook: the user's own, or that of whoever manages the machine. */
const RUNS_WITH: readonly unknown[] = ["trusted", "managed"];
const INITIALIZE_ID = 1;
const HOOKS_LIST_ID = 2;

/** Ends the child and what it started, such as the program behind npm's or the app's wrapper script. */
function end(child: ChildProcess): void {
  child.stdin?.destroy();
  try {
    if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    // It has ended.
  }
}

/** The hooks Codex lists for a session in `folder`; null when it does not say so in time, as an older Codex. Never throws, and leaves no process. */
function listHooks(program: string, folder: string, timeoutMs: number): Promise<JsonObject[] | null> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      const call = programCall(program, ["app-server"]);
      child = spawn(call.file, call.args, {
        cwd: folder,
        env: withoutHandOverVariables(process.env),
        stdio: ["pipe", "pipe", "ignore"],
        // A process group of its own, so `end` reaches all of it.
        detached: process.platform !== "win32",
        windowsHide: true,
        ...(call.verbatim ? { windowsVerbatimArguments: true } : {}),
      });
    } catch {
      return resolve(null);
    }
    const onExit = () => end(child);
    const settle = (hooks: JsonObject[] | null) => {
      clearTimeout(timer);
      process.off("exit", onExit);
      end(child);
      resolve(hooks);
    };
    const timer = setTimeout(() => settle(null), timeoutMs);
    process.once("exit", onExit);
    child.once("error", () => settle(null));
    child.once("close", () => settle(null));
    child.stdin!.on("error", () => settle(null));
    const send = (message: JsonObject) => child.stdin!.write(`${JSON.stringify(message)}\n`);
    createInterface({ input: child.stdout! }).on("line", (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (!isObject(message) || (message.id !== INITIALIZE_ID && message.id !== HOOKS_LIST_ID)) return;
      if (!isObject(message.result)) return settle(null);
      if (message.id === INITIALIZE_ID) {
        send({ method: "initialized" });
        send({ id: HOOKS_LIST_ID, method: "hooks/list", params: { cwds: [folder] } });
        return;
      }
      const { data } = message.result;
      if (!Array.isArray(data) || !data.every((entry) => isObject(entry) && Array.isArray(entry.hooks))) return settle(null);
      settle(data.flatMap((entry: JsonObject) => entry.hooks as unknown[]).filter(isObject));
    });
    send({ id: INITIALIZE_ID, method: "initialize", params: { clientInfo: { name: "tmb", title: "tmb", version } } });
  });
}

/** One of tmb's hooks as Codex holds it, by its name, as two can share an event: whether the user trusts it as it is now, and whether Codex runs it, which it does not when it is turned off. */
export type HookState = { readonly name: HookName; readonly event: HookEvent; readonly trusted: boolean; readonly runs: boolean };

/**
 * Each hook tmb wires, as Codex, run as `program`, holds it for a session in `folder`: one that Codex does not list is
 * neither trusted nor run; null when Codex does not say. Never throws.
 */
export async function tmbHookStates(program: string, folder: string, timeoutMs: number = HOOKS_LIST_TIMEOUT_MS): Promise<HookState[] | null> {
  const hooks = await listHooks(program, folder, timeoutMs);
  if (hooks === null) return null;
  return TMB_HOOKS.map(({ hookEvent, name }) => {
    const listed = hooks.filter(({ eventName, command }) => eventName === listedEvent(hookEvent) && isTmbHookCommand(command, name));
    // The shared hook stays silent where the project's own files wire tmb's hooks too, so theirs then decide.
    const own = listed.filter(({ command }) => !isSharedHookCommand(command));
    const trusted = (own.length > 0 ? own : listed).filter(({ trustStatus }) => RUNS_WITH.includes(trustStatus));
    return { name, event: hookEvent, trusted: trusted.length > 0, runs: trusted.some(({ enabled }) => enabled === true) };
  });
}

/** The events of the hooks the user has not trusted, each once. */
export const untrustedEvents = (states: readonly HookState[]): HookEvent[] => [...new Set(states.filter(({ trusted }) => !trusted).map(({ event }) => event))];
