// Writes a config file the host reads and rewrites itself, so neither the host nor a crash ever finds half of it.
import { chmodSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Puts `content` in place of the file in one step, through a new file beside it. The file keeps its
 * mode, and a symlink stays one: the file it points to changes. `newMode` is for a file not there yet.
 */
export function writeWhole(file: string, content: string | Uint8Array, newMode = 0o666): void {
  const existed = existsSync(file);
  const target = existed ? realpathSync(file) : file;
  const mode = existed ? statSync(target).mode & 0o7777 : null;
  mkdirSync(path.dirname(target), { recursive: true });
  const next = `${target}.tmb-${process.pid}-${Date.now()}`;
  try {
    writeFileSync(next, content, { flag: "wx", mode: mode ?? newMode });
    if (mode !== null) chmodSync(next, mode);
    renameSync(next, target);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}
