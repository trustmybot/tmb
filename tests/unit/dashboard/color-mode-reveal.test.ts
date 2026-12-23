// Switching Day and Night: one switch is one transition and one change of mode, a choice made while
// it runs waits for its end, and there is no animation under reduced motion or without the API.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { RevealReport, RevealVariant } from "./color-mode-reveal-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

function render(variant: RevealVariant): RevealReport {
  const result = Bun.spawnSync([process.execPath, path.join(import.meta.dir, "color-mode-reveal-render.ts"), variant]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString()) as RevealReport;
}

const STILL = { transitions: 0, modes: [], animations: 0 };

describe("a switch between Day and Night", () => {
  const report = render("reveal");

  test("starts one transition, changes the mode once and grows one circle", () => {
    expect(report["Night"]).toEqual({ transitions: 1, modes: ["dark"], animations: 1, marked: true });
  });

  test("lets no other switch start or change the mode while it runs", () => {
    expect(report["Day, Night and Day while the reveal runs"]).toEqual({ ...STILL, marked: true });
  });

  test("is followed by one switch to the newest choice made while it ran", () => {
    expect(report["the first reveal ends"]).toEqual({ transitions: 1, modes: ["light"], animations: 1, marked: true });
  });

  test("is followed by nothing when the newest choice is already on show", () => {
    expect(report["Night then Day again while the second runs"]).toEqual({ ...STILL, marked: true });
    expect(report["the second reveal ends"]).toEqual({ ...STILL, marked: false });
    expect(report["Day while it is Day"]).toEqual({ ...STILL, marked: false });
  });
});

describe.each(["reduced-motion", "no-api"] as const)("a switch with %s", (variant) => {
  test("changes the mode at once, with no transition and no animation", () => {
    const report = render(variant);
    expect(report["Night"]).toEqual({ ...STILL, modes: ["dark"], marked: false });
    expect(report["Day while it is Day"]).toEqual({ ...STILL, marked: false });
  });
});
