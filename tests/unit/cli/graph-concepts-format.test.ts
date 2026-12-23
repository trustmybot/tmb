// `tmb graph concepts` prints a concept's design page on a line of its own, and no line for a
// concept with none (trustmybot/tmb#471).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { formatConcepts } from "../../../src/cli/commands/graph.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

/** The graph's answer for one verified flow concept each, with the design page given. */
function answer(...pages: (string | null)[]): Parameters<typeof formatConcepts>[0] {
  const concepts = pages.map((designPage, index) => ({
    name: `Checkout ${index}`,
    kind: "flow",
    status: "verified",
    statusReason: null,
    body: "An order is charged, then saved.",
    anchors: [{ path: "src/checkout.ts", qualifiedName: "chargeCard", present: true }],
    designPage,
  }));
  const freshness = { layer: "base", commit: "0".repeat(40), newerReader: null, broughtForwardFrom: null, readerChanged: false, task: null, feature: null };
  return { freshness, concepts } as unknown as Parameters<typeof formatConcepts>[0];
}

describe("tmb graph concepts and a concept's design page", () => {
  test("a page, with or without a #heading, is printed on its own line", () => {
    const listed = formatConcepts(answer("docs/design/checkout.md", "docs/design/checkout.md#order-of-steps"));
    expect(listed).toContain("design page: docs/design/checkout.md\n");
    expect(listed).toContain("design page: docs/design/checkout.md#order-of-steps");
  });

  test("a concept with no page shows no page line", () => {
    expect(formatConcepts(answer(null))).not.toContain("design page");
  });
});
