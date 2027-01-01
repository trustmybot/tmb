// Which file a shell runs for a program's name, and the real file behind a path.
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import path from "node:path";

export function real(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

function canRun(file: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Looks a program up on `searchPath`, as a shell would; null when none of its folders holds it. `extensions` are those it may have on Windows, in the order Windows tries them. */
export function whichOn(name: string, searchPath: string, platform: NodeJS.Platform, extensions: readonly string[] = [".exe"]): string | null {
  const names = platform === "win32" ? [...extensions.map((extension) => `${name}${extension}`), name] : [name];
  for (const dir of searchPath.split(path.delimiter).filter((part) => part !== "")) {
    for (const candidate of names) {
      const file = path.join(dir, candidate);
      if (canRun(file, platform)) return file;
    }
  }
  return null;
}
