// A native stand-in for the shared BoToB program, and a stand-in Codex that starts the enrollment helper as its child.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildEnrollmentHelper } from "../../scripts/botob-enrollment-helper.ts";
import { madeOnce } from "./made-once.ts";

export const BTB_VERSION = "0.1.0-dev.31.gh31";
export const BTB_BUILD = "a".repeat(40);
export const BTB_CAPABILITIES = [
  "enrollment", "integration_enrollment", "enrollment_binding_references", "service_notifications",
  "service_notification_directories", "service_receipts", "integration_no_migrate_v1",
];

/** Those of a BoToB that also registers Claude Code's chats for tmb. */
export const BTB_CAPABILITIES_V2 = [...BTB_CAPABILITIES, "claude_enrollment_v2"];

/** Those of a BoToB that can also end an enrollment with exit status 0 whatever comes of it. */
export const BTB_CAPABILITIES_EXIT_ZERO = [...BTB_CAPABILITIES_V2, "enroll_exit_zero"];

export const capabilitiesAnswer = (capabilities: readonly string[] = BTB_CAPABILITIES) => ({ version: 1, result: "capabilities", capabilities });

export const runtimeAnswer = (over: object = {}) => ({
  version: 1, result: "runtime",
  client: { version: BTB_VERSION, build_id: BTB_BUILD, supported_schema: 14 },
  store: { state: "present", schema: 14 }, server: { state: "absent" },
  compatibility: { client_store: "compatible", server_store: "not_applicable" },
  ...over,
});

export const enrollmentAnswer = (sessionId: string, bindingRef: string, name = `codex-${sessionId}`) => ({
  version: 2, result: "enrollment", host_app: "codex", session_id: sessionId, name, bound: true, binding_ref: bindingRef,
});

export const claudeEnrollmentAnswer = (sessionId: string, bindingRef: string, name = `cc-${sessionId}`) => ({
  version: 2, result: "enrollment", host_app: "claude-code", session_id: sessionId, name, bound: true, binding_ref: bindingRef,
});

/** The start of a native program for this Mac, which the file checks accept and nothing can run. */
export function machHeader(arch: string = process.arch): Buffer {
  const bytes = Buffer.alloc(32);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(arch === "x64" ? 0x01000007 : 0x0100000c, 4);
  bytes.writeUInt32LE(2, 12);
  return bytes;
}

export function compiled(name: string, source: string): string {
  const { folder } = madeOnce(`native ${name}`, (dir) => {
    writeFileSync(path.join(dir, "main.c"), source);
    const built = Bun.spawnSync(["/usr/bin/xcrun", "clang", "-arch", process.arch === "x64" ? "x86_64" : "arm64", path.join(dir, "main.c"), "-o", path.join(dir, name)]);
    if (built.exitCode !== 0) throw new Error(built.stderr.toString());
  });
  return path.join(folder, name);
}

/** Those of a BoToB that also gives a chat the unread posts of its groups. */
export const BTB_CAPABILITIES_GROUPS = [...BTB_CAPABILITIES_EXIT_ZERO, "group_unread"];

/** Logs each call, and of an enrollment or a call for group posts what it was given, runs what the test set for its command, then gives the answer the test set; without one it fails.
 * With `--exit-zero` an enrollment ends quietly and with exit status 0, and a program whose capabilities do not name that refuses the option. */
const BTB_SOURCE = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <sys/stat.h>
static int offers(const char *home, const char *capability) {
  char name[4096], text[4096];
  snprintf(name, sizeof name, "%s/stand-in-btb/capabilities.json", home);
  FILE *from = fopen(name, "r");
  if (!from) return 0;
  text[fread(text, 1, sizeof text - 1, from)] = 0;
  fclose(from);
  return strstr(text, capability) != 0;
}
static const char *kind(int fd) { struct stat of; return !fstat(fd, &of) && S_ISSOCK(of.st_mode) ? "socket" : "other"; }
static const char *mode(int fd) { return fcntl(fd, F_GETFL) & O_NONBLOCK ? "nonblocking" : "blocking"; }
static const char *given(const char *name) { const char *value = getenv(name); return value ? value : ""; }
int main(int argc, char **argv) {
  if (argc < 2) return 1;
  char name[4096], command[8192];
  const char *home = getenv("HOME"), *store = getenv("BTB_HOME");
  snprintf(name, sizeof name, "%s/stand-in-btb/calls", home);
  FILE *log = fopen(name, "a");
  if (!log) return 1;
  for (int i = 1; i < argc; i++) fprintf(log, "%s%s", i == 1 ? "" : " ", argv[i]);
  snprintf(name, sizeof name, "%s.tmb-writer.lock", store);
  fprintf(log, "\t%s\t%s\t", store, access(name, F_OK) ? "free" : "locked");
  int byte, exit_zero = 0;
  for (int i = 2; i < argc; i++) if (!strcmp(argv[1], "enroll") && !strcmp(argv[i], "--exit-zero")) exit_zero = 1;
  int takes_place = !strcmp(argv[1], "enroll") || !strcmp(argv[1], "group-unread");
  if (takes_place) {
    char folder[4096];
    snprintf(name, sizeof name, "%s/stand-in-btb/%s.given", home, argv[1]);
    FILE *seen = fopen(name, "w");
    if (!seen || !getcwd(folder, sizeof folder)) return 1;
    fprintf(seen, "%d\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n%s\n", getppid(), folder, given("BTB_MAIN_SESSION_ID"), given("BTB_ENROLL_SCOPE"),
      kind(0), mode(0), kind(1), mode(1), kind(2), mode(2));
    fclose(seen);
  }
  if (!strncmp(argv[1], "service-", 8) || takes_place) while ((byte = getchar()) != EOF) fputc(byte, log);
  fputc('\n', log);
  fclose(log);
  if (exit_zero && !offers(home, "\"enroll_exit_zero\"")) {
    fputs("{\"version\":2,\"result\":\"error\",\"error\":\"invalid_arguments\"}", stdout);
    return 1;
  }
  snprintf(name, sizeof name, "%s/stand-in-btb/%s.sh", home, argv[1]);
  if (!access(name, F_OK)) {
    snprintf(command, sizeof command, "/bin/sh '%s'%s", name, exit_zero ? " 2>/dev/null" : "");
    if (system(command)) return !exit_zero;
  }
  snprintf(name, sizeof name, "%s/stand-in-btb/%s.json", home, argv[1]);
  FILE *answer = fopen(name, "r");
  if (!answer) return !exit_zero;
  while ((byte = fgetc(answer)) != EOF) putchar(byte);
  return 0;
}
`;

/** Puts a stand-in at `.local/bin/btb` below `home`, which answers as a usable program with a store and no server. */
export function placeSharedBtb(home: string) {
  const program = path.join(home, ".local", "bin", "btb");
  const control = path.join(home, "stand-in-btb");
  const log = path.join(control, "calls");
  mkdirSync(path.dirname(program), { recursive: true, mode: 0o700 });
  mkdirSync(control, { recursive: true });
  const answer = (command: string, value: unknown) => writeFileSync(path.join(control, `${command}.json`), JSON.stringify(value));
  /** As an update does: another file takes the place by a rename. */
  const replace = () => {
    copyFileSync(compiled("btb", BTB_SOURCE), `${program}.next`);
    renameSync(`${program}.next`, program);
  };
  replace();
  answer("capabilities", capabilitiesAnswer());
  answer("runtime", runtimeAnswer());
  const givenTo = (command: string) => {
    const file = path.join(control, `${command}.given`);
    return existsSync(file) ? readFileSync(file, "utf8").split("\n") : undefined;
  };
  return {
    program, answer, replace,
    /** What the last enrollment was given; undefined before the first. */
    enrolledWith: () => {
      const given = givenTo("enroll");
      if (given === undefined) return undefined;
      const [parent, cwd, sessionId, scope, input, mode] = given;
      return { parent: Number(parent), cwd, sessionId, scope, input, mode };
    },
    /** What the last call for group posts was given, its three standard streams included; undefined before the first. */
    askedForPostsWith: () => {
      const given = givenTo("group-unread");
      if (given === undefined) return undefined;
      const [parent, cwd, sessionId, scope, ...streams] = given;
      return { parent: Number(parent), cwd, sessionId, scope, streams: [0, 2, 4].map((at) => `${streams[at]} ${streams[at + 1]}`) };
    },
    /** Has the program write `text` to its standard error when it is asked for group posts. */
    complainOnPosts: (text: string) => writeFileSync(path.join(control, "group-unread.sh"), `printf '%s' '${text}' >&2\n`),
    /** Has the program end before it answers `command`, by the shell line `how`, such as an exit status or a signal. */
    breakOff: (command: string, how: string) => writeFileSync(path.join(control, `${command}.sh`), `${how}\n`),
    /** Has the program take `seconds` to answer `command`. */
    delay: (command: string, seconds: number) => writeFileSync(path.join(control, `${command}.sh`), `exec sleep ${seconds}\n`),
    /** Has the program write `text` to its standard error when it enrolls, as it does for a refusal. */
    complainOnEnroll: (text: string) => writeFileSync(path.join(control, "enroll.sh"), `printf '%s' '${text}' >&2\n`),
    /** Has the program refuse to enroll as the real one does: an error code on standard output, a word on standard error, exit status 1. */
    refuseEnroll: (error: string, text: string) => writeFileSync(path.join(control, "enroll.sh"), `printf '%s' '${JSON.stringify({ version: 2, result: "error", error })}'\nprintf '%s' '${text}' >&2\nexit 1\n`),
    /** Lets it enroll again. */
    allowEnroll: () => rmSync(path.join(control, "enroll.sh"), { force: true }),
    /** Takes an answer back, so the program fails that command. */
    refuse: (command: string) => rmSync(path.join(control, `${command}.json`), { force: true }),
    /** Replaces the program while it answers `command`, each time it is asked. */
    replaceDuring: (command: string) => writeFileSync(path.join(control, `${command}.sh`), `cp '${program}' '${program}.next' && mv -f '${program}.next' '${program}'\n`),
    calls: () => (existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : []).map((line) => {
      const [args, botobHome, lock, input] = line.split("\t");
      return { args: args!, botobHome: botobHome!, locked: lock === "locked", input: input! };
    }),
  };
}

export type SharedBtb = ReturnType<typeof placeSharedBtb>;

/** The enrollment helper built from native/botob-enrollment, once per test process. */
export function builtEnrollmentHelper(): string {
  const { folder } = madeOnce("enrollment helper", dir => buildEnrollmentHelper(path.join(dir, "helper")));
  return path.join(folder, "helper");
}

/**
 * Reads a program and its arguments, one a line, and runs it as its own child, since the helper trusts only a parent named codex. What follows
 * an empty line is the child's standard input. As Codex does, it gives the child a pipe for standard output. It passes that on after the
 * child's process id, and more slowly than a program writes, so a long answer has to wait for its reader.
 */
const CODEX_SOURCE = String.raw`
#include <fcntl.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>
extern char **environ;
int main(void) {
  static char lines[16][4096], event[32768], part[4096];
  char *args[17] = {0};
  int count = 0, status = 0, in[2], out[2];
  pid_t child;
  puts("ready");
  fflush(stdout);
  while (count < 16 && fgets(lines[count], sizeof lines[count], stdin)) {
    lines[count][strcspn(lines[count], "\n")] = 0;
    if (!lines[count][0]) break;
    args[count] = lines[count];
    count++;
  }
  size_t length = fread(event, 1, sizeof event, stdin);
  if (!count || pipe(in) || pipe(out)) return 1;
  for (int end = 0; end < 2; end++) { fcntl(in[end], F_SETFD, FD_CLOEXEC); fcntl(out[end], F_SETFD, FD_CLOEXEC); }
  write(in[1], event, length);
  close(in[1]);
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_adddup2(&actions, in[0], 0);
  posix_spawn_file_actions_adddup2(&actions, out[1], 1);
  if (posix_spawn(&child, args[0], &actions, 0, args, environ)) return 1;
  close(in[0]); close(out[1]);
  printf("%d\n", child);
  for (ssize_t size; (size = read(out[0], part, sizeof part)) > 0; usleep(1000)) fwrite(part, 1, size, stdout);
  fflush(stdout);
  return waitpid(child, &status, 0) < 0 || status;
}
`;

/** Starts the stand-in Codex; a hook's time must be later than this start. `run` then runs the helper or a hook once. */
export async function startCodex(cwd: string, env: Record<string, string>) {
  const child = Bun.spawn([compiled("codex", CODEX_SOURCE)], { cwd, env: { PATH: "/usr/bin:/bin", ...env }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const reader = child.stdout.getReader();
  await reader.read();
  return {
    /** The child's process id and what it wrote, once it ended with exit status 0; throws for another status. */
    async run(args: readonly string[], input = ""): Promise<{ pid: number; out: string; err: string }> {
      child.stdin.write(`${args.join("\n")}\n${input === "" ? "" : `\n${input}`}`);
      await child.stdin.end();
      const errors = new Response(child.stderr).text();
      const parts: Uint8Array[] = [];
      for (let next = await reader.read(); !next.done; next = await reader.read()) parts.push(next.value);
      const err = await errors;
      if (await child.exited !== 0) throw new Error(`the child of the stand-in Codex did not end with exit status 0: ${err}`);
      const text = Buffer.concat(parts).toString("utf8");
      const end = text.indexOf("\n");
      return { pid: Number(text.slice(0, end)), out: text.slice(end + 1), err };
    },
    stop: () => child.kill(),
  };
}
