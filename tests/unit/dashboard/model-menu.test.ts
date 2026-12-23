// The Model menu that Insights and Runs & Gates share, worked by keyboard alone: its four settings one at a time, several values
// chosen in one, each marked by a check, cleared by the setting's own All choice, and focus kept in
// the menu throughout and returned to the button on Escape.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ModelMenuStep } from "./model-menu-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const SKIN = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "theme", "skin.css");

let steps: ModelMenuStep[];

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "model-menu-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`model-menu-render.ts exited ${code}: ${err}`);
  steps = JSON.parse(out) as ModelMenuStep[];
});

const step = (name: string) => {
  const found = steps.find((s) => s.step === name);
  if (!found) throw new Error(`no step "${name}"`);
  return found;
};

describe("the Model menu by keyboard", () => {
  test("Enter opens it, and Tab reaches Vendor, then its choices", () => {
    expect(step("focus the button")).toMatchObject({ open: "false", button: "Model: All models" });
    expect(step("Enter opens")).toMatchObject({ open: "true", expanded: [], focus: "Model settings" });
    expect(step("Tab to Vendor")).toMatchObject({ focus: "Vendor: All vendors", expanded: ["vendor"], choices: ["[check] All vendors (pressed)", "Anthropic 7", "OpenAI 4", "Unknown 1"] });
    expect(step("Tab to Anthropic").focus).toBe("Anthropic 7");
  });

  test("Enter chooses several values, each marked by a check, with the menu open and focus on the choice", () => {
    expect(step("Enter picks Anthropic")).toMatchObject({ open: "true", focus: "Anthropic 7", button: "Model: Anthropic", choices: ["All vendors", "[check] Anthropic 7 (pressed)", "OpenAI 4", "Unknown 1"] });
    expect(step("Enter picks OpenAI too")).toMatchObject({ focus: "OpenAI 4", button: "Model: 2 vendors", filters: { vendor: ["Anthropic", "OpenAI"] } });
  });

  test("the arrow keys move through the open setting's choices, and between them and their tile", () => {
    expect(step("ArrowDown to Unknown").focus).toBe("Unknown 1");
    expect(step("ArrowDown wraps to All vendors").focus).toBe("All vendors");
    expect(step("ArrowUp wraps to Unknown")).toMatchObject({ focus: "Unknown 1", expanded: ["vendor"] });
    expect(step("ArrowLeft back to Vendor")).toMatchObject({ focus: "Vendor: 2 vendors", expanded: ["vendor"] });
    expect(step("ArrowRight enters at the first chosen").focus).toBe("Anthropic 7");
  });

  test("from a tile the arrow keys move through the four settings, one open at a time, runs with no effort listed as No effort", () => {
    const moves = ["ArrowDown to Family", "ArrowDown to Model", "ArrowDown to Effort", "ArrowDown wraps to Vendor"].map(step);
    expect(moves.map((s) => s.expanded)).toEqual([["family"], ["model"], ["effort"], ["vendor"]]);
    expect(moves[2]!.choices).toEqual(["[check] All efforts (pressed)", "high 2", "No effort 12"]);
  });

  test("a setting's All choice clears it", () => {
    expect(step("Enter clears the vendors")).toMatchObject({ button: "Model: All models", filters: { vendor: [] }, focus: "All vendors" });
  });

  test("the open menu follows its button when a choice moves the button along the row", () => {
    expect([step("Enter clears the vendors").menuLeft, step("Enter clears nothing, the button having moved").menuLeft]).toEqual(["300px", "260px"]);
  });

  test("Escape closes it and returns focus to the button", () => {
    expect(step("Escape closes")).toMatchObject({ open: "false", expanded: [], focus: "Model: All models" });
  });
});

test("a long summary is cut with an ellipsis on the button", () => {
  expect(readFileSync(SKIN, "utf8")).toMatch(/\.tmb-settings-menu-summary\[data-one-line\] \{[^}]*text-overflow: ellipsis/);
});
