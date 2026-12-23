// "Recommend models" on Claude Code: the pairs the adapter offers for the worker and the reviewer,
// and how the planner names another one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { MODELS } from "../../../../src/adapters/claude-code/host.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { START_ON_ANOTHER_MODEL } from "../../../../src/adapters/claude-code/models.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

describe("the models Claude Code recommends", () => {
  test("Opus at medium effort first for the worker and the reviewer, then the others; none for another role", () => {
    for (const role of ["worker", "reviewer"]) {
      const choices = adapter.recommendModels.choices(role);
      expect(choices[0]).toMatchObject({ model: "claude-opus-5-5", effort: "medium", label: "Opus, medium effort" });
      expect(choices[0]!.reason).toBeDefined();
      expect(choices.map((choice) => `${choice.model}:${choice.effort}`)).toEqual(["claude-opus-5-5:medium", "claude-opus-5-5:high", "claude-sonnet-5-5:medium"]);
      for (const choice of choices) {
        // tmb writes a full model ID, never an alias; Claude Code still takes an alias the Human types.
        expect(choice.model).toMatch(/^claude-(opus|sonnet)-\d+-\d+$/);
        expect(MODELS.aliases as readonly string[]).not.toContain(choice.model);
        expect(MODELS.efforts as readonly string[]).toContain(choice.effort!);
      }
    }
    expect(adapter.recommendModels.choices("designer")).toEqual([]);
    expect(adapter.recommendModels.choices("planner")).toEqual([]);
  });

  test("the planner is told how one Agent start names another model or effort", () => {
    expect(adapter.recommendModels.startOn).toBe(START_ON_ANOTHER_MODEL);
    expect(START_ON_ANOTHER_MODEL).toContain("`model` (an alias: opus, sonnet, haiku or fable)");
    expect(START_ON_ANOTHER_MODEL).toContain("`effort` (low, medium, high, xhigh or max)");
    expect(START_ON_ANOTHER_MODEL).toContain("Agent tool call");
  });
});
