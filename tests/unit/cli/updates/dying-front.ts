// A stand-in front for engine-front-gone.test.ts: it starts the engine that its arguments name,
// prints the engine's process id, and is killed as soon as the engine's input holds the lines of
// DYING_FRONT_SENDS, long before the engine has loaded and reads them.
import { spawn } from "node:child_process";

const [, , command, ...args] = process.argv;
if (command === undefined) throw new Error("usage: dying-front.ts <engine's command> [its arguments]");

const engine = spawn(command, args, { stdio: ["pipe", "pipe", "inherit"] });
process.stdout.write(`${engine.pid}\n`, () => {
  engine.stdin.write(process.env.DYING_FRONT_SENDS ?? "");
  // Bun calls a write's callback before the bytes are in the pipe; a turn of the event loop later they are.
  setImmediate(() => setImmediate(() => process.kill(process.pid, "SIGKILL")));
});
