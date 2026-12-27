// A stand-in codex whose `codex app-server` answers `hooks/list` as codex-cli 0.180.0 does, and appends its process
// id to a file at each start, so a test sees how often it was asked and that nothing of it stays.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type HookEvent, hookCommand, TMB_HOOKS } from "../../../../src/adapters/codex/hooks-json.ts";

export type ListedHook = { eventName: string; command: string; enabled: boolean; trustStatus: string };

/** What the stand-in does once it is asked: lists the hooks, refuses the method, says nothing, or ends at once. */
export type AppServer = readonly ListedHook[] | "unknown-method" | "hangs" | "fails";

/** tmb's own session start hook as Codex lists it, `shared` as the one in the user's folder. */
export const sessionStartHook = (trustStatus: string, enabled = true, shared = true): ListedHook => ({ eventName: "sessionStart", command: `"/opt/tmb/bin/tmb" hook --host codex ${shared ? "--shared " : ""}session-start`, enabled, trustStatus });

/** All of tmb's shared hooks as Codex lists them, with `trustStatus`; those of `others` with their own instead. */
export const tmbHooks = (trustStatus: string, others: Partial<Record<HookEvent, string>> = {}): ListedHook[] =>
  TMB_HOOKS.map(({ hookEvent, name }) => ({ eventName: `${hookEvent[0]!.toLowerCase()}${hookEvent.slice(1)}`, command: hookCommand(["/opt/tmb/bin/tmb"], name, true), enabled: true, trustStatus: others[hookEvent] ?? trustStatus }));

const answerOf = (server: AppServer): string => {
  if (server === "unknown-method") return `echo '{"id":2,"error":{"code":-32600,"message":"unknown variant hooks/list"}}'`;
  if (server === "hangs" || server === "fails") return "";
  return `cat <<'ANSWER'\n${JSON.stringify({ id: 2, result: { data: [{ cwd: "/", hooks: server, warnings: [], errors: [] }] } })}\nANSWER`;
};

/** Writes the stand-in at `file`; `starts` gives the process ids of its app servers. */
export function writeCodex(file: string, server: AppServer): { starts: () => number[] } {
  const log = `${file}.starts`;
  mkdirSync(path.dirname(file), { recursive: true });
  const lines = [
    "#!/bin/sh",
    `[ "$1" = "app-server" ] || { echo 'codex-cli 0.180.0'; exit 0; }`,
    `echo $$ >> '${log}'`,
    ...(server === "fails" ? ["exit 1"] : []),
    `read -r opening; echo '{"id":1,"result":{"userAgent":"stand-in"}}'`,
    'read -r initialized; read -r asked; case "$asked" in *hooks/list*) ;; *) exit 9;; esac',
    `echo '{"method":"configWarning","params":{}}'`,
    answerOf(server),
    // It goes on after its stdin ends, so only an end by tmb ends it.
    "while :; do sleep 0.2; done",
  ];
  writeFileSync(file, `${lines.join("\n")}\n`);
  chmodSync(file, 0o755);
  return { starts: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(Number) : []) };
}

/** Whether the process still runs. */
export function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
