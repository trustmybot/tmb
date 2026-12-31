// The usage of a run or session on a local model server, whose host's transcript can name several models.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { costUnderModel, type UsagePart } from "../../../../src/engine/record/index.ts";

setDefaultTimeout(30_000);

const LOCAL = "local-m";
const MORNING = "2026-12-21T10:00:00.000Z";
const EVENING = "2026-12-21T20:00:00.000Z";
const NEXT_DAY = "2026-12-22T10:00:00.000Z";
const NO_TOKENS = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

const part = (over: Partial<UsagePart>): UsagePart => ({ firstUsedAt: MORNING, tier: "standard", region: null, promptOver: null, promptUpTo: 100_000, ...NO_TOKENS, ...over });

describe("costUnderModel", () => {
  test("adds every counter up in one entry, from the first use to the last", () => {
    const cost = [
      { model: "a", inputTokens: 1, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 4000, firstUsedAt: EVENING, lastUsedAt: NEXT_DAY },
      { model: "b", inputTokens: 5, outputTokens: 60, cacheReadTokens: 700, cacheWriteTokens: 8000, firstUsedAt: MORNING, lastUsedAt: EVENING },
      { model: "c", inputTokens: 1, outputTokens: 1, cacheReadTokens: 1, cacheWriteTokens: 1 },
    ];
    expect(costUnderModel(cost, LOCAL)).toStrictEqual([{ model: LOCAL, inputTokens: 7, outputTokens: 81, cacheReadTokens: 1001, cacheWriteTokens: 12_001, firstUsedAt: MORNING, lastUsedAt: NEXT_DAY }]);
  });

  test("adds up the parts of one kind, keeps the others apart by time, and changes nothing it was given", () => {
    const cost = [
      { model: "a", ...NO_TOKENS, inputTokens: 15, cacheWriteTokens: 9, parts: [part({ firstUsedAt: EVENING, inputTokens: 10, cacheWriteTokens: 9, cacheWrites: { "5m": 4, "1h": 3 } }), part({ firstUsedAt: NEXT_DAY, inputTokens: 5 })] },
      { model: "b", ...NO_TOKENS, inputTokens: 7, outputTokens: 8, cacheReadTokens: 6, cacheWriteTokens: 2, parts: [part({ inputTokens: 7, outputTokens: 8, cacheReadTokens: 6, cacheWriteTokens: 2, cacheWrites: { "5m": 2 } })] },
    ];
    const given = structuredClone(cost);
    expect(costUnderModel(cost, LOCAL)).toStrictEqual([{
      model: LOCAL, inputTokens: 22, outputTokens: 8, cacheReadTokens: 6, cacheWriteTokens: 11,
      parts: [part({ inputTokens: 17, outputTokens: 8, cacheReadTokens: 6, cacheWriteTokens: 11, cacheWrites: { "5m": 6, "1h": 3 } }), part({ firstUsedAt: NEXT_DAY, inputTokens: 5 })],
    }]);
    expect(cost).toStrictEqual(given);
  });

  test.each<[string, Partial<UsagePart>]>([
    ["day", { firstUsedAt: NEXT_DAY }],
    ["tier", { tier: "batch" }],
    ["region", { region: "us" }],
    ["lower prompt limit", { promptOver: 50_000 }],
    ["upper prompt limit", { promptUpTo: 200_000 }],
  ])("keeps parts of another %s apart", (_, other) => {
    const cost = [part({ inputTokens: 1 }), part({ inputTokens: 2, ...other })].map((only, i) => ({ model: `m-${i}`, ...NO_TOKENS, inputTokens: only.inputTokens, parts: [only] }));
    const [usage] = costUnderModel(cost, LOCAL);
    expect(usage!.parts!.map(({ inputTokens }) => inputTokens).sort()).toEqual([1, 2]);
  });

  test("has no parts when an entry that used tokens has none, and keeps them past one that used none", () => {
    const split = { model: "a", ...NO_TOKENS, inputTokens: 3, parts: [part({ inputTokens: 3 })] };
    expect(costUnderModel([split, { model: "b", ...NO_TOKENS, outputTokens: 1 }], LOCAL)).toStrictEqual([{ model: LOCAL, ...NO_TOKENS, inputTokens: 3, outputTokens: 1 }]);
    expect(costUnderModel([split, { model: "b", ...NO_TOKENS }], LOCAL)).toStrictEqual([{ ...split, model: LOCAL }]);
  });

  test("renames a single entry, and leaves an empty cost empty", () => {
    const only = { model: "a", ...NO_TOKENS, inputTokens: 3, firstUsedAt: MORNING, lastUsedAt: EVENING, parts: [part({ inputTokens: 3 })] };
    expect(costUnderModel([only], LOCAL)).toStrictEqual([{ ...only, model: LOCAL }]);
    expect(costUnderModel([], LOCAL)).toEqual([]);
  });
});
