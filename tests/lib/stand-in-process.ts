// What a test of a role's start needs of a stand-in host: its program on disk, and its process waited for and killed.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Writes an executable file `name` with `body` into `bin` and returns its path. */
export function executableIn(bin: string, name: string, body: string): string {
  mkdirSync(bin, { recursive: true });
  const file = path.join(bin, name);
  writeFileSync(file, body);
  chmodSync(file, 0o755);
  return file;
}

export async function until(holds: () => boolean): Promise<void> {
  for (const stop = Date.now() + 20_000; !holds(); await Bun.sleep(20)) if (Date.now() > stop) throw new Error("waited 20 s in vain");
}

function isRunning(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

export async function killed(pid: number): Promise<void> {
  process.kill(pid, "SIGKILL");
  await until(() => !isRunning(pid));
}
