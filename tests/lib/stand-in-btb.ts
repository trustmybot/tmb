import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { executableIn } from "./stand-in-process.ts";

export function standInBtb(folder: string) {
  const bin = path.join(folder, "btb-bin");
  const calls = path.join(bin, "calls");
  executableIn(bin, "btb", `#!/bin/sh
printf '%s\\n' "$*" >> '${calls}'
case "$1" in
  --version) printf '0.1.0\\n' ;;
  history|send) exit 0 ;;
  *) exit 1 ;;
esac
`);
  return { bin, calls: () => existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
}

export type StandInBtb = ReturnType<typeof standInBtb>;
