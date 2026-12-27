// Another writer holding a SQLite file locked, in a process of its own.
//
// It must be another process: SQLite's locks are POSIX advisory locks, which belong to the process, so a
// writer opened in the test's own process through a second copy of SQLite (bun:sqlite beside the code
// graph's native core, which links its own) does not keep that core out. On Linux the core then reads
// straight past the lock; see https://sqlite.org/howtocorrupt.html, "Multiple copies of SQLite linked
// into the same application".
const HOLDER = `
const { Database } = require("bun:sqlite");
const [file, statements] = JSON.parse(process.argv[1]);
const writer = new Database(file);
for (const statement of statements) writer.run(statement);
process.stdout.write("held\\n");
process.stdin.on("data", () => {});
process.stdin.on("end", () => {
  writer.run("ROLLBACK");
  writer.close();
  process.exit(0);
});
`;

/** A writer process holding the lock its statements took; `release` rolls its transaction back, closes it and waits for it to exit. */
export type LockedWriter = { release(): Promise<void> };

/** Opens `file` with bun:sqlite in a child process, runs `statements` there inside the transaction they begin, and resolves once they hold. */
export async function holdLocked(file: string, statements: readonly string[]): Promise<LockedWriter> {
  const child = Bun.spawn([process.execPath, "-e", HOLDER, JSON.stringify([file, statements])], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  const first = await child.stdout.getReader().read();
  if (new TextDecoder().decode(first.value).trim() !== "held") {
    child.kill();
    await child.exited;
    throw new Error(`the writer process could not take the lock on ${file}: ${await new Response(child.stderr).text()}`);
  }
  return {
    async release() {
      child.stdin.end();
      const code = await child.exited;
      if (code !== 0) throw new Error(`the writer process exited with ${code}: ${await new Response(child.stderr).text()}`);
    },
  };
}
