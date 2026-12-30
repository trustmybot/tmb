// "Recommend models" on Claude Code: the pairs the adapter offers for the worker and the reviewer,
// and how the planner names another one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { MODELS } from "../../../../src/adapters/claude-code/host.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { START_ON_ANOTHER_MODEL } from "../../../../src/adapters/claude-code/models.ts";

setDefaultTimeout(30_000);

describe("the models Claude Code recommends", () => {
  test("Opus at medium effort first for the worker and the reviewer, then the others; none for another role", () => {
    for (const role of ["worker", "reviewer"]) {
      const choices = adapter.recommendModels.choices(role);
      expect(choices[0]).toMatchObject({ model: "opus", effort: "medium", label: "Opus, medium effort" });
      expect(choices[0]!.reason).toBeDefined();
      expect(choices.map((choice) => `${choice.model}:${choice.effort}`)).toEqual(["opus:medium", "opus:high", "sonnet:medium"]);
      for (const choice of choices) {
        expect(MODELS.aliases as readonly string[]).toContain(choice.model);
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
