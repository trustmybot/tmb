// One of the processes pr-tests.test.ts has open a review at one tip: it compares the tip with the base, each run
// logged and as long as told, and prints what it found.
import { appendFileSync } from "node:fs";
import { comparePrTests } from "../../../../src/engine/gates/pr-tests.ts";

const [folder, log, tipMs, baseMs] = process.argv.slice(2);
const found = await comparePrTests({ command: "t", report: "out.xml" }, "tip", "base", folder!, async (commit) => {
  appendFileSync(log!, `${commit}\n`);
  await Bun.sleep(Number(commit === "tip" ? tipMs : baseMs));
  return { outcomes: { a: "passed" } };
});
console.log(JSON.stringify(found));
