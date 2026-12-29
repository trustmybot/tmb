// The amounts beside Insights' token figures: which runs an amount covers and what no statistic is taken
// over, and how a chart drawn in either measure titles itself and says the other one.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { CircleDollarSign, Coins } from "lucide-react";
import type { HeldAmount } from "../../../src/dashboard/record/amounts.ts";
import { amountChange, amountValues, usageAmountOf } from "../../../src/dashboard/record/insights.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { pricedAt, unpriced } from "./usage-amounts.ts";

setDefaultTimeout(30_000);

const held = (low: number, currency = "USD", high = low, partial = false) => ({ totals: [{ currency, low, high }], partial, source: "computed" as const });
const UNPRICED = { totals: [], partial: true, source: null };
const ofRun = (amount: HeldAmount | null) => ({ session: null, amount });
const ofSession = (session: number, amount: HeldAmount | null) => ({ session, amount });

describe("what an amount covers", () => {
  test("runs with no price add nothing and count as not priced; a run priced in part is counted and said", () => {
    expect(usageAmountOf([ofRun(held(2)), ofRun(held(3)), ofRun(null)])).toEqual(pricedAt(5, 2, 3));
    expect(usageAmountOf([ofRun(held(2, "USD", 2, true)), ofRun(null)])).toEqual(pricedAt(2, 1, 2, { partial: true }));
    expect(usageAmountOf([ofRun(UNPRICED), ofRun(null)])).toMatchObject({ totals: [], runs: 2, priced: 0 });
  });

  test("a main session of several models counts once, apart from the runs, and is priced in part when one model has no price", () => {
    expect(usageAmountOf([ofRun(held(1)), ofSession(1, held(2)), ofSession(1, held(4)), ofSession(2, null)])).toEqual(pricedAt(7, 1, 1, { sessions: 2, pricedSessions: 1 }));
    expect(usageAmountOf([ofSession(1, held(2)), ofSession(1, null)])).toEqual(pricedAt(2, 0, 0, { sessions: 1, pricedSessions: 1, partial: true }));
  });

  test("counts the runs and the main sessions whose amount is an estimate, a session of several models once", () => {
    const estimate = (low: number) => ({ ...held(low), source: "estimate" as const });
    expect(usageAmountOf([ofRun(estimate(1)), ofRun(held(1)), ofRun(null), ofSession(1, estimate(2)), ofSession(1, estimate(4))])).toEqual(
      pricedAt(8, 2, 3, { estimates: 1, sessions: 1, pricedSessions: 1, estimatedSessions: 1 }),
    );
  });

  test("currencies are never added together, ranked or compared", () => {
    expect(usageAmountOf([ofRun(held(1)), ofRun(held(9, "CNY"))]).totals).toHaveLength(2);
    expect(amountValues([held(1), held(9, "CNY")])).toEqual([null, null]);
    expect(amountValues([held(1), null, held(3)])).toEqual([1, null, 3]);
    const figure = (currency: string) => ({ value: 1, interval: null, count: 20, tally: usageAmountOf([ofRun(held(1, currency))]) });
    expect(amountChange(figure("USD") as never, figure("CNY") as never)).toEqual({ kind: "currencies_differ" });
  });
});

describe("how the page says it", async () => {
  // Imported by a computed path: the tests' tsconfig has no JSX setting for a .tsx import.
  const { amountCells, amountState, amountTip, coverageWords, MEASURE_CHOICES, measureChange, measureOf, usageView } = await import(path.join(REPO_ROOT, "src", "dashboard", "web", "views", "insights", "measure.ts"));
  const used = { outputTokens: 1200, amount: pricedAt(4.5, 2, 3) };

  test("the measure is read from the address, Tokens by default and left out of it", () => {
    expect(["", "measure=amount", "measure=euros"].map((query) => measureOf(new URLSearchParams(query)))).toEqual(["tokens", "amount", "tokens"]);
    expect([measureChange("amount"), measureChange("tokens")]).toEqual([{ measure: "amount" }, { measure: null }]);
  });

  test("tokens have the coins icon and money the circled dollar sign", () => {
    expect(MEASURE_CHOICES.map(({ value, icon }: { value: string; icon: unknown }) => [value, icon])).toEqual([["tokens", Coins], ["amount", CircleDollarSign]]);
  });

  test("whichever measure is drawn, the tooltip adds the other one and what the amount covers", () => {
    const [tokens, amount] = [usageView("tokens", used.amount), usageView("amount", used.amount)];
    expect([tokens.valueOf(used), tokens.other(used)]).toEqual([1200, "amount USD 4.50, 2 of 3 runs priced"]);
    expect([amount.valueOf(used), amount.format(4.5), amount.other(used)]).toEqual([4.5, "USD 4.50", "2 of 3 runs priced, 1,200 output tokens"]);
    expect([tokens.otherBesideCoverage(used), amount.otherBesideCoverage(used)]).toEqual(["amount USD 4.50, 2 of 3 runs priced", "1,200 output tokens"]);
    expect(amountTip(unpriced(3))).toBe("no amount, 0 of 3 runs priced");
  });

  test("a sum with an estimate says so once in a card's remark, and in the tooltip and the table where there is no remark", () => {
    const amount = pricedAt(4.5, 3, 5, { estimates: 2, sessions: 1, pricedSessions: 1, estimatedSessions: 1 });
    const coverage = "3 of 5 runs and 1 of 1 main session priced";
    expect(amountState(amount).coverage).toBe(`${coverage}. An estimate: 2 of 3 priced runs and 1 of 1 priced main session are estimates`);
    expect(usageView("amount", amount).other({ outputTokens: 1200, amount })).toBe(`${coverage}, 1,200 output tokens`);
    expect(usageView("tokens", amount).other({ outputTokens: 1200, amount })).toBe(`amount USD 4.50 est., ${coverage}`);
    expect(amountCells(amount)).toEqual(["USD 4.50", `${coverage}, 3 of them estimates`]);
    expect(amountState(pricedAt(4.5, 3)).coverage).toBe("3 of 3 runs priced");
  });

  test("coverage names runs and main sessions apart", () => {
    expect(coverageWords(pricedAt(1, 23, 261))).toBe("23 of 261 runs priced");
    expect(coverageWords(pricedAt(1, 0, 0, { sessions: 3, pricedSessions: 1 }))).toBe("1 of 3 main sessions priced");
    expect(coverageWords(pricedAt(1, 2, 4, { sessions: 1, pricedSessions: 1, partial: true }))).toBe("2 of 4 runs and 1 of 1 main session priced, some of their tokens with no price");
  });

  test("a card with nothing priced or several currencies has words in place of its chart, and one priced draws", () => {
    expect(amountState(unpriced(4))).toMatchObject({ empty: true, coverage: "0 of 4 runs priced", emptyText: "No amount to show: nothing here has a price" });
    const mixed = { ...pricedAt(1, 2), totals: [{ currency: "USD", low: 1, high: 1 }, { currency: "CNY", low: 7, high: 7 }] };
    expect(amountState(mixed)).toMatchObject({ empty: true, emptyText: "Amounts in USD and CNY are never added together" });
    expect(amountState(pricedAt(1, 2, 5)).empty).toBeUndefined();
    const range = { ...pricedAt(1, 1), totals: [{ currency: "USD", low: 1, high: 2 }] };
    expect(amountState(range).coverage).toContain("the lowest amount is drawn");
  });
});
