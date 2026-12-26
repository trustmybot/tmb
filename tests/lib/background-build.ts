// Watches the background build `tmb init` starts, a process nobody waits for: a preload in every bun
// child of the environment records each one's start and end, and can hold it before it builds. A test
// waits for the end before it removes the project's folder.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isProcessRunning } from "../../src/engine/platform/index.ts";

/** How long a background build may take to start or end. */
const WAIT_MS = 25_000;

export type BackgroundBuilds = {
  /** What a child's environment needs beside its own. */
  readonly env: Readonly<Record<string, string>>;
  /** How many builds started, and how many of them ended. */
  started(): number;
  ended(): number;
  /** Keeps each build started from now on waiting before it does anything, until `release`. */
  hold(): void;
  release(): void;
  /** Kills every build still running, as a crash does, and counts it as ended once it is gone. */
  kill(): Promise<void>;
  /** Resolves once `count` builds started; throws when they do not. */
  untilStarted(count: number): Promise<void>;
  /** Resolves once `count` builds started and every one ended; throws when they do not. */
  untilEnded(count: number): Promise<void>;
};

/** Watches the builds started by children that run with `env`, keeping its marks in a new folder `dir`. */
export function watchBackgroundBuilds(dir: string): BackgroundBuilds {
  mkdirSync(dir);
  const held = path.join(dir, "hold");
  const preload = path.join(dir, "preload.ts");
  writeFileSync(
    preload,
    `import { existsSync, writeFileSync } from "node:fs";
if (process.argv.includes("--behind")) {
  const mark = (name) => writeFileSync(${JSON.stringify(dir)} + "/" + name + "-" + process.pid, "");
  process.on("exit", () => mark("ended"));
  mark("started");
  while (existsSync(${JSON.stringify(held)})) Bun.sleepSync(20);
}
`,
  );
  const count = (mark: string) => readdirSync(dir).filter((name) => name.startsWith(`${mark}-`)).length;
  const until = async (done: () => boolean, what: string) => {
    const deadline = Date.now() + WAIT_MS;
    while (!done()) {
      if (Date.now() > deadline) throw new Error(`${what} within ${WAIT_MS} ms: ${count("started")} started, ${count("ended")} ended`);
      await Bun.sleep(20);
    }
  };
  return {
    env: { BUN_OPTIONS: `--preload=${preload}` },
    started: () => count("started"),
    ended: () => count("ended"),
    hold: () => writeFileSync(held, ""),
    release: () => rmSync(held, { force: true }),
    kill: async () => {
      const pids = (mark: string) => readdirSync(dir).filter((name) => name.startsWith(`${mark}-`)).map((name) => Number(name.slice(mark.length + 1)));
      const ended = pids("ended");
      for (const pid of pids("started").filter((pid) => !ended.includes(pid))) {
        process.kill(pid, "SIGKILL");
        await until(() => !isProcessRunning(pid), `the killed build ${pid} did not end`);
        writeFileSync(path.join(dir, `ended-${pid}`), "");
      }
    },
    untilStarted: (wanted) => until(() => count("started") >= wanted, `${wanted} background builds did not start`),
    untilEnded: (wanted) => until(() => count("started") >= wanted && count("ended") === count("started"), `${wanted} background builds did not end`),
  };
}
