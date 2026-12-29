// A render script's report arrives whole, however large it is and however late its reader starts.
import { expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

setDefaultTimeout(30_000);

const HELPER = path.join(import.meta.dir, "..", "..", "lib", "print-report.ts");
const REPORT_LENGTH = 3_000_000;
const READER_WAITS_MS = 500;

test("a report of a few MB arrives whole when its reader waits before reading and the script exits at once", async () => {
  const script = `
    import { printReport } from ${JSON.stringify(HELPER)};
    await printReport({ text: "x".repeat(${REPORT_LENGTH}), last: "end" });
    process.exit(0);
  `;
  const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" });
  await Bun.sleep(READER_WAITS_MS);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  expect({ code, err }).toEqual({ code: 0, err: "" });
  const report = JSON.parse(out) as { text: string; last: string };
  expect({ length: report.text.length, last: report.last }).toEqual({ length: REPORT_LENGTH, last: "end" });
});
