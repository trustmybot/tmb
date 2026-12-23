// A machine with no language tool: git alone on the PATH, a Cargo home with no rustup copy, and tool
// installs turned off, so a build resolves every language by name and downloads nothing.
import { spawnSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setEnv } from "./env.ts";

/** Sets the environment (restoreEnv puts it back) under `scratch`; returns the PATH folder and the state folder. */
export function machineWithoutTools(scratch: string): { bin: string; state: string } {
  const bin = path.join(scratch, "bin");
  const state = path.join(scratch, "state");
  mkdirSync(bin);
  mkdirSync(state);
  symlinkSync(spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim(), path.join(bin, "git"));
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
  setEnv("PATH", bin);
  setEnv("TMB_STATE_DIR", state);
  setEnv("CARGO_HOME", path.join(scratch, "cargo"));
  return { bin, state };
}

/** 30 Rust files and one Go file: Go holds under 5% of the code, Rust the rest. */
export const MOSTLY_RUST: Record<string, string> = {
  "Cargo.toml": '[package]\nname = "orchard"\nversion = "0.1.0"\nedition = "2021"\n',
  "go.mod": "module example.com/orchard\n\ngo 1.22\n",
  "helper/main.go": "package main\n\nfunc main() {}\n",
  ...Object.fromEntries(Array.from({ length: 30 }, (_, n) => [`src/part${n}.rs`, `pub fn part${n}() -> i32 { ${n} }\n`])),
};
