// The Model menu that Insights and Runs & Gates share, worked by keyboard alone: its five settings one at a time, several values
// chosen in one, each marked by a check, cleared by the setting's own All choice, and focus kept in
// the menu throughout and returned to the button as it closes. The choice is held until then, and applied once.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ModelMenuStep } from "./model-menu-render.ts";
import { stepNamed } from "./steps-fixtures.ts";

setDefaultTimeout(30_000);

const SKIN = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "theme", "skin.css");

let steps: ModelMenuStep[];

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "model-menu-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`model-menu-render.ts exited ${code}: ${err}`);
  steps = JSON.parse(out) as ModelMenuStep[];
});

const step = (name: string) => stepNamed(steps, name);

describe("the Model menu by keyboard", () => {
  test("Enter opens it, and Tab reaches Vendor, then its choices", () => {
    expect(step("focus the button")).toMatchObject({ open: "false", button: "Model: All models" });
    expect(step("Enter opens")).toMatchObject({ open: "true", expanded: [], focus: "Model settings" });
    expect(step("Tab to Vendor")).toMatchObject({ focus: "Vendor: All vendors", expanded: ["vendor"], choices: ["[filled] All vendors (pressed)", "Anthropic 7", "OpenAI 4", "Not recorded 1"] });
    expect(step("Tab to Anthropic").focus).toBe("Anthropic 7");
  });

  test("Space ticks several values, each marked by a check, held in the menu with the focus on the choice", () => {
    expect(step("Space ticks Anthropic")).toMatchObject({ open: "true", focus: "Anthropic 7", button: "Model: All models", applied: 0, choices: ["All vendors", "[filled] Anthropic 7 (pressed)", "OpenAI 4", "Not recorded 1"] });
    expect(step("Space ticks OpenAI too")).toMatchObject({ focus: "OpenAI 4", button: "Model: All models", applied: 0, filters: { vendor: [] } });
  });

  test("the arrow keys move through the open setting's choices, and between them and their tile", () => {
    expect(step("ArrowDown to Not recorded").focus).toBe("Not recorded 1");
    expect(step("ArrowDown wraps to All vendors").focus).toBe("All vendors");
    expect(step("ArrowUp wraps to Not recorded")).toMatchObject({ focus: "Not recorded 1", expanded: ["vendor"] });
    expect(step("ArrowLeft back to Vendor")).toMatchObject({ focus: "Vendor: 2 vendors", expanded: ["vendor"] });
    expect(step("ArrowRight enters at the first chosen").focus).toBe("Anthropic 7");
  });

  test("from a tile the arrow keys move through the five settings, Vendor, Family, Model, Model ID and Effort, one open at a time, runs with no effort listed as No effort", () => {
    const moves = ["ArrowDown to Family", "ArrowDown to Model", "ArrowDown to Model ID", "ArrowDown to Effort", "ArrowDown wraps to Vendor"].map(step);
    expect(moves.map((s) => s.expanded)).toEqual([["family"], ["model"], ["model_id"], ["effort"], ["vendor"]]);
    expect(moves.slice(0, 3).map((s) => s.choices)).toEqual([["[filled] All families (pressed)", "Claude 7", "No model recorded 1"], ["[filled] All models (pressed)", "Opus 7", "Unknown 2", "No model recorded 1"], ["[filled] All model IDs (pressed)", "claude-opus-5-6 7"]]);
    expect(moves[3]!.choices).toEqual(["[filled] All efforts (pressed)", "high 2", "No effort 12"]);
  });

  test("each setting has an icon of its own", () => {
    const icons = step("Enter opens").icons;
    expect(icons).toHaveLength(5);
    expect(new Set(icons).size).toBe(5);
  });

  test("Enter applies all that is held at once, closes the menu and returns the focus to the button", () => {
    expect(step("ArrowDown wraps to Vendor").applied).toBe(0);
    expect(step("Enter applies")).toMatchObject({ open: "false", expanded: [], applied: 1, filters: { vendor: ["Anthropic", "OpenAI"] }, button: "Model: 2 vendors", focus: "Model: 2 vendors" });
  });
});

describe("the Model menu's held choice", () => {
  test("its settings offer what the held vendor leaves, and drop a held value it excludes", () => {
    expect(step("tick Claude").choices).toEqual(["All families", "[filled] Claude 7 (pressed)", "No model recorded 1"]);
    expect(step("Family under OpenAI")).toMatchObject({ choices: ["[filled] All families (pressed)", "GPT 4"], filters: { vendor: ["Anthropic", "OpenAI"], family: [] } });
    expect(step("Model under OpenAI").choices).toEqual(["[filled] All models (pressed)", "Sol 4"]);
    expect(step("Model ID under OpenAI").choices).toEqual(["[filled] All model IDs (pressed)", "gpt-6.2-sol 4"]);
  });

  test("the button says what is chosen at each level, from the vendor down", () => {
    expect(step("a choice at every level applies").button).toBe("Model: OpenAI · GPT · Sol · gpt-6.2-sol · high");
  });

  test("a click outside applies it in one change", () => {
    expect(step("Model ID under OpenAI").applied).toBe(1);
    expect(step("a click outside applies")).toMatchObject({ open: "false", applied: 2, filters: { vendor: ["OpenAI"], family: [] }, button: "Model: OpenAI" });
  });

  test("a setting's All choice clears it, and Escape drops that and returns the focus to the button", () => {
    expect(step("All vendors clears them")).toMatchObject({ choices: ["[filled] All vendors (pressed)", "Anthropic 7", "OpenAI 4", "Not recorded 1"], button: "Model: OpenAI" });
    expect(step("Escape drops it")).toMatchObject({ open: "false", expanded: [], applied: 2, filters: { vendor: ["OpenAI"] }, focus: "Model: OpenAI" });
  });

  test("closing with nothing changed tells the page nothing", () => {
    expect(step("its own button closes it")).toMatchObject({ open: "false", applied: 3 });
  });

  test("the button says that the vendor is what is not recorded, when only that is chosen", () => {
    expect(step("Not recorded alone applies")).toMatchObject({ applied: 3, filters: { vendor: ["~none"] }, button: "Model: Vendor not recorded" });
  });

  test("the open menu follows its button when the button moves along the row", () => {
    expect([step("All vendors clears them").menuLeft, step("clearing nothing, the button having moved").menuLeft]).toEqual(["300px", "260px"]);
  });
});

test("a long summary is cut with an ellipsis on the button", () => {
  expect(readFileSync(SKIN, "utf8")).toMatch(/\.tmb-settings-menu-summary\[data-one-line\] \{[^}]*text-overflow: ellipsis/);
});
