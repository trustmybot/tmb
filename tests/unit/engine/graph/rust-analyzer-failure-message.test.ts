// The failure line runRustAnalyzer writes when rust-analyzer fails (trustmybot/tmb#712): a panic's
// header and message, not a backtrace frame; otherwise stderr's last line, or the exit status.
// rust-analyzer is a fake: a shell script that prints to stderr and exits as told.

import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runRustAnalyzer } from "../../../../src/engine/graph/languages/rust/tool.ts";

setDefaultTimeout(30_000);

const CARGO_TOML = ["[package]", 'name = "grove"', 'version = "0.1.0"', 'edition = "2021"', ""].join("\n");

const PANIC = [
  "thread 'main' panicked at crates/hir-ty/src/infer.rs:120:9:",
  "assertion failed: ty.is_known()",
  "stack backtrace:",
  "   0: rust_begin_unwind",
  "   1: core::panicking::panic_fmt",
  "   8: __pthread_exit",
].join("\n");

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-fake-ra-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A fake rust-analyzer: `scip` prints `scip.stderr` and exits `scip.exit`; `diagnostics` likewise. On a 0 exit `scip` writes an empty index. */
function fake(scip: { stderr: string; exit: number }, diagnostics: { stderr: string; exit: number } = { stderr: "", exit: 0 }): string {
  const stderrOf = (name: string, text: string) => {
    if (text === "") return "";
    const file = path.join(dir, `${name}.txt`);
    writeFileSync(file, `${text}\n`);
    return `cat '${file}' >&2`;
  };
  const program = path.join(dir, "rust-analyzer");
  writeFileSync(
    program,
    [
      "#!/bin/sh",
      'if [ "$1" = "scip" ]; then',
      `  ${stderrOf("scip", scip.stderr) || ":"}`,
      `  if [ ${scip.exit} -eq 0 ]; then : > "$4"; fi`,
      `  exit ${scip.exit}`,
      "fi",
      `${stderrOf("diagnostics", diagnostics.stderr) || ":"}`,
      `exit ${diagnostics.exit}`,
      "",
    ].join("\n"),
  );
  chmodSync(program, 0o755);
  return program;
}

const run = (program: string) =>
  runRustAnalyzer({ files: new Map([["src/lib.rs", "pub fn f() {}\n"]]), configs: new Map(), read: (file) => (file === "Cargo.toml" ? CARGO_TOML : undefined) }, program);

describe("runRustAnalyzer's failure line", () => {
  test("a scip panic gives the panicked-at line and its message, and no backtrace frame", () => {
    const out = run(fake({ stderr: PANIC, exit: 101 }));
    expect(out.failed).toEqual([".: `rust-analyzer scip` failed (thread 'main' panicked at crates/hir-ty/src/infer.rs:120:9: assertion failed: ty.is_known())"]);
  });

  test("the panic message stops at the RUST_BACKTRACE note", () => {
    const stderr = ["some log line", "thread 'main' panicked at src/x.rs:1:2:", "boom", "note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace"].join("\n");
    const out = run(fake({ stderr, exit: 101 }));
    expect(out.failed).toEqual([".: `rust-analyzer scip` failed (thread 'main' panicked at src/x.rs:1:2: boom)"]);
  });

  test("an old-style panic, message on the header line, is that line", () => {
    const stderr = ["thread 'main' panicked at 'boom', src/x.rs:1:2", "stack backtrace:", "   0: f"].join("\n");
    const out = run(fake({ stderr, exit: 101 }));
    expect(out.failed).toEqual([".: `rust-analyzer scip` failed (thread 'main' panicked at 'boom', src/x.rs:1:2)"]);
  });

  test("a long panic message is capped", () => {
    const stderr = ["thread 'main' panicked at src/x.rs:1:2:", "x".repeat(2000)].join("\n");
    const [line] = run(fake({ stderr, exit: 101 })).failed;
    expect(line!.length).toBeLessThan(600);
    expect(line).toContain("thread 'main' panicked at src/x.rs:1:2: xxx");
  });

  test("stderr with no panic gives its last non-empty line", () => {
    const out = run(fake({ stderr: "loading workspace\nerror: failed to load manifest\n\n", exit: 1 }));
    expect(out.failed).toEqual([".: `rust-analyzer scip` failed (error: failed to load manifest)"]);
  });

  test("empty stderr gives the exit status", () => {
    const out = run(fake({ stderr: "", exit: 101 }));
    expect(out.failed).toEqual([".: `rust-analyzer scip` failed (no output, exit status 101)"]);
  });

  test("empty stderr and a signal gives the signal", () => {
    const program = path.join(dir, "rust-analyzer");
    writeFileSync(program, "#!/bin/sh\nkill -ABRT $$\n");
    chmodSync(program, 0o755);
    const out = run(program);
    expect(out.failed).toEqual([".: `rust-analyzer scip` failed (no output, signal SIGABRT)"]);
  });

  test("the diagnostics failure line keeps the panic the same way", () => {
    const out = run(fake({ stderr: "", exit: 0 }, { stderr: PANIC, exit: 101 }));
    expect(out.workspaces).toEqual([]);
    expect(out.failed).toEqual([".: `rust-analyzer diagnostics` failed (thread 'main' panicked at crates/hir-ty/src/infer.rs:120:9: assertion failed: ty.is_known())"]);
  });

  test("the diagnostics failure line with no panic gives stderr's last line", () => {
    const out = run(fake({ stderr: "", exit: 0 }, { stderr: "first\nlast", exit: 1 }));
    expect(out.failed).toEqual([".: `rust-analyzer diagnostics` failed (last)"]);
  });
});
