// One of the processes update-lock.test.ts races for a lock: in each round it tries once to take the round's lock at
// the instant all share, prints the rounds it holds, and holds them until its stdin ends.
import path from "node:path";
import { takeLock } from "../../../../src/cli/updates/update-state.ts";

const [dir, rounds, startsAt, every] = process.argv.slice(2);
const held: number[] = [];
for (let round = 0; round < Number(rounds); round++) {
  const instant = Number(startsAt) + round * Number(every);
  await Bun.sleep(Math.max(0, instant - Date.now() - 2));
  while (Date.now() < instant);
  if (takeLock(path.join(dir!, `${round}.lock`)) !== null) held.push(round);
}
console.log(JSON.stringify(held));
await Bun.stdin.text();
