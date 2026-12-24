// The process a `tmb remove` test hands the command in place of the real one.
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";

/** A process with no terminal, running in `project`. */
export function runtimeIn(project: string): Runtime {
  const sink = { isTTY: false, write: () => true };
  return new Runtime({ env: {}, stdin: { isTTY: false }, stdout: sink, stderr: sink, cwd: () => project, main: "/src/main.ts", execPath: process.execPath, pid: 1, ppid: 1, platform: process.platform } as unknown as ProcessPorts);
}
