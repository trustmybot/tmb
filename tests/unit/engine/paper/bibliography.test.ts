// The bibliography's norms (PAPER_REVIEW.md section 10.6): an entry that is the paper itself, two entries
// for one work, an entry no citation names and an entry missing a required field, each reported only
// when norms.bibliography declares the check, and every one listed as skipped without the declaration.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { checkNorms, type NormCheck, reviewStructure, validateRegistry } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const BIBLIOGRAPHY_NORMS = ["reporting_standard.bibliography_self_entry", "reporting_standard.bibliography_duplicate_entry", "reporting_standard.bibliography_uncited_entry", "reporting_standard.bibliography_missing_field"];

const PAPER = [
  "# Counting Herons on Small Lakes",
  "",
  "## Introduction",
  "",
  "Earlier counts used drones [1], and our own preprint [2] gave a first estimate.",
  "A survey of wading birds [3] and its reprint [4] set the method.",
  "",
  "## References",
  "",
  "[1] Okafor, B. (2019). Drone counts of wading birds. *Journal of Field Ornithology*, 4(2), 10–19. https://doi.org/10.5555/jfo.2019.12",
  "[2] Lindqvist, M., & Okafor, B. (2025). Counting herons on small lakes! arXiv:2501.01234",
  "[3] Moreau, C. (2018). A survey of wading birds. *Avian Methods*, 2, 1–9. https://doi.org/10.5555/am.2018.3",
  "[4] Moreau, C. (2020). A Survey of Wading-Birds. *Avian Methods Reprints*, 1, 5–13.",
  "[5] Vance, D. A census never cited. *Lake Notes*.",
  "",
].join("\n");

function checked(norms: Record<string, unknown> | undefined, markdown = PAPER): NormCheck {
  const review = reviewStructure(markdown, { claims: [], ...(norms === undefined ? {} : { norms }) });
  if (!review.ok) throw new Error(review.error.reason);
  return checkNorms(review, { propagation: [] });
}

const findingsOf = (check: NormCheck, norm: string) => check.findings.filter((finding) => finding.norm === norm).map(({ subject, sites }) => ({ subject, sites }));
const OWN = { title: "Counting Herons on Small Lakes", authors: ["Lindqvist"] };

describe("the bibliography's norms", () => {
  test("an entry whose folded title is the paper's own is reported as the paper cited as another work", () => {
    const check = checked({ bibliography: OWN });
    expect(findingsOf(check, "reporting_standard.bibliography_self_entry")).toEqual([{ subject: "[2]", sites: [11] }]);
    expect(check.findings.find((finding) => finding.norm === "reporting_standard.bibliography_self_entry")!.detail).toContain("the paper's own title");
  });

  test("with authors given, an entry of the same title by none of them is not the paper", () => {
    expect(findingsOf(checked({ bibliography: { ...OWN, authors: ["Nakamura"] } }), "reporting_standard.bibliography_self_entry")).toEqual([]);
  });

  test("an entry carrying one of the paper's own identifiers is the paper, whatever its title", () => {
    const check = checked({ bibliography: { title: "Another title", identifiers: ["arXiv:2501.01234v2"] } });
    expect(findingsOf(check, "reporting_standard.bibliography_self_entry")).toEqual([{ subject: "[2]", sites: [11] }]);
  });

  test("two entries with one folded title or one DOI are a duplicate, reported once on the later entry", () => {
    const markdown = PAPER.replace("Vance, D. A census never cited. *Lake Notes*.", "Okafor, B. (2021). Another title. https://doi.org/10.5555/JFO.2019.12.");
    const check = checked({ bibliography: OWN }, markdown);
    expect(findingsOf(check, "reporting_standard.bibliography_duplicate_entry")).toEqual([
      { subject: "[4]", sites: [13] },
      { subject: "[5]", sites: [14] },
    ]);
    const details = check.findings.filter((finding) => finding.norm === "reporting_standard.bibliography_duplicate_entry").map((finding) => finding.detail);
    expect(details[0]).toContain("[3]");
    expect(details[1]).toContain("10.5555/jfo.2019.12");
  });

  test("an entry no citation names is reported", () => {
    expect(findingsOf(checked({ bibliography: OWN }), "reporting_standard.bibliography_uncited_entry")).toEqual([{ subject: "[5]", sites: [14] }]);
  });

  test("an uncited entry is reported once: by the norm when it declares the uncited check, else by the structural uncited_reference", () => {
    const structuralUncited = (norms: Record<string, unknown> | undefined) => {
      const review = reviewStructure(PAPER, { claims: [], ...(norms === undefined ? {} : { norms }) });
      if (!review.ok) throw new Error(review.error.reason);
      return review.findings.filter((finding) => finding.type === "uncited_reference").map(({ subject, sites }) => ({ subject, sites }));
    };
    expect(structuralUncited({ bibliography: OWN })).toEqual([]);
    expect(findingsOf(checked({ bibliography: OWN }), "reporting_standard.bibliography_uncited_entry")).toEqual([{ subject: "[5]", sites: [14] }]);
    expect(structuralUncited({ bibliography: { ...OWN, checks: ["uncited_entry"] } })).toEqual([]);
    expect(structuralUncited({ bibliography: { ...OWN, checks: ["self_entry"] } })).toEqual([{ subject: "[5]", sites: [14] }]);
    expect(structuralUncited(undefined)).toEqual([{ subject: "[5]", sites: [14] }]);
    expect(structuralUncited({ bibliography: { title: "" } })).toEqual([{ subject: "[5]", sites: [14] }]);
  });

  test("an entry missing a field the declaration requires is reported, naming the field", () => {
    const check = checked({ bibliography: { ...OWN, required_fields: ["year", "doi"] } });
    const missing = check.findings.filter((finding) => finding.norm === "reporting_standard.bibliography_missing_field").map(({ subject, detail }) => `${subject} ${detail.includes("year") ? "year" : ""} ${detail.includes("doi") ? "doi" : ""}`.trim());
    expect(missing).toEqual(["[2]  doi", "[4]  doi", "[5] year doi"]);
  });

  test("by default the required fields are the title and the year", () => {
    expect(findingsOf(checked({ bibliography: OWN }), "reporting_standard.bibliography_missing_field")).toEqual([{ subject: "[5]", sites: [14] }]);
  });

  test("only the checks the declaration lists run; the others are listed as skipped", () => {
    const check = checked({ bibliography: { ...OWN, checks: ["uncited_entry"] } });
    expect(check.findings.map((finding) => finding.norm)).toEqual(["reporting_standard.bibliography_uncited_entry"]);
    expect(check.skipped.filter((skipped) => skipped.norm.includes("bibliography")).map((skipped) => skipped.norm)).toEqual([
      "reporting_standard.bibliography_self_entry",
      "reporting_standard.bibliography_duplicate_entry",
      "reporting_standard.bibliography_missing_field",
    ]);
  });

  test("with no norms.bibliography every bibliography rule is listed as skipped and none reports", () => {
    const check = checked(undefined);
    expect(check.findings.filter((finding) => BIBLIOGRAPHY_NORMS.includes(finding.norm))).toEqual([]);
    const skipped = check.skipped.filter((held) => BIBLIOGRAPHY_NORMS.includes(held.norm));
    expect(skipped.map((held) => held.norm)).toEqual(BIBLIOGRAPHY_NORMS);
    expect(skipped[0]!.reason).toBe("the registry sets no norm setting bibliography");
  });

  test("a malformed declaration is a registry defect naming the field, and its rules are skipped", () => {
    for (const bibliography of [{}, { title: "" }, { title: "T", authors: "Lee" }, { title: "T", checks: ["spelling"] }, { title: "T", required_fields: ["colour"] }, { title: "T", identifiers: [3] }]) {
      const validation = validateRegistry({ claims: [], norms: { bibliography } });
      expect(validation.defects.map((defect) => defect.subject)).toEqual(["norms.bibliography"]);
      expect(checked({ bibliography }).skipped.filter((held) => BIBLIOGRAPHY_NORMS.includes(held.norm)).map((held) => held.reason)).toEqual(BIBLIOGRAPHY_NORMS.map(() => "the registry's norm setting bibliography is malformed"));
    }
  });
});
