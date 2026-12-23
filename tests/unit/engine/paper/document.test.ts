// The document parser: a paper's Markdown into sections, sentences, tables, figures, captions,
// references, citations, cross-references, numbers and claim tags, each with its source line.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { parseDocument, splitClauses, type DocumentGraph } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

function parsed(markdown: string): DocumentGraph {
  const result = parseDocument(markdown);
  if (!result.ok) throw new Error(`parse failed: ${result.error.reason}`);
  return result.document;
}

const PAPER = [
  "# A Study",
  "",
  "## 1 Introduction",
  "",
  "Reviewers matter [1]. Prior work found gains [2, 3] and losses [1–3]. <!-- claim: intro-gain -->",
  "Table 1 lists the rates, e.g. Opus at .93 and Haiku at −.04.",
  "",
  "<!-- an editor's note, not prose -->",
  "```",
  "code [9] Table 9 1234",
  "```",
  "",
  "**Table 1.** *Rates by model.* Lower is better.",
  "",
  "| Model | Rate |",
  "|---|---|",
  "| Opus | .93 |",
  "",
  "![A dot plot](figures/rates.svg)",
  "",
  "**Figure 1.** *The rates.* See Section 1.",
  "",
  "It cost $23.30 per review, 45% of the budget, with difference .039, 95% CI [−.034, .132]. <!-- claim: cost, budget -->",
  "",
  "## References",
  "",
  "[1] First Author. 2024. A paper.",
  "",
  "[2] Second Author. 2025. Another paper.",
  "",
  "[3] Third Author. 2026. A third.",
].join("\n");

describe("parseDocument", () => {
  const document = parsed(PAPER);

  test("gives the sections with their level, title and line", () => {
    expect(document.sections).toEqual([
      { level: 1, title: "A Study", line: 1 },
      { level: 2, title: "1 Introduction", line: 3 },
      { level: 2, title: "References", line: 25 },
    ]);
  });

  test("splits sentences on their ends, not on decimals or e.g., each in its section with its line", () => {
    const prose = document.sentences.filter((sentence) => sentence.kind === "prose").map(({ text, line, section }) => ({ text, line, section }));
    expect(prose).toEqual([
      { text: "Reviewers matter [1].", line: 5, section: 1 },
      { text: "Prior work found gains [2, 3] and losses [1–3].", line: 5, section: 1 },
      { text: "Table 1 lists the rates, e.g. Opus at .93 and Haiku at −.04.", line: 6, section: 1 },
      { text: "It cost $23.30 per review, 45% of the budget, with difference .039, 95% CI [−.034, .132].", line: 23, section: 1 },
    ]);
  });

  test("leaves fenced code and HTML comments out of the prose", () => {
    expect(document.sentences.some((sentence) => sentence.text.includes("code") || sentence.text.includes("editor"))).toBe(false);
    expect(document.citations.some((citation) => citation.numbers.includes(9))).toBe(false);
    expect(document.numbers.some((number) => number.value === 1234)).toBe(false);
  });

  test("gives tables, figures and captions with their lines", () => {
    expect(document.tables).toEqual([{ line: 15, endLine: 17, rows: [["Model", "Rate"], ["Opus", ".93"]] }]);
    expect(document.figures).toEqual([{ line: 19, alt: "A dot plot", src: "figures/rates.svg" }]);
    expect(document.captions.map(({ kind, number, line }) => ({ kind, number, line }))).toEqual([
      { kind: "table", number: 1, line: 13 },
      { kind: "figure", number: 1, line: 21 },
    ]);
    expect(document.sentences.filter((sentence) => sentence.kind === "caption").map((sentence) => sentence.text)).toEqual(["*Rates by model.*", "Lower is better.", "*The rates.*", "See Section 1."]);
  });

  test("gives the numbered reference list under the References heading", () => {
    expect(document.references).toEqual([
      { number: 1, line: 27, text: "First Author. 2024. A paper." },
      { number: 2, line: 29, text: "Second Author. 2025. Another paper." },
      { number: 3, line: 31, text: "Third Author. 2026. A third." },
    ]);
    expect(document.sentences.filter((sentence) => sentence.line >= 27).every((sentence) => sentence.kind === "reference")).toBe(true);
  });

  test("gives citations as single numbers, lists and ranges, with their lines", () => {
    expect(document.citations.map(({ line, numbers }) => ({ line, numbers }))).toEqual([
      { line: 5, numbers: [1] },
      { line: 5, numbers: [2, 3] },
      { line: 5, numbers: [1, 2, 3] },
    ]);
  });

  test("gives cross-references to tables, figures and sections, never a caption's own label", () => {
    expect(document.crossReferences.map(({ kind, target, line }) => ({ kind, target, line }))).toEqual([
      { kind: "table", target: "1", line: 6 },
      { kind: "section", target: "1", line: 21 },
    ]);
  });

  test("gives every number with its format and line; .93 and −.04 are numbers", () => {
    const numbers = document.numbers.filter((number) => number.line !== 27 && number.line !== 29 && number.line !== 31).map(({ text, value, format, inInterval, line }) => ({ text, value, format, inInterval, line }));
    expect(numbers).toEqual([
      { text: ".93", value: 0.93, format: "apa_decimal", inInterval: false, line: 6 },
      { text: "−.04", value: -0.04, format: "apa_decimal", inInterval: false, line: 6 },
      { text: ".93", value: 0.93, format: "apa_decimal", inInterval: false, line: 17 },
      { text: "$23.30", value: 23.3, format: "money", inInterval: false, line: 23 },
      { text: "45%", value: 45, format: "percentage", inInterval: false, line: 23 },
      { text: ".039", value: 0.039, format: "apa_decimal", inInterval: false, line: 23 },
      { text: "95%", value: 95, format: "percentage", inInterval: false, line: 23 },
      { text: "−.034", value: -0.034, format: "apa_decimal", inInterval: true, line: 23 },
      { text: ".132", value: 0.132, format: "apa_decimal", inInterval: true, line: 23 },
    ]);
  });

  test("tells integers and decimals apart, and does not read a section number or an RQ label as a number", () => {
    const document = parsed("## 4.2 RQ1 Results\n\nOf 1,710 reviews, 12 passed at 0.5 effort in RQ1.");
    expect(document.numbers.map(({ text, format }) => ({ text, format }))).toEqual([
      { text: "1,710", format: "integer" },
      { text: "12", format: "integer" },
      { text: "0.5", format: "decimal" },
    ]);
  });

  test("tags the sentence a claim tag ends, several ids comma-separated, with the tag's line", () => {
    const at = (start: string) => document.sentences.findIndex((sentence) => sentence.text.startsWith(start));
    const end = (start: string) => document.sentences[at(start)]!.text.length;
    expect(document.claimTags).toEqual([
      { id: "intro-gain", line: 5, sentence: at("Prior work"), at: end("Prior work") },
      { id: "cost", line: 23, sentence: at("It cost"), at: end("It cost") },
      { id: "budget", line: 23, sentence: at("It cost"), at: end("It cost") },
    ]);
    expect(document.sentences.find((sentence) => sentence.text.startsWith("Prior work"))?.claims).toEqual(["intro-gain"]);
  });

  test("records where a tag sits in its sentence's text: inside a clause at its offset, after the sentence or on the next line at the text's end", () => {
    const document = parsed("Alpha was lower <!-- claim: a -->; Beta was higher. <!-- claim: b -->\n\nGamma held.\n<!-- claim: c -->");
    expect(document.sentences.map((sentence) => sentence.text)).toEqual(["Alpha was lower ; Beta was higher.", "Gamma held."]);
    expect(document.claimTags).toEqual([
      { id: "a", line: 1, sentence: 0, at: 16 },
      { id: "b", line: 1, sentence: 0, at: 34 },
      { id: "c", line: 4, sentence: 1, at: 11 },
    ]);
  });

  test("keeps a sentence that wraps across lines whole, at the line it starts on, and tags it from the next line", () => {
    const document = parsed("Intro.\n\nThe rate fell\nby half, as expected.\n<!-- claim: halved -->");
    expect(document.sentences.map(({ text, line, claims }) => ({ text, line, claims }))).toEqual([
      { text: "Intro.", line: 1, claims: [] },
      { text: "The rate fell by half, as expected.", line: 3, claims: ["halved"] },
    ]);
  });

  test("does not split on et al. or vs.", () => {
    expect(parsed("Smith et al. Found it vs. Jones. Then more.").sentences.map((sentence) => sentence.text)).toEqual(["Smith et al. Found it vs. Jones.", "Then more."]);
  });

  test("fails, saying why and where, when the source gives no document graph", () => {
    expect(parseDocument("Text.\n\n```\nnever closed")).toEqual({ ok: false, error: { line: 3, reason: expect.stringContaining("never closed") } });
    expect(parseDocument("Text.\n<!-- open\nstill open")).toEqual({ ok: false, error: { line: 2, reason: expect.stringContaining("never closed") } });
    expect(parseDocument("Text. <!-- claim: a, -->")).toEqual({ ok: false, error: { line: 1, reason: expect.stringContaining("empty id") } });
    expect(parseDocument("<!-- claim: a -->\n\nText.")).toEqual({ ok: false, error: { line: 1, reason: expect.stringContaining("follows no sentence") } });
  });
});

describe("splitClauses", () => {
  const texts = (text: string) => splitClauses(text).map((clause) => clause.text);

  test("splits at semicolons, colons and a comma before a conjunction, and nowhere else", () => {
    expect(texts("Alpha was lower; Beta was higher: Gamma held, and Delta fell, while Epsilon rose.")).toEqual(["Alpha was lower", " Beta was higher", " Gamma held", " and Delta fell", " while Epsilon rose."]);
    expect(texts("Across 300 runs, Alpha was lowest, Beta second.")).toEqual(["Across 300 runs, Alpha was lowest, Beta second."]);
  });

  test("keeps a parenthetical, a bracket and a ratio in their clause, and a conjunction must be a whole word", () => {
    expect(texts("Alpha was lowest (.71; 120 runs) at a 3:1 split, andante [a; b].")).toEqual(["Alpha was lowest (.71; 120 runs) at a 3:1 split, andante [a; b]."]);
  });

  test("keeps each clause's offsets in the sentence", () => {
    expect(splitClauses("A; B")).toEqual([
      { start: 0, end: 1, text: "A" },
      { start: 2, end: 4, text: " B" },
    ]);
  });
});
