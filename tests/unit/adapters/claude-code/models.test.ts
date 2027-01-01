// "Recommend models" on Claude Code: the pairs the adapter offers for the worker and the reviewer,
// and how the planner names another one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { claudeModelFamily, isSettingWord, MODELS } from "../../../../src/adapters/claude-code/host.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { START_ON_ANOTHER_MODEL } from "../../../../src/adapters/claude-code/models.ts";

setDefaultTimeout(30_000);

describe("the family of a model Claude Code names", () => {
  test("is read from an alias, an Anthropic ID and a cloud provider's", () => {
    for (const id of ["opus", "opus[1m]", "claude-opus-5-6", "claude-opus-5-6[1m]", "claude-opus-4-5@20251101", "claude-3-opus-20240229", "anthropic.claude-opus-5-6-v1", "us.anthropic.claude-opus-5-6-v1:0", "us-gov.anthropic.claude-opus-4-1-20250805-v1:0", "claude-3-5-opus-v2@20241022"]) {
      expect([id, claudeModelFamily(id)]).toEqual([id, "opus"]);
    }
  });

  test("is unknown for a name of another form, and for a word that names no one family", () => {
    for (const id of ["team-large", "opusplan", "opusplan[1m]", "default", "sol"]) expect([id, claudeModelFamily(id)]).toEqual([id, undefined]);
    expect(["opusplan", "default", "best", "opusplan[1m]", "opus", "team-large"].filter(isSettingWord)).toEqual(["default"]);
  });
});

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
