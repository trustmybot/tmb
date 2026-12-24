// What a tmb command run from source must do to pass: exit 0, with its output in the error when not.
import { asHuman } from "./as-human.ts";
import { CLI_ENTRY } from "./paths.ts";

/** Runs a step only the Human may take, on a terminal where the Human types yes; returns what the terminal showed. */
export function humanTmb(args: string[], cwd: string, env: Record<string, string>): string {
  const result = asHuman(process.execPath, [CLI_ENTRY, ...args], { cwd, env });
  if (result.status !== 0) throw new Error(`tmb ${args.join(" ")} exited ${result.status}: ${result.output}`);
  return result.output;
}

/** The stdout of a finished run of `tmb args`; throws with its stderr when it failed. */
export function stdoutOf(args: string[], result: { status: number | null; stdout: string; stderr: string }): string {
  if (result.status !== 0) throw new Error(`tmb ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}
