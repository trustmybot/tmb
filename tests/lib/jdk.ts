// The Java tests that compare the code graph with javac's own parser need a JDK on PATH. A
// developer machine with none skips them; CI sets TMB_REQUIRE_JDK so a missing JDK fails them
// instead of letting them skip unseen.
import { test } from "bun:test";
import { spawnSync } from "node:child_process";

/** Whether `java -version` runs. */
export const javaFound: boolean = spawnSync("java", ["-version"], { encoding: "utf8" }).status === 0;

/** Whether this run must have a JDK: TMB_REQUIRE_JDK set to any non-empty value. */
export const jdkRequired: boolean = (process.env.TMB_REQUIRE_JDK ?? "") !== "";

/**
 * A test that needs java on PATH. With java it runs when `ready` holds (default true), and skips
 * otherwise. Without java it skips, unless TMB_REQUIRE_JDK is set: then it fails, naming the
 * missing JDK.
 */
export function jdkTest(name: string, fn: () => void | Promise<void>, ready = true): void {
  const runs = javaFound ? ready : jdkRequired;
  test.skipIf(!runs)(name, () => {
    if (!javaFound) {
      throw new Error("TMB_REQUIRE_JDK is set but `java -version` fails: no JDK on PATH. Install a JDK, or unset TMB_REQUIRE_JDK to skip the javac tests.");
    }
    return fn();
  });
}
