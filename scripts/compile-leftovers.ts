// Bun (1.4.5) writes a temp file named `.<16 hex>-<8 hex>.bun-build` into the process's current
// folder on every compile, through Bun.build({ compile }) or `bun build --compile`, wherever the
// outfile goes, and never removes it. The 8 hex digits count the process's compiles: the first is
// 00000000, so scripts/build.ts compiling five targets leaves 00000000 to 00000004. The Tailwind
// builds must run in the checkout, since Tailwind reads class names from the current folder, so
// tmb removes the file after each compile instead.
// A compile running at the same time in the same folder could lose its temp file; tmb's compiles
// never overlap (bun test runs files one at a time, scripts/build.ts compiles in sequence).
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";

/** The temp file Bun leaves behind after a compile: a random id, then the process's compile count. */
export const BUN_BUILD_LEFTOVER = /^\.[0-9a-f]{16}-[0-9a-f]{8}\.bun-build$/;

function leftovers(folder: string): string[] {
  return readdirSync(folder).filter((name) => BUN_BUILD_LEFTOVER.test(name));
}

/**
 * Runs `compile` and then removes the `.bun-build` files it left in `folder`, the folder the
 * compile runs in; files that were there before are kept. Returns the compile's result.
 */
export function withoutCompileLeftovers<T>(folder: string, compile: () => T): T {
  const before = new Set(leftovers(folder));
  const clean = () => {
    for (const name of leftovers(folder)) {
      if (!before.has(name)) rmSync(path.join(folder, name), { force: true });
    }
  };
  let cleansLater = false;
  try {
    const result = compile();
    if (result instanceof Promise) {
      cleansLater = true;
      return result.finally(clean) as T;
    }
    return result;
  } finally {
    if (!cleansLater) clean();
  }
}
