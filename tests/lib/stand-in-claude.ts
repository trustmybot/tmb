// A native stand-in for Claude Code and its desktop app, for a hook that looks at the processes above it. It runs one hook as
// Claude Code does: through a shell, with the event on a socket whose writer has closed, and with what the hook prints kept apart.
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { compiled } from "./shared-btb.ts";
import { executableIn } from "./stand-in-process.ts";

/**
 * `away` starts the rest of its arguments and ends, so that no process of the test run, which may itself be below a real Claude Code,
 * is above them. `app` runs them and waits. As Claude Code, it writes `<folder>/agents.json`, the sessions it lists, runs the
 * hook command and leaves `<folder>/{pid,out,err,status}`. It reads more slowly than a program writes, so a long answer has to wait for it.
 */
const CLAUDE_SOURCE = String.raw`
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
static char file[4096];
static const char *in(const char *folder, const char *name) { snprintf(file, sizeof file, "%s/%s", folder, name); return file; }
static void put(const char *folder, const char *name, const char *text) { FILE *to = fopen(in(folder, name), "w"); if (to) { fputs(text, to); fclose(to); } }
static void drain(const char *folder, const char *name, int from) {
  char part[4096];
  ssize_t size;
  FILE *to = fopen(in(folder, name), "w");
  for (; to && (size = read(from, part, sizeof part)) > 0; usleep(1000)) fwrite(part, 1, size, to);
  if (to) fclose(to);
}
int main(int argc, char **argv) {
  int status = 0;
  pid_t child;
  if (argc > 2 && (!strcmp(argv[1], "app") || !strcmp(argv[1], "away"))) {
    if (posix_spawn(&child, argv[2], 0, 0, argv + 2, environ)) return 1;
    if (!strcmp(argv[1], "away")) return 0;
    return waitpid(child, &status, 0) < 0 || status;
  }
  const char *folder = argv[1], *session = argv[2], *kind = argv[3], *command = argv[4], *event = argv[5];
  char text[4096];
  int input[2], out[2], err[2];
  snprintf(text, sizeof text, "%d", getpid());
  put(folder, "pid", text);
  setenv("CLAUDE_PID", text, 1);
  snprintf(text, sizeof text, "[{\"sessionId\":\"%s\",\"pid\":%d,\"kind\":\"%s\"}]", session, getpid(), kind);
  put(folder, "agents.json", text);
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, input) || socketpair(AF_UNIX, SOCK_STREAM, 0, out) || socketpair(AF_UNIX, SOCK_STREAM, 0, err)) return 1;
  for (int end = 0; end < 2; end++) { fcntl(input[end], F_SETFD, FD_CLOEXEC); fcntl(out[end], F_SETFD, FD_CLOEXEC); fcntl(err[end], F_SETFD, FD_CLOEXEC); }
  write(input[1], event, strlen(event));
  close(input[1]);
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_adddup2(&actions, input[0], 0);
  posix_spawn_file_actions_adddup2(&actions, out[1], 1);
  posix_spawn_file_actions_adddup2(&actions, err[1], 2);
  char *args[] = {"/bin/sh", "-c", (char *)command, 0};
  if (posix_spawn(&child, "/bin/sh", &actions, 0, args, environ)) return 1;
  close(input[0]); close(out[1]); close(err[1]);
  drain(folder, "out", out[0]);
  drain(folder, "err", err[0]);
  if (waitpid(child, &status, 0) < 0) return 1;
  snprintf(text, sizeof text, "%d", WIFEXITED(status) ? WEXITSTATUS(status) : -1);
  put(folder, "status", text);
  return 0;
}
`;

export type ClaudeHook = { event: string; sessionId: string; cwd: string; input: object; env: Record<string, string>; kind?: string; terminal?: boolean; options?: string[]; nested?: boolean; listedId?: string };

/** Places the app, its Claude Code, the `claude` that lists the sessions and an installed `tmb-dev` below `folder`. */
export function standInClaude(folder: string) {
  const binary = compiled("claude", CLAUDE_SOURCE);
  const app = path.join(folder, "Claude.app", "Contents", "MacOS", "Claude");
  const claude = path.join(folder, "code", "claude");
  for (const file of [app, claude]) {
    mkdirSync(path.dirname(file), { recursive: true });
    copyFileSync(binary, file);
  }
  const bin = path.join(folder, "claude-bin");
  const lists = path.join(folder, "lists");
  executableIn(bin, "claude", `#!/bin/sh\n[ "$*" = "agents --json" ] || exit 9\necho asked >> '${lists}'\nexec cat '${folder}/agents.json'\n`);
  const tmb = executableIn(path.join(folder, "tmb-bin"), "tmb-dev", `#!/bin/sh\nTMB_STAND_IN_FILE="$0" exec '${process.execPath}' '${path.join(import.meta.dir, "installed-tmb.ts")}' "$@"\n`);
  return {
    tmb,
    /** How often the sessions were listed. */
    lists: () => (existsSync(lists) ? readFileSync(lists, "utf8").trim().split("\n").length : 0),
    /** Runs the hook to its end, with the session listed under `listedId`, as Claude Code lists a fork under its old id at first: Claude Code's own process id, and what reached it. */
    run({ event, sessionId, cwd, input, env, kind = "interactive", terminal = false, options = [], nested = false, listedId = sessionId }: ClaudeHook) {
      for (const name of ["pid", "out", "err", "status"]) rmSync(path.join(folder, name), { force: true });
      const call = [claude, folder, listedId, kind, `"${tmb}" hook ${event}`, JSON.stringify(input), ...options];
      const claudeCode = nested ? [claude, "app", ...call] : call;
      const command = terminal ? ["/usr/bin/script", "-q", "/dev/null", ...claudeCode] : [app, "app", ...claudeCode];
      const began = performance.now();
      const started = Bun.spawnSync([binary, "away", ...command], { cwd, env: { PATH: `${bin}:/usr/bin:/bin`, CLAUDE_CODE_SESSION_ID: sessionId, CLAUDE_CODE_ENTRYPOINT: terminal ? "cli" : "claude-desktop", ...env }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
      const read = (name: string) => (existsSync(path.join(folder, name)) ? readFileSync(path.join(folder, name), "utf8") : "");
      for (const stop = Date.now() + 20_000; read("status") === ""; Bun.sleepSync(10)) if (started.exitCode !== 0 || Date.now() > stop) throw new Error("the stand-in Claude Code did not end");
      return { pid: Number(read("pid")), out: read("out"), err: read("err"), status: Number(read("status")), ms: performance.now() - began };
    },
  };
}
