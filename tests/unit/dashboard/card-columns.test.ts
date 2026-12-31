// Cards in two columns, each stacked on its own: which side each card takes, how far down it starts under
// the card above it, a card over both columns, one column on a narrow window, and the document's order.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const SKIN = readFileSync(path.join(WEB, "theme", "skin.css"), "utf8");
const { CardColumns, CardPlace, cardSides, cardTops } = await import(path.join(WEB, "ui", "index.ts"));
const { CARD_SIDES } = await import(path.join(WEB, "views", "insights", "Section.tsx"));
const { INSIGHT_SECTIONS } = await import(path.join(WEB, "views", "insights", "sections.ts"));

type Side = "left" | "right" | "both";
const GAP = 24;
const card = (side: Side, height: number) => ({ side, height });

describe("a card's side", () => {
  test("is left and right in turn, and from the left again after a card over both columns", () => {
    expect(cardSides([undefined, undefined, undefined, "both", undefined, undefined])).toEqual(["left", "right", "left", "both", "left", "right"]);
    expect(cardSides(["both", undefined])).toEqual(["both", "left"]);
    expect(cardSides([])).toEqual([]);
  });

  test("is its fixed one where it has one, and the next card takes the other", () => {
    expect(cardSides([undefined, "left", undefined, "right", undefined])).toEqual(["left", "left", "right", "right", "left"]);
  });

  test("puts Quality and Flow in two columns in turn but for their last card on the right, Cost with the amount per task under that per pull request, and Explore over both", () => {
    const sidesOf = (key: string): Side[] => cardSides(INSIGHT_SECTIONS.find((s: { key: string }) => s.key === key).cards.map((c: string) => CARD_SIDES[c]));
    for (const key of ["quality", "flow"]) expect(sidesOf(key)).toEqual(sidesOf(key).map((_, i, all) => (i % 2 === 0 && i < all.length - 1 ? "left" : "right")));
    expect(sidesOf("cost")).toEqual(["left", "right", "right", "left", "right"]);
    expect(sidesOf("explore")).toEqual(["both"]);
  });
});

describe("how far down a card starts", () => {
  test("is the usual gap under the card above it in its column, however tall the card beside it is", () => {
    expect(cardTops([card("left", 100), card("right", 900), card("left", 50), card("right", 10), card("left", 5)], GAP)).toEqual([0, 0, 124, 924, 198]);
  });

  test("is under both columns for a card over both, and the cards after it are under that card", () => {
    const tops = cardTops([card("left", 100), card("right", 900), card("both", 200), card("left", 50), card("right", 60)], GAP);
    expect(tops).toEqual([0, 0, 924, 1148, 1148]);
    expect(cardTops([card("left", 900), card("right", 100), card("both", 1)], GAP)[2]).toBe(924);
  });

  test("is one under another in one column, where every card is over the full width", () => {
    expect(cardTops([card("both", 10), card("both", 20), card("both", 30)], GAP)).toEqual([0, 34, 78]);
    expect(cardTops([], GAP)).toEqual([]);
  });
});

describe("the columns", () => {
  test("hold the cards in reading order, with no box and no place in the Tab order of their own", () => {
    const names = ["First", "Second", "Wide", "Several A", "Several B"];
    const place = (side: Side, ...held: string[]) => createElement(CardPlace, { key: held[0], side, id: held[0] }, held.map((name) => createElement("article", { key: name }, name)));
    const html = renderToStaticMarkup(createElement(CardColumns, null, place("left", names[0]!), place("right", names[1]!), place("both", names[2]!), place("left", names[3]!, names[4]!)));
    expect([...html.matchAll(/<article>([^<]*)/g)].map((m) => m[1])).toEqual(names);
    expect([...html.matchAll(/data-card-side="(\w+)" class="contents /g)].map((m) => m[1])).toEqual(["left", "right", "both", "left"]);
    expect(html).not.toContain("tabindex");
  });

  test("are one below 768 px, where no card is given a side or a distance", () => {
    const at = SKIN.indexOf(".tmb-card-columns {");
    const rules = SKIN.slice(at, SKIN.indexOf("/* A chart card in full screen lies", at));
    const narrow = rules.slice(0, rules.indexOf("@media"));
    expect(narrow).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(narrow).not.toMatch(/grid-column|--tmb-card-top/);
    expect([...rules.matchAll(/@media ([^{]*) \{/g)].map((m) => m[1])).toEqual(["(width >= 48rem)", "screen and (width >= 48rem)"]);
    expect(rules).not.toMatch(/(?<!-)\border:|dense/);
  });
});
