// A stand-in for a host's program: it raises the hooks it is given through the real `tmb hook`, writes a recorded
// run on stdout and exits. What it was started with, and what the hooks answered, goes to a file for the test.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLI_ENTRY } from "./paths.ts";

/** What a stand-in host does, and the file it tells its own start in. */
export type Replay = { host: string; output: string; hooks: [name: string, input: Record<string, unknown>][]; exitCode: number; told: string };
/** The start of a stand-in host: its arguments, its folder, its stdin read to the end and each hook's answer. */
export type ReplayedStart = { args: string[]; cwd: string; stdin: string; answers: string[] };

const REPLAY = "TMB_TEST_REPLAY";

/** Puts a stand-in named `program` first on `env`'s PATH, which does `replay`. */
export function withReplayingHost(folder: string, program: string, replay: Replay, env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const bin = path.join(folder, "replaying-host");
  mkdirSync(bin, { recursive: true });
  const file = path.join(bin, program);
  writeFileSync(file, `#!/bin/sh\nexec '${process.execPath}' '${import.meta.path}' "$@"\n`);
  chmodSync(file, 0o755);
  return { ...env, PATH: `${bin}${path.delimiter}${env.PATH ?? ""}`, [REPLAY]: JSON.stringify(replay) };
}

function run({ host, output, hooks, exitCode, told }: Replay): number {
  const stdin = readFileSync(0, "utf8");
  const cwd = process.cwd();
  const answers = hooks.map(([name, input]) => {
    const result = spawnSync(process.execPath, [CLI_ENTRY, "hook", name, "--host", host], { cwd, input: JSON.stringify(input).replaceAll("<cwd>", cwd), encoding: "utf8" });
    return result.stdout + result.stderr;
  });
  writeFileSync(told, JSON.stringify({ args: process.argv.slice(2), cwd, stdin, answers } satisfies ReplayedStart));
  process.stdout.write(output);
  return exitCode;
}

if (import.meta.main) process.exitCode = run(JSON.parse(process.env[REPLAY]!) as Replay);
