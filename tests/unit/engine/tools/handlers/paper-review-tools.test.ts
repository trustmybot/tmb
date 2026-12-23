// paper_scan, paper_evaluate and paper_compare: the Human's and the planner's (paper.review); they read the paper,
// its registry and its data at one commit through git, write only their out folder, the same bytes each
// run; with since paper_evaluate lists the claims whose fingerprint changed, and paper_compare writes the
// difference of the review at two commits.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultPermissions } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { HandlerError, OPERATIONS, paperCompare, paperEvaluate, paperScan, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSettings } from "../../../../lib/config.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "test" };
const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "test" };

const PAPER = "papers/study/paper.md";
const REGISTRY = "papers/study/claims.json";
const DATA = "papers/study/data/rates.csv";

const PAPER_TEXT = [
  "# A study of rates",
  "",
  "## Results",
  "",
  "Opus has the lowest false-alarm rate, .71 for Opus. <!-- claim: c_low -->",
  "Opus stays within its band. <!-- claim: c_acc -->",
  "Haiku is lower than Opus, .75 for Haiku. <!-- claim: c_ref -->",
  "Teams should pick Opus. <!-- claim: c_rec -->",
  "H1 was supported.",
  "Most runs were short.",
  "The ratio held, see [the notes](notes.md).",
  "",
  "The three models:",
  "",
  "- Opus",
  "- Haiku",
  "",
].join("\n");

type Entry = Record<string, unknown>;
const rate = (id: string, model: string, label: string): Entry => ({ id, label, query: { file: "data/rates.csv", where: { model }, column: "rate", aggregate: "value" } });
const claim = (id: string, kind: string, predicate: Entry, fields: Entry = {}): Entry => ({ id, kind, scope: "at high effort", parents: [], evidence: ["opus", "haiku"], predicate, ...fields });
const confirmedAs = (sentence: string): Entry => ({ confirmed: [{ sentence, by: "the Human", on: "2026-12-13" }] });

const CLAIMS: Entry[] = [
  claim("c_low", "finding", { op: "lowest_of", operands: ["opus", "haiku"] }, { defeaters: ["d1"], ...confirmedAs("Opus has the lowest false-alarm rate, .71 for Opus.") }),
  claim("c_acc", "finding", { op: "within", operands: ["opus"], lower: 0.7, upper: 0.72 }, confirmedAs("Opus stays within its band.")),
  claim("c_ref", "finding", { op: "less_than", operands: ["haiku", "opus"] }, { parents: ["c_rec"], ...confirmedAs("Haiku is lower than Opus, .75 for Haiku.") }),
  claim("c_rec", "recommendation", { op: "less_than", operands: ["opus", "haiku"] }, confirmedAs("Teams should pick Opus.")),
];
const unconfirmed = (claims: Entry[] = CLAIMS) => claims.map(({ confirmed: _confirmed, ...entry }) => entry);

const DEFEATERS: Entry[] = [{ id: "d1", text: "The labels may be noisy." }];

function registryText(claims: Entry[] = CLAIMS, defeaters: Entry[] = DEFEATERS): string {
  return `${JSON.stringify(
    {
      claims,
      evidence: [rate("opus", "opus", "Opus"), rate("haiku", "haiku", "Haiku")],
      defeaters,
      norms: { hypotheses: [{ id: "h1", label: "H1" }], internal_codes: ["\\bH\\d\\b"] },
    },
    null,
    2,
  )}\n`;
}

const RATES = "model,rate\nopus,0.7134\nhaiku,0.74\n";
const VOCABULARY = "| key | aliases | retired |\n|---|---|---|\n| rate | | ratio |\n";

let project: string;
let store: Store;

function commitFiles(files: Record<string, string>, message = "paper"): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.join(project, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", message);
  return git(project, "rev-parse", "HEAD");
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-paper-review-tool-")));
  gitRepo(project, { ".gitignore": ".tmb/\n", [PAPER]: PAPER_TEXT, [REGISTRY]: registryText(), [DATA]: RATES, "docs/keys.md": VOCABULARY });
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSettings(project, { base_branch: "main" });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });
const outIn = (commit: string, tool: "scan" | "evaluate", paper = PAPER) => path.posix.join(".tmb", "paper-review", commit, paper, tool);
const scanOut = (commit: string) => path.join(project, outIn(commit, "scan"));
const outOf = (commit: string) => path.join(project, outIn(commit, "evaluate"));
const read = (folder: string, file: string) => readFileSync(path.join(folder, file), "utf8");
const rows = (folder: string) => read(folder, "findings.jsonl").trim().split("\n").map((line) => JSON.parse(line) as { layer: string; type: string; subject: string; detail: string; lines: number[] });
const typesOf = (folder: string, layer: string) => rows(folder).filter((row) => row.layer === layer).map((row) => row.type);
const verdictsOf = (folder: string) => (JSON.parse(read(folder, "verdicts.json")) as { claims: { id: string; status: string; fingerprint: string | null }[] }).claims;
const filesIn = (folder: string) => Object.fromEntries(readdirSync(folder).sort().map((file) => [file, read(folder, file)]));

describe("the operation table", () => {
  for (const tool of ["paper_scan", "paper_evaluate"] as const) {
    test(`${tool} is a write to its out folder with a closed schema needing paper, and only the Human and the planner may call it`, () => {
      const operation = OPERATIONS[tool];
      expect(operation.inputSchema.additionalProperties).toBe(false);
      expect(operation.inputSchema.required).toEqual(["paper"]);
      expect(operation.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
      expect("permission" in operation && operation.permission).toBe("paper.review");
      for (const role of ["human", "planner"] as const) expect(toolsOutOfReach(defaultPermissions(role))).not.toContain(tool);
      for (const role of ["worker", "reviewer"] as const) expect(toolsOutOfReach(defaultPermissions(role))).toContain(tool);
    });
  }

  test("paper_compare is a write to its out folder with a closed schema needing paper and base, and only the Human and the planner may call it", () => {
    const operation = OPERATIONS.paper_compare;
    expect(operation.inputSchema.additionalProperties).toBe(false);
    expect(operation.inputSchema.required).toEqual(["paper", "base"]);
    expect(Object.keys(operation.inputSchema.properties ?? {})).not.toContain("since");
    expect(operation.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
    expect("permission" in operation && operation.permission).toBe("paper.review");
    for (const role of ["human", "planner"] as const) expect(toolsOutOfReach(defaultPermissions(role))).not.toContain("paper_compare");
    for (const role of ["worker", "reviewer"] as const) expect(toolsOutOfReach(defaultPermissions(role))).toContain("paper_compare");
  });

  test("refuses a worker and the reviewer, writing nothing", async () => {
    for (const actor of [WORKER, REVIEWER]) {
      for (const tool of ["paper_scan", "paper_evaluate", "paper_compare"] as const) {
        await expect(Promise.resolve().then(() => OPERATIONS[tool].run(store, actor, { paper: PAPER, ...(tool === "paper_compare" ? { base: "main" } : {}) }, context()))).rejects.toThrow("(paper.review)");
      }
    }
    expect(existsSync(path.join(project, ".tmb", "paper-review"))).toBe(false);
  });

  test("refuses a field it does not take, a missing paper input and since on paper_scan", () => {
    expect(() => paperScan(store, PLANNER, {}, context())).toThrow(HandlerError);
    expect(() => paperScan(store, PLANNER, { paper: PAPER, paths: ["x"] }, context())).toThrow(HandlerError);
    expect(() => paperScan(store, PLANNER, { paper: PAPER, since: "x" }, context())).toThrow(HandlerError);
  });
});

describe("reading at the commit", () => {
  test("reads the paper, registry and data at the named commit through git, never the working tree", () => {
    const first = git(project, "rev-parse", "HEAD");
    commitFiles({ [DATA]: "model,rate\nopus,0.7134\nhaiku,0.70\n" }, "haiku drops");
    writeFileSync(path.join(project, DATA), "model,rate\nopus,0.9\nhaiku,0.1\n");
    writeFileSync(path.join(project, PAPER), "# Nothing\n");
    writeFileSync(path.join(project, REGISTRY), "not json");

    paperEvaluate(store, PLANNER, { paper: PAPER, commit: first }, context());
    expect(verdictsOf(outOf(first)).find((held) => held.id === "c_ref")!.status).toBe("refuted");

    const tip = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(tip.commit).toBe(git(project, "rev-parse", "main"));
    // Supported on the tip's data, but its sentence still writes .75 for a rate that is now 0.70.
    expect(verdictsOf(outOf(tip.commit)).find((held) => held.id === "c_ref")!.status).toBe("supported_not_accepted");
    expect(typesOf(outOf(tip.commit), "structural")).not.toContain("invalid_registry");
  });

  test("refuses a missing paper or registry at the commit by its path", () => {
    expect(() => paperScan(store, PLANNER, { paper: "papers/study/none.md" }, context())).toThrow("no paper papers/study/none.md");
    expect(() => paperScan(store, PLANNER, { paper: PAPER, registry: "papers/study/other.json" }, context())).toThrow("no registry papers/study/other.json");
  });

  test("a data file missing at the commit is a dead_data_key finding per evidence entry, not a refusal, and leaves its claims untested", () => {
    git(project, "rm", "-q", DATA);
    git(project, "commit", "-q", "-m", "drop the data");
    mkdirSync(path.dirname(path.join(project, DATA)), { recursive: true });
    writeFileSync(path.join(project, DATA), RATES);
    for (const summary of [paperScan(store, PLANNER, { paper: PAPER }, context()), paperEvaluate(store, PLANNER, { paper: PAPER }, context())]) {
      expect(summary.types["structural.dead_data_key"]).toBe(2);
      expect(summary.claims.registered).toBe(4);
    }
    const out = outOf(git(project, "rev-parse", "HEAD"));
    const dead = rows(out).filter((row) => row.type === "dead_data_key");
    expect(dead.map((row) => row.subject)).toEqual(["haiku", "opus"]);
    expect(dead[0]!.detail).toContain("data/rates.csv is missing at the commit");
    expect(verdictsOf(out).every((claim) => claim.status === "untested")).toBe(true);
  });

  test("a registry that does not parse is a finding, not a refusal", () => {
    commitFiles({ [REGISTRY]: "{ claims: " });
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const invalid = rows(outOf(summary.commit)).filter((row) => row.type === "invalid_registry");
    expect(invalid.map((row) => row.subject)).toEqual(["registry"]);
    expect(summary.claims.registered).toBe(0);
  });
});

describe("paper_scan", () => {
  test("reports the structural layer, the structural norms and the rules scan's checks on the paper, and writes only its three files", () => {
    const summary = paperScan(store, PLANNER, { paper: PAPER, vocabulary: "docs/keys.md" }, context());
    const out = scanOut(summary.commit);
    expect(readdirSync(out).sort()).toEqual(["argument-graph.json", "findings.jsonl", "summary.json"]);
    expect(typesOf(out, "structural")).toEqual(["untagged_claim_sentence", "retired_name", "missing_path", "count_mismatch"]);
    expect(rows(out).find((row) => row.type === "missing_path")).toMatchObject({ subject: "papers/study/notes.md", lines: [11] });
    expect(rows(out).find((row) => row.type === "count_mismatch")).toMatchObject({ subject: "three models", lines: [13] });
    expect(typesOf(out, "semantic")).toEqual([]);
    expect(typesOf(out, "norm")).toEqual([]);
    expect(summary.norms).toEqual({ findings: 0, skipped: ["venue.abstract_word_limit", "venue.anonymous_authors", "reporting_standard.bibliography_self_entry", "reporting_standard.bibliography_duplicate_entry", "reporting_standard.bibliography_uncited_entry", "reporting_standard.bibliography_missing_field", "preregistration.deviations_stated", "preregistration.analysis_label_mismatch", "project.release_links", "project.availability_mismatch", "project.source_differs_from_release"], overridden: 1 });
    expect(summary.claims).toEqual({ registered: 4, inGraph: 4, leftOut: [] });
    expect(JSON.parse(read(out, "summary.json"))).toEqual(summary);
  });

  test("finds a retired name only with a vocabulary", () => {
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(typesOf(scanOut(summary.commit), "structural")).not.toContain("retired_name");
    expect(summary.vocabulary).toBeNull();
  });

  test("a structural norm's finding is reported on the scan", () => {
    commitFiles({ [PAPER]: PAPER_TEXT.replace("H1 was supported.", "H2 was supported.") });
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(typesOf(scanOut(summary.commit), "norm")).toEqual(["preregistration.hypotheses_reported", "project.internal_codes"]);
  });

  test("keeps the verdicts.json and report.md of an out folder no paper review wrote", () => {
    const docs = path.join(project, "docs");
    mkdirSync(docs, { recursive: true });
    writeFileSync(path.join(docs, "report.md"), "# Our own report\n");
    writeFileSync(path.join(docs, "verdicts.json"), "{}\n");
    paperScan(store, PLANNER, { paper: PAPER, out: "docs" }, context());
    expect(read(docs, "report.md")).toBe("# Our own report\n");
    expect(read(docs, "verdicts.json")).toBe("{}\n");
  });

  test("clears the verdicts.json and report.md an earlier paper_evaluate left in its out folder", () => {
    paperEvaluate(store, PLANNER, { paper: PAPER, out: "review-out" }, context());
    const out = path.join(project, "review-out");
    expect(existsSync(path.join(out, "report.md"))).toBe(true);
    paperScan(store, PLANNER, { paper: PAPER, out: "review-out" }, context());
    expect(readdirSync(out).sort()).toEqual(["argument-graph.json", "findings.jsonl", "summary.json"]);
  });

  test("an evidence column, a where key or a code path in the paper that does not exist at the commit is dead_data_key, read through git", () => {
    const registry = JSON.parse(registryText()) as { evidence: Entry[] };
    registry.evidence.push({ id: "unused", label: "Sonnet", query: { file: "data/rates.csv", where: { family: "sonnet" }, column: "recall", aggregate: "value" } });
    const paper = PAPER_TEXT.replace("Most runs were short.", "Most runs were short, per `papers/study/data/rates.csv:rate` and `data/rates.csv#latency` and `data/runs.json:by_model.<model>.runs`.");
    commitFiles({ [PAPER]: paper, [REGISTRY]: JSON.stringify(registry), "papers/study/data/runs.json": JSON.stringify({ by_model: { opus: { steps: 3 } } }) });
    writeFileSync(path.join(project, "papers/study/data/runs.json"), JSON.stringify({ by_model: { opus: { runs: 3 } } }));
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    const dead = rows(scanOut(summary.commit)).filter((row) => row.type === "dead_data_key");
    expect(dead.map(({ subject, lines }) => ({ subject, lines }))).toEqual([
      { subject: "data/rates.csv:latency", lines: [10] },
      { subject: "data/runs.json:by_model.<model>.runs", lines: [10] },
      { subject: "unused", lines: [] },
    ]);
    expect(dead[2]!.detail).toContain('"family", "recall"');
  });

  test("a code path that is dead_data_key is not also the rules scan's missing_path on its line, and another missing path on that line stays", () => {
    const paper = PAPER_TEXT.replace("Most runs were short.", "Most runs were short, per `papers/study/data/gone.csv` and `papers/study/data/rates.csv:latency`, see [the log](runs.md).");
    commitFiles({ [PAPER]: paper });
    for (const out of [scanOut(paperScan(store, PLANNER, { paper: PAPER }, context()).commit), outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit)]) {
      const found = rows(out).filter((row) => row.type === "dead_data_key" || row.type === "missing_path");
      expect(found.map(({ type, subject, lines }) => ({ type, subject, lines }))).toEqual([
        { type: "dead_data_key", subject: "papers/study/data/gone.csv", lines: [10] },
        { type: "dead_data_key", subject: "papers/study/data/rates.csv:latency", lines: [10] },
        { type: "missing_path", subject: "papers/study/notes.md", lines: [11] },
        { type: "missing_path", subject: "papers/study/runs.md", lines: [10] },
      ]);
    }
  });

  test("a code path into a binary file is only checked to exist, and a key into it is reported as unread", () => {
    commitFiles({ "papers/study/data/plot.json": "\u0000\u0001binary", [PAPER]: PAPER_TEXT.replace("Most runs were short.", "Most runs were short, per `data/plot.json` and `data/plot.json:a.b`.") });
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    const dead = rows(scanOut(summary.commit)).filter((row) => row.type === "dead_data_key");
    expect(dead.map((row) => row.subject)).toEqual(["data/plot.json:a.b"]);
    expect(dead[0]!.detail).toContain("not read: it is binary");
  });

  test("leaves out the claims of a tag naming no registry claim, and keeps the other analyses running", () => {
    commitFiles({ [PAPER]: `${PAPER_TEXT}Opus is fast. <!-- claim: c_none -->\n` });
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(summary.claims.leftOut).toEqual(["c_none"]);
    expect(typesOf(scanOut(summary.commit), "structural")).toContain("unknown_claim_tag");
  });
});

describe("paper_evaluate", () => {
  test("writes each claim's final verdict and the report, findings by layer, skipped and overridden norms and the counted judgment items", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER, vocabulary: "docs/keys.md" }, context());
    const out = outOf(summary.commit);
    expect(readdirSync(out).sort()).toEqual(["argument-graph.json", "findings.jsonl", "report.md", "snapshot.json", "summary.json", "verdicts.json"]);
    expect(verdictsOf(out).map(({ id, status }) => [id, status])).toEqual([
      ["c_acc", "supported_accepted"],
      ["c_low", "supported_not_accepted"],
      ["c_rec", "untested"],
      ["c_ref", "refuted"],
    ]);
    expect(summary.verdicts).toEqual({ supported_accepted: 1, supported_not_accepted: 1, refuted: 1, untested: 1 });
    expect(summary.dataFiles).toEqual([DATA]);
    expect(typesOf(out, "semantic")).toEqual(["number_mismatch"]);
    expect(typesOf(out, "norm")).toEqual(["argument_graph.recommendation_support"]);
    expect(summary.judgmentItems).toBe(1);

    const report = read(out, "report.md");
    expect(report).toContain(`- Commit: \`${summary.commit}\``);
    expect(report).toContain(`- Paper: \`${PAPER}\``);
    expect(report).toContain("- Claims: 4 (1 supported and accepted, 1 supported but not accepted, 1 refuted, 1 untested)");
    expect(report).toContain("### c_acc: supported and accepted");
    expect(report).toContain("### c_low: supported but not accepted");
    expect(report).toContain("- d1 (open): the defeater d1 has no answer");
    expect(report).toContain("### c_rec: untested\n\nReason chain:\n\n- c_rec (untested): the sub-claim c_ref is refuted\n- c_ref (refuted): haiku = 0.74 is not less than opus = 0.7134");
    expect(report).toContain("- Line 5: .71 matched opus");
    for (const heading of ["### Structural", "### Semantic", "### Norm", "## Norms skipped", "## Findings overridden", "## Judgment items (1)"]) expect(report).toContain(heading);
    expect(report).toContain("| count_mismatch | three models | says 3, lists 2 | 13 |");
    expect(report).toContain("- venue.anonymous_authors (venue, prohibition): the registry sets no norm setting venue.anonymous");
    expect(report).toContain('- project.internal_codes on "H1" (line 9), overridden by preregistration.hypotheses_reported');
    expect(report).toContain("- Line 10: Most runs were short.");
  });

  test("a claim whose sub-claim has an unanswered defeater is supported but not accepted, and the report names the sub-claim", () => {
    commitFiles({ [REGISTRY]: registryText(CLAIMS.map((entry) => (entry.id === "c_low" ? { ...entry, parents: ["c_acc"] } : entry))) }, "c_low under c_acc");
    const out = outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    expect(verdictsOf(out).find((held) => held.id === "c_acc")!.status).toBe("supported_not_accepted");
    expect(read(out, "report.md")).toMatch(/### c_acc: supported but not accepted\n[^#]*Unanswered defeaters:\n\n- d1 on c_low \(open\): the defeater d1 has no answer\n/);
  });

  test("a defeater with answer text alone keeps its claim unaccepted, and the report shows the text beside it", () => {
    commitFiles({ [REGISTRY]: registryText(CLAIMS, [{ id: "d1", text: "The labels may be noisy.", answer: "TODO" }]) }, "placeholder answer");
    const out = outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    const low = (JSON.parse(read(out, "verdicts.json")) as { claims: { id: string; status: string; unansweredDefeaters: unknown[] }[] }).claims.find((held) => held.id === "c_low")!;
    expect(low.status).toBe("supported_not_accepted");
    expect(low.unansweredDefeaters).toEqual([
      { id: "d1", claim: "c_low", state: "responded", reason: "the defeater d1 has a response but no answer: an accepted claim in answeredBy or a recorded decision answers it", response: "TODO", raisedBy: "author" },
    ]);
    expect(read(out, "report.md")).toContain("- d1 (responded): the defeater d1 has a response but no answer: an accepted claim in answeredBy or a recorded decision answers it; response: TODO");
  });

  test("a defeater answered by a supported claim or a decision lets its claim be accepted, and the report shows the answer under the claim", () => {
    const decision = { by: "the Human", on: "2026-12-13", text: "Two raters agreed on every label." };
    commitFiles({ [REGISTRY]: registryText(CLAIMS.map((entry) => (entry.id === "c_low" ? { ...entry, defeaters: ["d1", "d2"] } : entry)), [{ id: "d1", answeredBy: "c_acc" }, { id: "d2", decision }]) }, "answered");
    const out = outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    expect(verdictsOf(out).find((held) => held.id === "c_low")!.status).toBe("supported_accepted");
    expect(read(out, "report.md")).toContain("Answered defeaters:\n\n- d1: answered by the claim c_acc\n- d2: answered by a decision of the Human on 2026-12-13: Two raters agreed on every label.\n");
  });

  test("a defeater the agent raised blocks like any other and is listed in its own group in the report, the verdicts and the summary, with each count", () => {
    const decision = { by: "the Human", on: "2026-12-13", text: "The referent is the first model named." };
    const claims = CLAIMS.map((entry) => (entry.id === "c_low" ? { ...entry, defeaters: ["d1", "d2"] } : entry.id === "c_acc" ? { ...entry, defeaters: ["d3"] } : entry));
    const defeaters = [
      { id: "d1", text: "The labels may be noisy." },
      { id: "d2", text: "Which model 'it' names is unclear.", raisedBy: "agent" },
      { id: "d3", text: "The band may be too wide.", raisedBy: "agent", decision },
    ];
    commitFiles({ [REGISTRY]: registryText(claims, defeaters) }, "agent defeaters");
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const out = outOf(summary.commit);
    expect(summary.defeaters).toEqual({ raisedByAuthor: 1, raisedByAgent: 2 });
    expect(summary.coverage.defeatersRaisedByAuthor).toEqual(counted("d1"));
    expect(summary.coverage.defeatersRaisedByAgent).toEqual(counted("d2", "d3"));
    expect(paperScan(store, PLANNER, { paper: PAPER }, context()).defeaters).toEqual({ raisedByAuthor: 1, raisedByAgent: 2 });
    expect(verdictsOf(out).find((held) => held.id === "c_acc")!.status).toBe("supported_accepted");
    const low = (JSON.parse(read(out, "verdicts.json")) as { claims: { id: string; status: string; unansweredDefeaters: { id: string; raisedBy: string | null }[] }[] }).claims.find((held) => held.id === "c_low")!;
    expect(low.status).toBe("supported_not_accepted");
    expect(low.unansweredDefeaters.map(({ id, raisedBy }) => [id, raisedBy])).toEqual([
      ["d1", "author"],
      ["d2", "agent"],
    ]);
    const report = read(out, "report.md");
    expect(report).toContain("- Defeaters: 1 raised by the author, 2 raised by the agent");
    expect(report).toContain("Unanswered defeaters:\n\n- d1 (open): the defeater d1 has no answer\n\nUnanswered defeaters raised by the agent:\n\n- d2 (open): the defeater d2 has no answer\n");
    expect(report).toContain("Answered defeaters raised by the agent:\n\n- d3: answered by a decision of the Human on 2026-12-13: The referent is the first model named.\n");
    expect(report).toContain(
      "## Defeaters raised by the agent (2)\n\nA model's judgment, not a finding of code: each is a doubt the reviewing agent raised, and it repeats only while the registry holds it.\n\n- d2 on c_low (open): the defeater d2 has no answer\n- d3 on c_acc (answered): by a decision of the Human on 2026-12-13: The referent is the first model named.\n",
    );
    expect(report.indexOf("## Defeaters raised by the agent")).toBeLessThan(report.indexOf("## Findings"));
    expect(report.indexOf("## Defeaters raised by the agent")).toBeGreaterThan(report.indexOf("## Claims"));
  });

  test("a report with no agent-raised defeater says so in its own group", () => {
    const report = read(outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit), "report.md");
    expect(report).toContain("## Defeaters raised by the agent (0)\n\nA model's judgment, not a finding of code: each is a doubt the reviewing agent raised, and it repeats only while the registry holds it.\n\nNone.\n");
    expect(report).toContain("- Defeaters: 1 raised by the author, 0 raised by the agent");
  });

  test("paper.md and paper.tex at one commit keep their own default folders, so both reports stay on disk", () => {
    const tex = "papers/study/paper.tex";
    const head = commitFiles({ [tex]: "\\documentclass{article}\n\\begin{document}\n\\section{Results}\nIt holds.\n\\end{document}\n" });
    const markdown = paperEvaluate(store, PLANNER, { paper: PAPER, commit: head }, context());
    const latex = paperEvaluate(store, PLANNER, { paper: tex, commit: head }, context());
    expect(latex.out).not.toBe(markdown.out);
    expect(read(outOf(head), "report.md")).toContain(PAPER);
    expect(read(path.join(project, outIn(head, "evaluate", tex)), "report.md")).toContain(tex);
  });

  test("writes a fingerprint per claim in the argument graph and the verdicts", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const out = outOf(summary.commit);
    const graph = JSON.parse(read(out, "argument-graph.json")) as { nodes: { id: string; kind: string; fingerprint?: string }[] };
    const fingerprints = Object.fromEntries(verdictsOf(out).map((held) => [held.id, held.fingerprint]));
    for (const node of graph.nodes.filter((held) => held.kind === "claim")) expect(node.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.fromEntries(graph.nodes.filter((held) => held.kind === "claim").map((node) => [node.id, node.fingerprint]))).toEqual(fingerprints as Record<string, string>);
  });

  test("with no out, a scan and an evaluation write to their own folders under the full commit and the paper, and a scan keeps the evaluation's files", () => {
    const evaluated = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const before = filesIn(outOf(evaluated.commit));
    const scanned = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(evaluated.out).toBe(`.tmb/paper-review/${evaluated.commit}/papers/study/paper.md/evaluate`);
    expect(scanned.out).toBe(`.tmb/paper-review/${evaluated.commit}/papers/study/paper.md/scan`);
    expect(readdirSync(scanOut(scanned.commit)).sort()).toEqual(["argument-graph.json", "findings.jsonl", "summary.json"]);
    expect(filesIn(outOf(evaluated.commit))).toEqual(before);
  });

  test("two papers at one commit get different default out folders", () => {
    const other = "papers/other/paper.md";
    commitFiles({ [other]: PAPER_TEXT, "papers/other/claims.json": registryText(), "papers/other/data/rates.csv": RATES });
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const second = paperEvaluate(store, PLANNER, { paper: other }, context());
    expect(second.commit).toBe(first.commit);
    expect(second.out).not.toBe(first.out);
    expect(JSON.parse(read(outOf(first.commit), "verdicts.json")).paper).toBe(PAPER);
    expect(JSON.parse(read(path.join(project, outIn(second.commit, "evaluate", other)), "verdicts.json")).paper).toBe(other);
  });
});

const counted = (...ids: string[]) => ({ count: ids.length, ids });

const FIXTURE_COVERAGE = {
  claimsByKind: { finding: counted("c_acc", "c_low", "c_ref"), recommendation: counted("c_rec") },
  withSubClaims: counted("c_rec"),
  withoutDefeaters: counted("c_acc", "c_rec", "c_ref"),
  defeaters: counted("d1"),
  defeatersRaisedByAuthor: counted("d1"),
  defeatersRaisedByAgent: counted(),
  defeatersNamingAnsweredBy: counted(),
  defeatersAnsweredByDecision: counted(),
  defeatersResponded: counted(),
  defeatersOpen: counted("d1"),
  unlabelledEvidence: counted(),
  taggedOnNoSentence: counted(),
  taggedOnSeveralSentences: counted(),
  superlativesWithoutOver: counted("c_low"),
  sentencesVerified: counted("c_acc", "c_low", "c_rec", "c_ref"),
  sentencesMismatched: counted(),
  sentencesUnverified: counted(),
  staleConfirmations: counted(),
  comparisonsWithoutVaries: counted("c_low", "c_rec", "c_ref"),
  comparisonsWithoutFactors: { ...counted("c_low", "c_rec", "c_ref"), declared: false },
  terms: { ...counted(), declared: false },
  labelledWithoutAnalysis: { ...counted(), declared: false },
};
const FIXTURE_THRESHOLDS = {
  count: 2,
  ids: ["c_acc"],
  bounds: [
    { claim: "c_acc", op: "within", field: "lower", value: 0.7 },
    { claim: "c_acc", op: "within", field: "upper", value: 0.72 },
  ],
};

describe("the registry's coverage and version", () => {
  test("paper_scan writes the coverage to summary.json and returns it, with no claims-compared line, since that needs the data", () => {
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(summary.coverage).toEqual({ ...FIXTURE_COVERAGE, thresholdsToConfirm: FIXTURE_THRESHOLDS });
    expect(JSON.parse(read(scanOut(summary.commit), "summary.json")).coverage).toEqual(summary.coverage);
  });

  test("paper_evaluate also lists the claims with no written number compared, and report.md shows the coverage as a section", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const out = outOf(summary.commit);
    expect(summary.coverage).toEqual({ ...FIXTURE_COVERAGE, noNumberCompared: counted("c_acc", "c_rec", "c_ref"), thresholdsToConfirm: FIXTURE_THRESHOLDS });
    expect(JSON.parse(read(out, "summary.json")).coverage).toEqual(summary.coverage);
    expect(read(out, "report.md")).toContain(
      [
        "## Registry coverage",
        "",
        "- Claims of kind finding: 3 (`c_acc`, `c_low`, `c_ref`)",
        "- Claims of kind recommendation: 1 (`c_rec`)",
        "- Claims with sub-claims: 1 (`c_rec`)",
        "- Claims naming no defeater: 3 (`c_acc`, `c_rec`, `c_ref`)",
        "- Defeaters: 1 (`d1`)",
        "- Defeaters raised by the author: 1 (`d1`)",
        "- Defeaters raised by the agent, a model's judgment: 0 (none)",
        "- Defeaters naming a claim in answeredBy, not judged here: 0 (none)",
        "- Defeaters answered by a decision: 0 (none)",
        "- Defeaters responded to, still open: 0 (none)",
        "- Defeaters open: 1 (`d1`)",
        "- Evidence with no label: 0 (none)",
        "- Claims tagged on no sentence: 0 (none)",
        "- Claims tagged on several sentences: 0 (none)",
        "- Superlatives with no over, their groups not derived from the data: 1 (`c_low`)",
        "- Sentences verified: 4 (`c_acc`, `c_low`, `c_rec`, `c_ref`)",
        "- Sentences mismatched: 0 (none)",
        "- Sentences unverified: 0 (none)",
        "- Stale confirmations: 0 (none)",
        "- Claims with no written number compared: 3 (`c_acc`, `c_rec`, `c_ref`)",
        "- Comparison claims naming no varies: 3 (`c_low`, `c_rec`, `c_ref`)",
        "- Comparison claims unchecked, no norms.factors declared: 3 (`c_low`, `c_rec`, `c_ref`)",
        "- Defined terms, none declared: 0 (none)",
        "- Claims labelled planned or exploratory naming no analysis, no norms.analyses declared: 0 (none)",
        "- Thresholds to confirm: 2",
        "  - `c_acc`: within lower 0.7",
        "  - `c_acc`: within upper 0.72",
        "",
        "## Claims",
      ].join("\n"),
    );
  });

  test("the coverage changes no verdict", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(summary.verdicts).toEqual({ supported_accepted: 1, supported_not_accepted: 1, refuted: 1, untested: 1 });
  });

  test("a registry with no version is read as version 1, named in summary.json, verdicts.json and the report", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const out = outOf(summary.commit);
    expect(summary.registryVersion).toBe(1);
    expect(JSON.parse(read(out, "summary.json")).registryVersion).toBe(1);
    expect(JSON.parse(read(out, "verdicts.json")).registryVersion).toBe(1);
    expect(read(out, "report.md")).toContain(`- Registry: \`${REGISTRY}\`, version 1`);
    expect(rows(out).filter((row) => row.type === "invalid_registry")).toEqual([]);
  });

  test("versions 1 and 2 read as today; any other version is a structural finding naming the versions read, and the version is null", () => {
    const withVersion = (version: unknown) => `${JSON.stringify({ version, ...JSON.parse(registryText()) })}\n`;
    for (const version of [1, 2]) {
      commitFiles({ [REGISTRY]: withVersion(version) }, `version ${version}`);
      const read = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
      expect(read.registryVersion).toBe(version as never);
      expect(read.verdicts).toEqual({ supported_accepted: 1, supported_not_accepted: 1, refuted: 1, untested: 1 });
      expect(rows(outOf(read.commit)).filter((row) => row.type === "invalid_registry")).toEqual([]);
    }

    commitFiles({ [REGISTRY]: withVersion(3) }, "version 3");
    const two = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(two.registryVersion).toBeNull();
    const invalid = rows(scanOut(two.commit)).filter((row) => row.type === "invalid_registry");
    expect(invalid).toEqual([{ layer: "structural", type: "invalid_registry", subject: "version", detail: "version must be 1 or 2, the registry versions this tool reads, got 3", lines: [] } as never]);
    const evaluated = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(JSON.parse(read(outOf(evaluated.commit), "verdicts.json")).registryVersion).toBeNull();
  });
});

describe("evidence from a JSON file and derived entries", () => {
  const RESULTS = "papers/study/out/results.json";
  const JSON_PAPER = ["# Results", "", "Opus has the lowest cost. <!-- claim: c_cost -->", "Opus takes the larger share. <!-- claim: c_share -->", ""].join("\n");
  const jsonRegistry = (path: string) =>
    `${JSON.stringify({
      version: 2,
      claims: [
        { id: "c_cost", kind: "finding", scope: "on the pilot", parents: [], evidence: ["cost_opus", "cost_haiku"], predicate: { op: "less_than", operands: ["cost_opus", "cost_haiku"] }, ...confirmedAs("Opus has the lowest cost.") },
        { id: "c_share", kind: "finding", scope: "on the pilot", parents: [], evidence: ["share_opus"], predicate: { op: "greater_than", operands: ["share_opus", "half"] }, ...confirmedAs("Opus takes the larger share.") },
      ],
      evidence: [
        { id: "cost_opus", query: { file: "out/results.json", path } },
        { id: "cost_haiku", query: { file: "out/results.json", path: "by_model.haiku.cost" } },
        { id: "share_opus", derive: { op: "share", of: ["cost_opus", "cost_haiku"] } },
        { id: "half", query: { file: "data/rates.csv", where: { model: "opus" }, column: "rate", aggregate: "value" } },
      ],
      defeaters: [],
    })}\n`;

  test("a claim on a dotted path into a committed JSON file is evaluated at the commit, and the file is listed, hashed and fingerprinted", () => {
    commitFiles({ [PAPER]: JSON_PAPER, [REGISTRY]: jsonRegistry("by_model.opus.cost"), [RESULTS]: JSON.stringify({ by_model: { opus: { cost: 3 }, haiku: { cost: 1 } } }) }, "json evidence");
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(first.registryVersion).toBe(2);
    expect(first.dataFiles).toEqual([DATA, RESULTS]);
    const out = outOf(first.commit);
    const verdicts = JSON.parse(read(out, "verdicts.json")) as { claims: { id: string; verdict: string; fingerprint: string }[]; evidence: unknown[] };
    expect(verdicts.claims.map(({ id, verdict }) => [id, verdict])).toEqual([
      ["c_cost", "refuted"],
      ["c_share", "supported"],
    ]);
    expect(verdicts.evidence).toContainEqual({ id: "share_opus", resolved: true, value: 0.75, rows: 2 });
    const snapshot = JSON.parse(read(out, "snapshot.json")) as { inputs: Record<string, string> };
    expect(snapshot.inputs[RESULTS]).toBe(git(project, "rev-parse", `HEAD:${RESULTS}`));

    commitFiles({ [RESULTS]: JSON.stringify({ by_model: { opus: { cost: 1 }, haiku: { cost: 3 } } }) }, "json data changes");
    const second = paperEvaluate(store, PLANNER, { paper: PAPER, since: path.relative(project, out) }, context());
    expect(second.since?.changed).toEqual(["c_cost", "c_share"]);
    expect(verdictsOf(outOf(second.commit)).map(({ id, status }) => [id, status])).toEqual([
      ["c_cost", "supported_accepted"],
      ["c_share", "refuted"],
    ]);
  });

  test("a path that resolves to nothing leaves the claim untested with a reason naming the path", () => {
    commitFiles({ [PAPER]: JSON_PAPER, [REGISTRY]: jsonRegistry("by_model.opus.price"), [RESULTS]: JSON.stringify({ by_model: { opus: { cost: 3 }, haiku: { cost: 1 } } }) }, "json evidence");
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const claims = (JSON.parse(read(outOf(summary.commit), "verdicts.json")) as { claims: { id: string; verdict: string; chain: { reasons: string[] }[] }[] }).claims;
    const cost = claims.find((claim) => claim.id === "c_cost")!;
    expect(cost.verdict).toBe("untested");
    expect(JSON.stringify(cost.chain)).toContain('the evidence cost_opus is unresolved: the path by_model.opus.price in out/results.json resolves to nothing: by_model.opus has no key \\"price\\"');
    expect(claims.find((claim) => claim.id === "c_share")!.verdict).toBe("untested");
  });
});

describe("the tagged sentences' statuses", () => {
  const UNVERIFIED_REASON = "no person has confirmed it and no heuristic fires: a person confirms it in the claim's confirmed list";
  type Reviewed = { id: string; status: string; verdict: string; sentences: unknown[]; staleConfirmations: unknown[] };
  const reviewsOf = (folder: string) => (JSON.parse(read(folder, "verdicts.json")) as { claims: Reviewed[] }).claims;

  function commitStatuses(): void {
    const kept = (id: string) => CLAIMS.find((entry) => entry.id === id)!;
    commitFiles(
      {
        [REGISTRY]: registryText([...unconfirmed([kept("c_low"), kept("c_rec")]), kept("c_acc"), kept("c_ref")]),
        [PAPER]: PAPER_TEXT.replace("Opus stays within its band.", "Opus stays within its narrow band.").replace("Teams should pick Opus.", "Teams should never pick Haiku over Opus."),
      },
      "statuses",
    );
  }

  test("verdicts.json gives each claim its sentences with status and reason and its stale confirmations, and no verdict changes", () => {
    const confirmed = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitStatuses();
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const out = outOf(summary.commit);
    const reviews = reviewsOf(out);
    const byId = (id: string) => reviews.find((held) => held.id === id)!;
    expect(byId("c_acc").sentences).toEqual([{ line: 6, text: "Opus stays within its narrow band.", status: "unverified", reason: UNVERIFIED_REASON }]);
    expect(byId("c_acc").staleConfirmations).toEqual([{ sentence: "Opus stays within its band.", by: "the Human", on: "2026-12-13" }]);
    expect(byId("c_rec").sentences).toEqual([{ line: 8, text: "Teams should never pick Haiku over Opus.", status: "mismatch", reason: 'holds the negation word "never"' }]);
    expect(byId("c_ref").sentences).toEqual([{ line: 7, text: "Haiku is lower than Opus, .75 for Haiku.", status: "verified", reason: "confirmed by the Human on 2026-12-13" }]);
    expect(reviews.map(({ id, verdict }) => [id, verdict])).toEqual(reviewsOf(outOf(confirmed.commit)).map(({ id, verdict }) => [id, verdict]));
    expect(byId("c_acc").status).toBe("supported_not_accepted");
    expect(rows(out).filter((row) => row.type === "sentence_mismatch")).toEqual([
      { layer: "semantic", type: "sentence_mismatch", subject: "c_rec", detail: 'negation: the sentence on line 8, tagged with the claim c_rec, holds the negation word "never"', lines: [8] } as never,
    ]);
  });

  test("the coverage counts the sentences by status and the stale confirmations, and the judgment items name the unverified sentences", () => {
    commitStatuses();
    const scanned = paperScan(store, PLANNER, { paper: PAPER }, context());
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    for (const coverage of [scanned.coverage, summary.coverage]) {
      expect(coverage).toMatchObject({ sentencesVerified: counted("c_ref"), sentencesMismatched: counted("c_rec"), sentencesUnverified: counted("c_acc", "c_low"), staleConfirmations: counted("c_acc") });
    }
    expect(scanned.judgmentItems).toBe(3);
    expect(summary.judgmentItems).toBe(3);
    const report = read(outOf(summary.commit), "report.md");
    expect(report).toContain("## Judgment items (3)");
    expect(report).toContain("- Line 6, to confirm: Opus stays within its narrow band. (a person must confirm it states the claim c_acc, in that claim's confirmed list)");
    expect(report).toContain("- Line 5, to confirm: Opus has the lowest false-alarm rate, .71 for Opus. (a person must confirm it states the claim c_low, in that claim's confirmed list)");
    expect(report).toContain("- Sentences unverified: 2 (`c_acc`, `c_low`)");
    expect(report).toContain("- Stale confirmations: 1 (`c_acc`)");
  });

  test("report.md lists each claim's sentences under it, those beneath it that are not verified, and its stale confirmations", () => {
    commitStatuses();
    const report = read(outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit), "report.md");
    expect(report).toContain(`### c_acc: supported but not accepted`);
    expect(report).toContain(`Sentences:\n\n- Line 6 (unverified): Opus stays within its narrow band.; ${UNVERIFIED_REASON}\n\nStale confirmations:\n\n- by the Human on 2026-12-13, of a sentence no longer tagged: Opus stays within its band.\n`);
    expect(report).toContain('Sentences:\n\n- Line 8 (mismatch): Teams should never pick Haiku over Opus.; holds the negation word "never"\n');
    expect(report).toContain("Sentences:\n\n- Line 7 (verified): Haiku is lower than Opus, .75 for Haiku.; confirmed by the Human on 2026-12-13\n");
    commitFiles({ [REGISTRY]: registryText(CLAIMS.map((entry) => (entry.id === "c_low" ? { ...unconfirmed([entry])[0], parents: ["c_acc"], defeaters: [] } : entry))) }, "c_low under c_acc");
    const nested = read(outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit), "report.md");
    expect(nested).toContain(`Sentences not verified beneath it:\n\n- Line 5 on c_low (unverified): ${UNVERIFIED_REASON}\n`);
  });
});

describe("since", () => {
  test("lists the claims whose fingerprint changed, were added or were removed, and every claim is still evaluated", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(first.since).toBeNull();
    const kept = CLAIMS.filter((held) => held.id !== "c_acc");
    const added = claim("c_new", "finding", { op: "less_than", operands: ["opus", "haiku"] }, confirmedAs("Opus beats Haiku."));
    commitFiles({
      [REGISTRY]: registryText([...kept, added]),
      [PAPER]: PAPER_TEXT.replace("Opus stays within its band. <!-- claim: c_acc -->", "Opus beats Haiku. <!-- claim: c_new -->"),
      [DATA]: "model,rate\nopus,0.7134\nhaiku,0.80\n",
    });
    const since = outIn(first.commit, "evaluate");
    const second = paperEvaluate(store, PLANNER, { paper: PAPER, since }, context());
    expect(second.since).toEqual({ out: since, commit: first.commit, changed: ["c_low", "c_rec", "c_ref"], added: ["c_new"], removed: ["c_acc"] });
    expect(second.verdicts).toEqual({ supported_accepted: 1, supported_not_accepted: 1, refuted: 1, untested: 1 });
    const report = read(outOf(second.commit), "report.md");
    expect(report).toContain(`## Changed since \`${first.commit}\`\n\n- Changed: \`c_low\`, \`c_rec\`, \`c_ref\`\n- Added: \`c_new\`\n- Removed: \`c_acc\``);
  });

  test("a change to a sub-claim alone changes its parent's fingerprint", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ [PAPER]: PAPER_TEXT.replace("Haiku is lower than Opus, .75 for Haiku.", "Haiku is below Opus, .75 for Haiku.") });
    const since = outIn(first.commit, "evaluate");
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since }, context()).since).toMatchObject({ changed: ["c_rec", "c_ref"], added: [], removed: [] });
  });

  test("an unchanged paper at a new commit lists no change", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ "README.md": "# Elsewhere\n" });
    const since = outIn(first.commit, "evaluate");
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since }, context()).since).toMatchObject({ changed: [], added: [], removed: [] });
  });

  test("refuses an earlier run of another paper, naming both papers, and writes nothing", () => {
    const other = "papers/other/paper.md";
    commitFiles({ [other]: PAPER_TEXT, "papers/other/claims.json": registryText(), "papers/other/data/rates.csv": RATES });
    const earlier = paperEvaluate(store, PLANNER, { paper: other }, context());
    const since = outIn(earlier.commit, "evaluate", other);
    expect(() => paperEvaluate(store, PLANNER, { paper: PAPER, since }, context())).toThrow(`since ${since} is a run of the paper ${other}, not of ${PAPER}: give an earlier paper_evaluate of ${PAPER}`);
    expect(existsSync(path.join(project, ".tmb", "paper-review", earlier.commit, "papers", "study"))).toBe(false);
    expect(() => paperEvaluate(store, PLANNER, { paper: PAPER, since, out: "review-out" }, context())).toThrow(HandlerError);
    expect(existsSync(path.join(project, "review-out"))).toBe(false);
  });

  test("a defeater's changed answer changes the fingerprint of the claim it sits on", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const registry = JSON.parse(registryText()) as { defeaters: Entry[] };
    registry.defeaters = [{ id: "d1", text: "The labels may be noisy.", answer: "Two raters agreed on every label." }];
    commitFiles({ [REGISTRY]: `${JSON.stringify(registry, null, 2)}\n` });
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(first.commit, "evaluate") }, context()).since).toMatchObject({ changed: ["c_low"], added: [], removed: [] });
  });

  test("a defeater's raisedBy changes the fingerprint of the claim it sits on", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ [REGISTRY]: registryText(CLAIMS, [{ id: "d1", text: "The labels may be noisy.", raisedBy: "agent" }]) });
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(first.commit, "evaluate") }, context()).since).toMatchObject({ changed: ["c_low"], added: [], removed: [] });
  });

  test("a change in the claim answering a defeater lists the claim the defeater sits on as changed", () => {
    commitFiles({ [REGISTRY]: registryText(CLAIMS, [{ id: "d1", answeredBy: "c_acc" }]) }, "answered by c_acc");
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ [PAPER]: PAPER_TEXT.replace("Opus stays within its band.", "Opus stays inside its band.") });
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(first.commit, "evaluate") }, context()).since).toMatchObject({ changed: ["c_acc", "c_low"], added: [], removed: [] });
  });

  test("an operand's query changed to one that gives the same value changes the fingerprint of each claim it is an operand of", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const registry = JSON.parse(registryText()) as { evidence: Entry[] };
    registry.evidence = registry.evidence.map((entry) => (entry.id === "opus" ? { ...entry, query: { file: "data/rates.csv", where: { model: "opus" }, column: "rate", aggregate: "max" } } : entry));
    commitFiles({ [REGISTRY]: `${JSON.stringify(registry, null, 2)}\n` });
    const second = paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(first.commit, "evaluate") }, context());
    expect(second.verdicts).toEqual(first.verdicts);
    expect(second.since).toMatchObject({ changed: ["c_acc", "c_low", "c_rec", "c_ref"], added: [], removed: [] });
  });

  test("a change to over or ties, or to an operand of for_all's inner predicate, changes the claim's fingerprint", () => {
    const grouped = (predicate: Entry) => CLAIMS.map((entry) => (entry.id === "c_low" ? { ...entry, predicate } : entry));
    commitFiles({ [REGISTRY]: registryText(grouped({ op: "for_all", over: { column: "model" }, predicate: { op: "lowest_of", operands: ["opus", "haiku"] } })) }, "c_low for all");
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ [REGISTRY]: registryText(grouped({ op: "for_all", over: { column: "model" }, predicate: { op: "lowest_of", operands: ["opus", "haiku"], ties: "allow" } })) }, "ties");
    const tied = paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(first.commit, "evaluate") }, context());
    expect(tied.since?.changed).toContain("c_low");
    const registry = JSON.parse(registryText(grouped({ op: "for_all", over: { column: "model" }, predicate: { op: "lowest_of", operands: ["opus", "haiku"], ties: "allow" } }))) as { evidence: Entry[] };
    registry.evidence = registry.evidence.map((entry) => (entry.id === "haiku" ? { ...entry, query: { ...(entry.query as Entry), aggregate: "max" } } : entry));
    commitFiles({ [REGISTRY]: `${JSON.stringify(registry, null, 2)}\n` }, "haiku by max");
    const queried = paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(tied.commit, "evaluate") }, context());
    expect(queried.since?.changed).toContain("c_low");
  });

  test("refuses a folder with no verdicts and one outside the repo", () => {
    mkdirSync(path.join(project, "empty"));
    expect(() => paperEvaluate(store, PLANNER, { paper: PAPER, since: "empty" }, context())).toThrow("no verdicts.json in empty");
    expect(() => paperEvaluate(store, PLANNER, { paper: PAPER, since: "../elsewhere" }, context())).toThrow("resolves outside the repo");
  });
});

describe("the same input", () => {
  test("writes the same bytes on every run, nothing outside its out folder, and nothing that carries the time of the run", () => {
    const status = git(project, "status", "--porcelain", "--untracked-files=all");
    const input = { paper: PAPER, vocabulary: "docs/keys.md", out: "review-out" };
    paperEvaluate(store, PLANNER, input, context());
    const first = filesIn(path.join(project, "review-out"));
    paperEvaluate(store, PLANNER, input, context());
    expect(filesIn(path.join(project, "review-out"))).toEqual(first);
    const after = git(project, "status", "--porcelain", "--untracked-files=all").split("\n").filter((line) => !line.includes("review-out/"));
    expect(after.join("\n")).toBe(status);
  });

  test("refuses an out folder that is the repo, outside it or in its git folder", () => {
    for (const out of [".", "../elsewhere", ".git/review"]) expect(() => paperScan(store, PLANNER, { paper: PAPER, out }, context())).toThrow(HandlerError);
  });
});

describe("paper_compare", () => {
  type Comparison = {
    before: { commit: string; paper: string };
    after: { commit: string; paper: string };
    claims: { added: string[]; removed: string[]; changed: { id: string; [part: string]: unknown }[]; unchanged: string[] };
    flips: { id: string; finalVerdict: { before: string; after: string }; accepted: { before: boolean; after: boolean } }[];
    graph: { nodes: { added: unknown[]; removed: unknown[] }; edges: { added: unknown[]; removed: unknown[] } };
    findings: { appeared: { layer: string; type: string; subject: string }[]; gone: { layer: string; type: string; subject: string }[] };
  };
  const compareOut = (commit: string, base: string, paper = PAPER) => path.join(project, outIn(commit, "compare" as "scan", paper), base);
  const comparisonIn = (folder: string) => JSON.parse(read(folder, "comparison.json")) as Comparison;

  function commitEdit(): { base: string; head: string } {
    const base = git(project, "rev-parse", "HEAD");
    const rewritten = confirmedAs("Haiku is lower than Opus, .70 for Haiku.");
    const kept = CLAIMS.filter((held) => held.id !== "c_acc").map((held) => (held.id === "c_low" ? { ...held, scope: "at every effort" } : held.id === "c_ref" ? { ...held, ...rewritten } : held));
    const added = claim("c_new", "finding", { op: "less_than", operands: ["opus", "haiku"] }, confirmedAs("Opus beats Haiku."));
    const head = commitFiles(
      {
        [REGISTRY]: registryText([...kept, added]),
        [PAPER]: PAPER_TEXT.replace(".75 for Haiku", ".70 for Haiku").replace("Opus stays within its band. <!-- claim: c_acc -->", "Opus beats Haiku. <!-- claim: c_new -->").replace("The ratio held, see [the notes](notes.md).", "The ratio held."),
        [DATA]: "model,rate\nopus,0.7134\nhaiku,0.70\n",
      },
      "edit the paper",
    );
    return { base, head };
  }

  test("writes comparison.json and comparison.md with the claims added, removed and changed, each changed part before and after, with no earlier run on disk", () => {
    const { base, head } = commitEdit();
    const summary = paperCompare(store, PLANNER, { paper: PAPER, base }, context());
    const out = compareOut(head, base);
    expect(summary.out).toBe(`.tmb/paper-review/${head}/papers/study/paper.md/compare/${base}`);
    expect(readdirSync(out).sort()).toEqual(["comparison.json", "comparison.md"]);
    expect(readdirSync(path.join(project, ".tmb", "paper-review"))).toEqual([head]);
    const comparison = comparisonIn(out);
    expect(comparison.before).toEqual({ commit: base, paper: PAPER });
    expect(comparison.after).toEqual({ commit: head, paper: PAPER });
    expect(comparison.claims.added).toEqual(["c_new"]);
    expect(comparison.claims.removed).toEqual(["c_acc"]);
    expect(comparison.claims.changed.map((change) => change.id)).toEqual(["c_low", "c_rec", "c_ref"]);
    const low = comparison.claims.changed.find((change) => change.id === "c_low")!;
    expect(low.entry).toEqual([{ field: "scope", before: "at high effort", after: "at every effort" }]);
    expect(low.operands).toEqual([{ id: "haiku", before: { value: 0.74 }, after: { value: 0.7 } }]);
    const ref = comparison.claims.changed.find((change) => change.id === "c_ref")!;
    expect(ref.verdict).toEqual({ before: "refuted", after: "supported" });
    expect(ref.finalVerdict).toEqual({ before: "refuted", after: "supported" });
    expect(ref.accepted).toEqual({ before: false, after: true });
    expect(comparison.graph.nodes).toEqual({ added: [{ id: "c_new", kind: "claim" }], removed: [{ id: "c_acc", kind: "claim" }] });
    expect(summary).toMatchObject({ before: comparison.before, after: comparison.after, claims: { added: 1, removed: 1, changed: 3, unchanged: 0 }, nodes: { added: 1, removed: 1 } });
    const markdown = read(out, "comparison.md");
    expect(markdown).toContain("- Added: `c_new`\n- Removed: `c_acc`\n- Changed: `c_low`, `c_rec`, `c_ref`\n");
    expect(markdown).toContain("### c_low\n");
    expect(markdown).toContain("- Operand `haiku`: 0.74 → 0.7\n");
  });

  test("lists the claims whose final verdict or acceptance flipped with both values, first in comparison.md, and the findings that appeared or went away", () => {
    const { base, head } = commitEdit();
    const summary = paperCompare(store, PLANNER, { paper: PAPER, base }, context());
    const comparison = comparisonIn(compareOut(head, base));
    expect(comparison.flips).toEqual([
      { id: "c_low", finalVerdict: { before: "supported", after: "refuted" }, accepted: { before: false, after: false } },
      { id: "c_rec", finalVerdict: { before: "untested", after: "refuted" }, accepted: { before: false, after: false } },
      { id: "c_ref", finalVerdict: { before: "refuted", after: "supported" }, accepted: { before: false, after: true } },
    ]);
    expect(summary.flips).toBe(3);
    expect(comparison.findings.gone.map(({ layer, type, subject }) => [layer, type, subject])).toContainEqual(["structural", "missing_path", "papers/study/notes.md"]);
    expect(comparison.findings.gone.map(({ layer, type }) => [layer, type])).toEqual([
      ["structural", "missing_path"],
      ["semantic", "number_mismatch"],
      ["norm", "argument_graph.recommendation_support"],
    ]);
    expect(comparison.findings.appeared.map(({ type }) => type)).not.toContain("missing_path");
    expect(summary.findings).toEqual({ appeared: comparison.findings.appeared.length, gone: comparison.findings.gone.length });
    const markdown = read(compareOut(head, base), "comparison.md");
    expect(markdown).toContain("## Flips (3)\n\n- `c_low`: supported → refuted, not accepted → not accepted\n- `c_rec`: untested → refuted, not accepted → not accepted\n- `c_ref`: refuted → supported, not accepted → accepted\n");
    expect(markdown.indexOf("## Flips")).toBeLessThan(markdown.indexOf("## Claims"));
  });

  test("a commit compared with itself reports no change, and the same input writes the same bytes", () => {
    const head = git(project, "rev-parse", "HEAD");
    const summary = paperCompare(store, PLANNER, { paper: PAPER, base: head, commit: "main" }, context());
    expect(summary).toMatchObject({ claims: { added: 0, removed: 0, changed: 0, unchanged: 4 }, flips: 0, nodes: { added: 0, removed: 0 }, edges: { added: 0, removed: 0 }, findings: { appeared: 0, gone: 0 } });
    const out = compareOut(head, head);
    const first = filesIn(out);
    paperCompare(store, PLANNER, { paper: PAPER, base: head, commit: "main" }, context());
    expect(filesIn(out)).toEqual(first);
    expect(comparisonIn(out).claims.unchanged).toEqual(["c_acc", "c_low", "c_rec", "c_ref"]);
  });

  test("two bases get different default out folders, and neither touches the other's files", () => {
    const first = git(project, "rev-parse", "HEAD");
    const { base: second, head } = commitEdit();
    commitFiles({ "README.md": "# Elsewhere\n" });
    const tip = git(project, "rev-parse", "HEAD");
    const fromFirst = paperCompare(store, PLANNER, { paper: PAPER, base: first }, context());
    const kept = filesIn(compareOut(tip, first));
    const fromHead = paperCompare(store, PLANNER, { paper: PAPER, base: head }, context());
    expect(fromFirst.out).not.toBe(fromHead.out);
    expect(filesIn(compareOut(tip, first))).toEqual(kept);
    expect(fromHead.claims).toEqual({ added: 0, removed: 0, changed: 0, unchanged: 4 });
    expect(second).toBe(first);
  });

  test("compares a renamed paper through base_paper", () => {
    const base = git(project, "rev-parse", "HEAD");
    const renamed = "papers/study/article.md";
    git(project, "mv", PAPER, renamed);
    git(project, "commit", "-q", "-m", "rename");
    const summary = paperCompare(store, PLANNER, { paper: renamed, base, base_paper: PAPER }, context());
    expect(summary.before).toEqual({ commit: base, paper: PAPER });
    expect(summary.after.paper).toBe(renamed);
    expect(summary.claims).toEqual({ added: 0, removed: 0, changed: 0, unchanged: 4 });
    expect(() => paperCompare(store, PLANNER, { paper: renamed, base }, context())).toThrow(`the base side, ${base}, cannot be read: no paper ${renamed}`);
  });

  test("refuses a base or commit that cannot be read, naming the side, and writes nothing", () => {
    const head = git(project, "rev-parse", "HEAD");
    expect(() => paperCompare(store, PLANNER, { paper: PAPER, base: "no-such-ref" }, context())).toThrow('the base side, no-such-ref, cannot be read: no commit "no-such-ref"');
    expect(() => paperCompare(store, PLANNER, { paper: PAPER, base: head, commit: "nope" }, context())).toThrow('the commit side, nope, cannot be read: no commit "nope"');
    git(project, "rm", "-q", REGISTRY);
    git(project, "commit", "-q", "-m", "drop the registry");
    expect(() => paperCompare(store, PLANNER, { paper: PAPER, base: head }, context())).toThrow(`the commit side, ${git(project, "rev-parse", "main")}, cannot be read: no registry ${REGISTRY}`);
    expect(() => paperCompare(store, PLANNER, { paper: PAPER, base: "main", commit: head, out: "review-out" }, context())).toThrow(`the base side, main, cannot be read: no registry ${REGISTRY}`);
    expect(existsSync(path.join(project, ".tmb", "paper-review"))).toBe(false);
    expect(existsSync(path.join(project, "review-out"))).toBe(false);
  });

  test("refuses since, which only paper_evaluate takes", () => {
    expect(() => paperCompare(store, PLANNER, { paper: PAPER, base: "main", since: "x" }, context())).toThrow(HandlerError);
    expect(() => paperCompare(store, PLANNER, { paper: PAPER }, context())).toThrow(HandlerError);
  });
});

describe("the review snapshot", () => {
  const SNAPSHOT = "papers/study/paper.review.json";
  const snapshotOf = (commit: string) => read(outOf(commit), "snapshot.json");
  const entryLines = (text: string) => text.split("\n").map((line) => line.trim().replace(/,$/, ""));
  /** The lines only `before` holds and those only `after` holds. */
  const lineDiff = (before: string, after: string) => {
    const was = entryLines(before);
    const is = entryLines(after);
    return { removed: was.filter((line) => !is.includes(line)), added: is.filter((line) => !was.includes(line)) };
  };
  /** A snapshot line's value: a list element, or an input's hash after its key. */
  const valueOf = (line: string): unknown => JSON.parse(line.replace(/^"[^"]+": /, ""));
  const staleOf = (folder: string) => rows(folder).filter((row) => row.type === "stale_snapshot");

  test("paper_evaluate writes snapshot.json with the same bytes for the same inputs at another commit, and no commit, time or out path", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const second = paperEvaluate(store, PLANNER, { paper: PAPER, commit: commitFiles({ "docs/other.md": "# Other\n" }, "unrelated") }, context());
    expect(second.commit).not.toBe(first.commit);
    expect(snapshotOf(second.commit)).toBe(snapshotOf(first.commit));
    const text = snapshotOf(first.commit);
    expect(text).not.toContain(first.commit);
    expect(text).not.toContain(".tmb");
    expect(text).not.toContain(first.committedAt);
    const snapshot = JSON.parse(text) as { version: number; paper: string; registry: string; inputs: Record<string, string>; claims: { id: string }[] };
    expect(snapshot.version).toBe(1);
    expect([snapshot.paper, snapshot.registry]).toEqual([PAPER, REGISTRY]);
    expect(snapshot.inputs).toEqual({ [DATA]: git(project, "rev-parse", `HEAD:${DATA}`), [PAPER]: git(project, "rev-parse", `HEAD:${PAPER}`), [REGISTRY]: git(project, "rev-parse", `HEAD:${REGISTRY}`) });
    expect(snapshot.claims.map((claim) => claim.id)).toEqual(["c_acc", "c_low", "c_rec", "c_ref"]);
  });

  test("puts one node, edge, claim and input on each line, so a changed verdict differs by whole lines", () => {
    const before = snapshotOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    const after = snapshotOf(paperEvaluate(store, PLANNER, { paper: PAPER, commit: commitFiles({ [DATA]: "model,rate\nopus,0.73\nhaiku,0.74\n" }, "opus rises") }, context()).commit);
    expect(entryLines(after).length).toBe(entryLines(before).length);
    const { removed, added } = lineDiff(before, after);
    for (const line of [...removed, ...added]) expect(() => valueOf(line)).not.toThrow();
    const accOf = (lines: string[]) => lines.map((line) => valueOf(line) as { id?: string; finalVerdict?: string }).filter((entry) => entry.id === "c_acc" && entry.finalVerdict !== undefined);
    expect(accOf(removed).map((claim) => claim.finalVerdict)).toEqual(["supported"]);
    expect(accOf(added).map((claim) => claim.finalVerdict)).toEqual(["refuted"]);
    expect(added).toContain(`"${DATA}": "${git(project, "rev-parse", `HEAD:${DATA}`)}"`);
  });

  test("a removed edge is one whole line gone", () => {
    const before = snapshotOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    const without = CLAIMS.map(({ defeaters: _defeaters, ...entry }) => entry);
    const after = snapshotOf(paperEvaluate(store, PLANNER, { paper: PAPER, commit: commitFiles({ [REGISTRY]: registryText(without) }, "no defeater on c_low") }, context()).commit);
    const { removed, added } = lineDiff(before, after);
    expect(removed).toContain(JSON.stringify({ from: "d1", kind: "attacks", to: "c_low" }));
    expect(added.filter((line) => line.includes('"kind":"attacks"'))).toEqual([]);
  });

  test("a commit with no snapshot gets no stale_snapshot finding", () => {
    expect(staleOf(scanOut(paperScan(store, PLANNER, { paper: PAPER }, context()).commit))).toEqual([]);
    expect(staleOf(outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit))).toEqual([]);
  });

  test("a current snapshot gets none; one whose inputs changed gets one from paper_scan and paper_evaluate, naming the input", () => {
    const evaluated = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const current = commitFiles({ [SNAPSHOT]: snapshotOf(evaluated.commit) }, "snapshot");
    expect(staleOf(scanOut(paperScan(store, PLANNER, { paper: PAPER, commit: current }, context()).commit))).toEqual([]);
    expect(staleOf(outOf(paperEvaluate(store, PLANNER, { paper: PAPER, commit: current }, context()).commit))).toEqual([]);

    const moved = commitFiles({ [DATA]: "model,rate\nopus,0.7134\nhaiku,0.76\n" }, "haiku rises");
    const scanned = paperScan(store, PLANNER, { paper: PAPER, commit: moved }, context());
    const evaluatedMoved = paperEvaluate(store, PLANNER, { paper: PAPER, commit: moved }, context());
    for (const folder of [scanOut(scanned.commit), outOf(evaluatedMoved.commit)]) {
      const stale = staleOf(folder);
      expect(stale).toHaveLength(1);
      expect(stale[0]!.layer).toBe("structural");
      expect(stale[0]!.subject).toBe(SNAPSHOT);
      expect(stale[0]!.detail).toContain(DATA);
      expect(stale[0]!.detail).not.toContain(REGISTRY);
    }
    expect(scanned.types["structural.stale_snapshot"]).toBe(1);
    expect(evaluatedMoved.findings.structural).toBeGreaterThan(0);
  });

  test("an unreadable snapshot or one of an unknown version is a finding", () => {
    for (const [text, said] of [
      ["not json", "unreadable"],
      [`${JSON.stringify({ version: 2 })}\n`, "version 2 is unknown"],
    ] as const) {
      const commit = commitFiles({ [SNAPSHOT]: text }, "bad snapshot");
      const stale = staleOf(scanOut(paperScan(store, PLANNER, { paper: PAPER, commit }, context()).commit));
      expect(stale).toHaveLength(1);
      expect(stale[0]!.detail).toContain(said);
    }
  });

  test("paper_evaluate reports a snapshot whose inputs match but whose claims differ; paper_scan, which has no claims, does not", () => {
    const evaluated = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const tampered = snapshotOf(evaluated.commit).replace('"finalVerdict":"refuted"', '"finalVerdict":"supported"');
    expect(tampered).not.toBe(snapshotOf(evaluated.commit));
    const commit = commitFiles({ [SNAPSHOT]: tampered }, "an older engine's snapshot");
    expect(staleOf(scanOut(paperScan(store, PLANNER, { paper: PAPER, commit }, context()).commit))).toEqual([]);
    const stale = staleOf(outOf(paperEvaluate(store, PLANNER, { paper: PAPER, commit }, context()).commit));
    expect(stale).toHaveLength(1);
    expect(stale[0]!.detail).toContain("other claims or another argument graph");
  });

  test("the snapshot is not read by the paper's parser or counted as a data file", () => {
    const evaluated = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const commit = commitFiles({ [SNAPSHOT]: snapshotOf(evaluated.commit) }, "snapshot");
    const again = paperEvaluate(store, PLANNER, { paper: PAPER, commit }, context());
    expect(again.dataFiles).toEqual([DATA]);
    expect(snapshotOf(again.commit)).toBe(snapshotOf(evaluated.commit));
  });
});

describe("the comparison and term checks read their data at the commit", () => {
  const DESIGN = "papers/study/data/design.csv";
  const withNorms = (claims: Entry[], extra: Entry = {}) => {
    const registry = JSON.parse(registryText(claims)) as { norms: Entry };
    registry.norms = { ...registry.norms, factors: { file: "data/design.csv", key: "model", columns: ["size", "vendor"] } };
    return `${JSON.stringify({ ...registry, ...extra }, null, 2)}\n`;
  };

  test("paper_evaluate reads the norms.factors file and reports an uncontrolled comparison as a norm finding", () => {
    commitFiles({ [DESIGN]: "model,size,vendor\nopus,large,anthropic\nhaiku,small,anthropic\n", [REGISTRY]: withNorms(CLAIMS.map((entry) => (entry.id === "c_ref" ? { ...entry, varies: ["vendor"] } : entry))) });
    const out = outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    expect(rows(out).filter((row) => row.type === "argument_graph.uncontrolled_comparison").map((row) => row.subject)).toEqual(["c_low", "c_ref", "c_rec"]);
  });

  test("a norms.factors file or an evidence query file whose path leaves the repo is reported as a missing file of its kind, and both tools run", () => {
    const outside = "../../../design.csv";
    const registry = JSON.parse(withNorms(CLAIMS)) as { norms: { factors: Entry }; evidence: Entry[] };
    registry.norms.factors = { ...registry.norms.factors, file: outside };
    registry.evidence = [...registry.evidence, { id: "far", label: "Far", query: { file: "../../../rates.csv", where: { model: "opus" }, column: "rate", aggregate: "value" } }];
    commitFiles({ [REGISTRY]: `${JSON.stringify(registry, null, 2)}\n` });
    const scanned = scanOut(paperScan(store, PLANNER, { paper: PAPER }, context()).commit);
    const evaluated = outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    for (const out of [scanned, evaluated]) {
      const dead = rows(out).filter((row) => row.type === "dead_data_key");
      expect(dead.map((row) => row.subject)).toEqual(["far"]);
      expect(dead[0]!.detail).toContain("../../../rates.csv is missing at the commit");
    }
    expect(rows(evaluated).filter((row) => row.detail.includes(`the factors file ${outside} is missing`)).map((row) => [row.type, row.subject])).toEqual([
      ["invalid_registry", "c_low"],
      ["invalid_registry", "c_rec"],
      ["invalid_registry", "c_ref"],
    ]);
  });

  test("a change in the claim answering a controlledBy, or in a term the claim's evidence is held to, changes the claim's fingerprint", () => {
    const design = "model,size,vendor\nopus,large,anthropic\nhaiku,small,anthropic\n";
    const controlled = CLAIMS.map((entry) => (entry.id === "c_low" ? { ...entry, controlledBy: [{ factor: "size", answeredBy: "c_acc" }] } : entry));
    const terms = (where: Entry) => ({ terms: [{ id: "rate", words: ["Opus"], file: "data/rates.csv", where }] });
    commitFiles({ [DESIGN]: design, [REGISTRY]: withNorms(controlled, terms({ model: "opus" })) });
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ [PAPER]: PAPER_TEXT.replace("Opus stays within its band.", "Opus stays inside its band.") });
    const second = paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(first.commit, "evaluate") }, context());
    expect(second.since).toMatchObject({ changed: ["c_acc", "c_low"] });
    commitFiles({ [REGISTRY]: withNorms(controlled, terms({ model: "haiku" })) });
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(second.commit, "evaluate") }, context()).since).toMatchObject({ changed: ["c_acc", "c_low", "c_rec", "c_ref"] });
  });
});

describe("a LaTeX paper", () => {
  const TEX = "papers/study/paper.tex";
  const TEX_TEXT = [
    "\\title{A study of rates}",
    "",
    "\\section{Results}",
    "",
    "Opus has the lowest false-alarm rate, .71 for Opus. % claim: c_low",
    "Opus stays within its band. % claim: c_acc",
    "Haiku is lower than Opus, .75 for Haiku. % claim: c_ref",
    "Teams should pick Opus. % claim: c_rec",
    "H1 was supported.",
    "Most runs were short.",
    "The ratio held, see \\href{notes.md}{the notes}.",
    "",
    "The three models:",
    "\\begin{itemize}",
    "\\item Opus",
    "\\item Haiku",
    "\\end{itemize}",
  ].join("\n");
  const notMechanical = (folder: string) => rows(folder).filter((row) => !["retired_name", "missing_path", "count_mismatch"].includes(row.type));
  const texOut = (commit: string, tool: "scan" | "evaluate") => path.join(project, ".tmb", "paper-review", commit, TEX, tool);

  test("paper_scan and paper_evaluate give the same verdicts and findings as on the Markdown paper with the same sentences, tags and registry", () => {
    commitFiles({ [TEX]: TEX_TEXT });
    const markdown = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const latex = paperEvaluate(store, PLANNER, { paper: TEX }, context());
    const markdownOut = outOf(markdown.commit);
    const latexOut = texOut(latex.commit, "evaluate");
    expect(verdictsOf(latexOut).map(({ id, status, fingerprint }) => [id, status, fingerprint])).toEqual(verdictsOf(markdownOut).map(({ id, status, fingerprint }) => [id, status, fingerprint]));
    expect(notMechanical(latexOut)).toEqual(notMechanical(markdownOut));
    expect(latex.verdicts).toEqual(markdown.verdicts);
    expect(latex.claims).toEqual(markdown.claims);

    const markdownScan = paperScan(store, PLANNER, { paper: PAPER }, context());
    const latexScan = paperScan(store, PLANNER, { paper: TEX }, context());
    expect(notMechanical(texOut(latexScan.commit, "scan"))).toEqual(notMechanical(scanOut(markdownScan.commit)));
    expect(latexScan.coverage).toEqual(markdownScan.coverage);
  });

  test("a paper split over \\input files is read whole at the commit, and each finding names the file and line of its sentence", () => {
    const first = commitFiles({
      [TEX]: ["\\section{Results}", "\\input{sections/results}", "Teams should pick Opus. % claim: c_rec", "Most runs were short."].join("\n"),
      "papers/study/sections/results.tex": ["Opus has the lowest false-alarm rate, .71 for Opus. % claim: c_low", "Opus stays within its band. % claim: c_acc", "", "Haiku is lower than Opus, .75 for Haiku. % claim: c_ref", "\\input{more}"].join("\n"),
      "papers/study/more.tex": "Few runs failed, 12 of them.\nSee `papers/study/gone.md` for the runs.\n",
    });
    writeFileSync(path.join(project, "papers/study/more.tex"), "Nothing here.\n");
    const summary = paperEvaluate(store, PLANNER, { paper: TEX, commit: first }, context());
    const out = texOut(summary.commit, "evaluate");
    expect(summary.claims.registered).toBe(4);
    expect(verdictsOf(out).map(({ id, status }) => [id, status])).toEqual([
      ["c_acc", "supported_accepted"],
      ["c_low", "supported_not_accepted"],
      ["c_rec", "untested"],
      ["c_ref", "refuted"],
    ]);
    const mismatch = rows(out).find((row) => row.type === "number_mismatch") as { lines: number[]; files?: string[] };
    expect(mismatch).toMatchObject({ lines: [4], files: ["papers/study/sections/results.tex"] });
    const untagged = rows(out).filter((row) => row.type === "untagged_claim_sentence") as { subject: string; lines: number[]; files?: string[] }[];
    expect(untagged.map(({ subject, lines, files }) => [subject, lines, files])).toEqual([
      ["Few runs failed, 12 of them.", [1], ["papers/study/more.tex"]],
      ["Most runs were short.", [4], undefined],
    ]);
    expect(rows(out).find((row) => row.type === "missing_path")).toMatchObject({ subject: "papers/study/gone.md", lines: [2], files: ["papers/study/more.tex"] });
    const claims = (JSON.parse(read(out, "verdicts.json")) as { claims: { id: string; sentences: { line: number; file?: string }[] }[] }).claims;
    expect(claims.find((claim) => claim.id === "c_ref")!.sentences.map(({ line, file }) => [line, file])).toEqual([[4, "papers/study/sections/results.tex"]]);
    expect(claims.find((claim) => claim.id === "c_rec")!.sentences.map(({ line, file }) => [line, file])).toEqual([[3, undefined]]);
    const report = read(out, "report.md");
    expect(report).toContain("- Line papers/study/sections/results.tex:4 (");
    expect(report).toContain("- Line papers/study/more.tex:1: Few runs failed, 12 of them.");
    expect(report).toContain("- Line 4: Most runs were short.");
    expect(report).toContain("| missing_path | papers/study/gone.md |  | papers/study/more.tex:2 |");
  });

  test("paper_compare on a paper split over an \\input file compares as on a Markdown paper, a changed sentence in the included file showing as its claim's change and naming the file", () => {
    const results = "papers/study/sections/results.tex";
    const resultsText = ["Opus has the lowest false-alarm rate, .71 for Opus. % claim: c_low", "Opus stays within its band. % claim: c_acc", "Haiku is lower than Opus, .75 for Haiku. % claim: c_ref"].join("\n");
    const base = commitFiles({ [TEX]: ["\\section{Results}", "\\input{sections/results}", "Teams should pick Opus. % claim: c_rec"].join("\n"), [results]: resultsText }, "a split paper");
    const head = commitFiles({ [results]: `${resultsText.replace("Opus stays within its band.", "Opus stays inside its band.")}\nSee \`papers/study/gone.md\` for the runs.` }, "edit the included file");
    const markdownHead = commitFiles({ [PAPER]: PAPER_TEXT.replace("Opus stays within its band.", "Opus stays inside its band.") }, "edit the Markdown paper");

    const latex = paperCompare(store, PLANNER, { paper: TEX, base, commit: head }, context());
    const markdown = paperCompare(store, PLANNER, { paper: PAPER, base: head, commit: markdownHead }, context());
    expect(latex.claims).toEqual(markdown.claims);
    expect(latex.claims).toEqual({ added: 0, removed: 0, changed: 1, unchanged: 3 });
    const out = path.join(project, ".tmb", "paper-review", head, TEX, "compare", base);
    const comparison = JSON.parse(read(out, "comparison.json")) as { claims: { changed: { id: string; sentences: unknown }[] } };
    expect(comparison.claims.changed.map((change) => change.id)).toEqual(["c_acc"]);
    expect(comparison.claims.changed[0]!.sentences).toEqual({
      added: [{ line: 2, file: results, text: "Opus stays inside its band.", status: "unverified", reason: expect.any(String) }],
      removed: [{ line: 2, file: results, text: "Opus stays within its band.", status: "verified", reason: expect.any(String) }],
    });
    const rendered = read(out, "comparison.md");
    expect(rendered).toContain(`- Sentence removed, line ${results}:2 (verified): Opus stays within its band.\n`);
    expect(rendered).toContain(`- Sentence added, line ${results}:2 (unverified): Opus stays inside its band.\n`);
    expect(rendered).toContain(`| structural | missing_path | papers/study/gone.md |  | ${results}:4 |`);
  });

  test("a missing or cyclic include is a structural finding at the line of its \\input", () => {
    commitFiles({
      [TEX]: ["\\section{Results}", "Opus has the lowest false-alarm rate, .71 for Opus. % claim: c_low", "\\input{sections/gone}", "\\include{loop}"].join("\n"),
      "papers/study/loop.tex": "Opus stays within its band. % claim: c_acc\n\\input{loop}\n",
    });
    const summary = paperScan(store, PLANNER, { paper: TEX }, context());
    const includes = rows(texOut(summary.commit, "scan")).filter((row) => row.type === "latex_include") as { subject: string; detail: string; lines: number[]; files?: string[] }[];
    expect(includes.map(({ subject, lines, files }) => [subject, lines, files])).toEqual([
      ["papers/study/loop.tex", [2], ["papers/study/loop.tex"]],
      ["papers/study/sections/gone.tex", [3], undefined],
    ]);
    expect(includes[0]!.detail).toContain("papers/study/loop.tex → papers/study/loop.tex");
    expect(includes[1]!.detail).toContain("not a file at the commit");
  });

  test("an \\input or \\bibliography path that leaves the repo is one latex_include naming it, and neither tool refuses", () => {
    commitFiles({ [TEX]: ["\\input{../../../shared/macros}", TEX_TEXT, "\\bibliography{../../../refs}"].join("\n") });
    for (const [tool, run] of [
      ["scan", paperScan],
      ["evaluate", paperEvaluate],
    ] as const) {
      const summary = run(store, PLANNER, { paper: TEX }, context());
      const includes = rows(texOut(summary.commit, tool)).filter((row) => row.type === "latex_include");
      expect(includes.map(({ subject, lines }) => [subject, lines])).toEqual([
        ["../../../refs", [19]],
        ["../../../shared/macros", [1]],
      ]);
    }
  });

  test("the snapshot's inputs, the fingerprints and the stale-snapshot check cover every included .tex file and the .bib file", () => {
    const files = {
      [TEX]: ["\\section{Results}", "\\input{sections/results}", "Teams should pick Opus \\citep{smith}. % claim: c_rec", "\\bibliography{refs}"].join("\n"),
      "papers/study/sections/results.tex": "Opus has the lowest false-alarm rate, .71 for Opus. % claim: c_low\nOpus stays within its band. % claim: c_acc\nHaiku is lower than Opus, .75 for Haiku. % claim: c_ref\n",
      "papers/study/refs.bib": "@article{smith,\n  title = {A paper},\n}\n",
    };
    const first = commitFiles(files);
    const before = paperEvaluate(store, PLANNER, { paper: TEX, commit: first }, context());
    const snapshot = JSON.parse(read(texOut(before.commit, "evaluate"), "snapshot.json")) as { inputs: Record<string, string> };
    expect(Object.keys(snapshot.inputs)).toEqual([REGISTRY, DATA, "papers/study/paper.tex", "papers/study/refs.bib", "papers/study/sections/results.tex"]);
    expect(rows(texOut(before.commit, "evaluate")).map((row) => row.type)).not.toContain("unresolved_citation");
    commitFiles({ "papers/study/paper.review.json": read(texOut(before.commit, "evaluate"), "snapshot.json") }, "snapshot");

    commitFiles({ "papers/study/sections/results.tex": files["papers/study/sections/results.tex"].replace("within its band", "inside its band") }, "edit the include");
    const after = paperEvaluate(store, PLANNER, { paper: TEX, since: path.relative(project, texOut(before.commit, "evaluate")) }, context());
    expect(after.since!.changed).toEqual(["c_acc"]);
    const stale = rows(texOut(after.commit, "evaluate")).find((row) => row.type === "stale_snapshot")!;
    expect(stale.detail).toContain("papers/study/sections/results.tex changed since it was taken");

    commitFiles({ "papers/study/refs.bib": "@article{smith,\n  title = {Another paper},\n}\n" }, "edit the bib");
    const bib = paperScan(store, PLANNER, { paper: TEX }, context());
    expect(rows(texOut(bib.commit, "scan")).find((row) => row.type === "stale_snapshot")!.detail).toContain("papers/study/refs.bib");
  });

  test("an unresolved \\ref or \\cite is the finding the Markdown reader gives, and an unknown construct is latex_unread", () => {
    commitFiles({
      [TEX]: [
        "\\section{Results}",
        "Opus has the lowest false-alarm rate, .71 for Opus, see Table~\\ref{tab:none} and \\cite{nobody}. % claim: c_low",
        "\\begin{widget}Opus stays within its band 99.\\end{widget}",
        "\\addbibresource{refs.bib}",
      ].join("\n"),
      "papers/study/refs.bib": "@book{somebody, title={X}}\n",
    });
    const summary = paperScan(store, PLANNER, { paper: TEX }, context());
    const found = rows(texOut(summary.commit, "scan"));
    expect(found.find((row) => row.type === "dangling_cross_reference")).toMatchObject({ subject: "tab:none", lines: [2] });
    expect(found.find((row) => row.type === "unresolved_citation")).toMatchObject({ subject: "nobody", lines: [2] });
    expect(found.find((row) => row.type === "latex_unread")).toMatchObject({ subject: "\\begin{widget}", lines: [3] });
    expect(summary.claims.leftOut).toContain("c_low");
  });
});

describe("the plan of analyses and the artifacts are read at the commit", () => {
  const PLAN = "papers/study/plan/analyses.csv";
  const withNorms = (norms: Entry, claims: Entry[] = CLAIMS) => {
    const registry = JSON.parse(registryText(claims)) as { norms: Entry };
    return `${JSON.stringify({ ...registry, norms: { ...registry.norms, ...norms } }, null, 2)}\n`;
  };
  const analysed = CLAIMS.map((entry) => (entry.id === "c_acc" ? { ...entry, analysis: "band" } : entry));
  const labelled = PAPER_TEXT.replace("Opus stays within its band.", "In a pre-registered test, Opus stays within its band.");
  const normRows = (folder: string, norm: string) => rows(folder).filter((row) => row.type === norm);

  test("paper_evaluate reads norms.analyses' plan relative to the paper and reports a label the plan does not hold", () => {
    commitFiles({ [PAPER]: labelled, [PLAN]: "id,label,planned\nband,the band test,false\n", [REGISTRY]: withNorms({ analyses: { file: "plan/analyses.csv" } }, analysed) });
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(normRows(outOf(summary.commit), "preregistration.analysis_label_mismatch").map((row) => row.detail)).toEqual([
      'the claim c_acc calls its analysis band "pre-registered" in the sentence "In a pre-registered test, Opus stays within its band." (line 6), but the plan plan/analyses.csv does not hold band as planned',
    ]);
    expect(summary.norms.skipped).not.toContain("preregistration.analysis_label_mismatch");
  });

  test("the plan file is among the snapshot's inputs, and a change in what it holds for a claim's analysis changes that claim's fingerprint", () => {
    commitFiles({ [PAPER]: labelled, [PLAN]: "id,label,planned\nband,the band test,true\n", [REGISTRY]: withNorms({ analyses: { file: "plan/analyses.csv" } }, analysed) });
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const snapshot = JSON.parse(read(outOf(first.commit), "snapshot.json")) as { inputs: Record<string, string> };
    expect(snapshot.inputs[PLAN]).toBe(git(project, "rev-parse", `HEAD:${PLAN}`));
    commitFiles({ [PLAN]: "id,label,planned\nband,the band test,false\n" });
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since: outIn(first.commit, "evaluate") }, context()).since).toMatchObject({ changed: ["c_acc"] });
  });

  test("a plan file missing at the commit is a finding of the rule, not a refused run", () => {
    commitFiles({ [REGISTRY]: withNorms({ analyses: { file: "plan/analyses.csv" } }, analysed) });
    const out = scanOut(paperScan(store, PLANNER, { paper: PAPER }, context()).commit);
    expect(normRows(out, "preregistration.analysis_label_mismatch").map((row) => row.detail)).toEqual(["the plan file plan/analyses.csv that norms.analyses names is not at the commit"]);
  });

  test("a plan file whose path leaves the repo is the plan file's finding, not a refused run", () => {
    commitFiles({ [REGISTRY]: withNorms({ analyses: { file: "../../../plan/analyses.csv" } }, analysed) });
    for (const [out, summary] of [
      [scanOut, paperScan(store, PLANNER, { paper: PAPER }, context())],
      [outOf, paperEvaluate(store, PLANNER, { paper: PAPER }, context())],
    ] as const) {
      expect(normRows(out(summary.commit), "preregistration.analysis_label_mismatch").map((row) => row.detail)).toEqual(["the plan file ../../../plan/analyses.csv that norms.analyses names is not at the commit"]);
    }
  });

  test("paper_scan reports an availability word that disagrees with the declared access, and an artifact path missing at the commit", () => {
    const artifacts = [
      { id: "rates", words: ["rates file"], access: "private" },
      { id: "notes", words: ["lab notes"], access: "public", path: "papers/study/notes" },
    ];
    const text = PAPER_TEXT.replace("Most runs were short.", "The rates file is publicly available. The lab notes are public.");
    commitFiles({ [PAPER]: text, [REGISTRY]: withNorms({ artifacts }) });
    const out = scanOut(paperScan(store, PLANNER, { paper: PAPER }, context()).commit);
    expect(normRows(out, "project.availability_mismatch").map((row) => [row.subject, row.detail, row.lines])).toEqual([
      ["notes", "the artifact notes names the path papers/study/notes, which does not exist at the commit", [10]],
      ["rates", 'the sentence "The rates file is publicly available." (line 10) calls the artifact rates "publicly available", which says public, but norms.artifacts declares its access private', [10]],
    ]);
    commitFiles({ "papers/study/notes/a.md": "notes\n" });
    expect(normRows(scanOut(paperScan(store, PLANNER, { paper: PAPER }, context()).commit), "project.availability_mismatch").map((row) => row.subject)).toEqual(["rates"]);
  });

  test("the paper's source equal to its release tag gives no finding; once it moves on, the finding names the tag and the file", () => {
    const artifacts = [{ id: "paper", words: ["this paper"], access: "public", path: PAPER, release: "v1.0" }];
    commitFiles({ [REGISTRY]: withNorms({ artifacts }) });
    git(project, "tag", "-a", "v1.0", "-m", "release");
    const tagged = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(normRows(scanOut(tagged.commit), "project.source_differs_from_release")).toEqual([]);
    expect(tagged.norms.skipped).not.toContain("project.source_differs_from_release");
    const moved = paperScan(store, PLANNER, { paper: PAPER, commit: commitFiles({ [PAPER]: PAPER_TEXT.replace("Most runs were short.", "Most runs were brief.") }) }, context());
    expect(normRows(scanOut(moved.commit), "project.source_differs_from_release").map((row) => [row.subject, row.detail])).toEqual([
      ["v1.0", `the paper's source at the reviewed commit differs from its release tag v1.0, which the artifact paper names, in ${PAPER}`],
    ]);
  });

  test("a release tag the repo does not have is a registry defect, and the rule is skipped", () => {
    const artifacts = [{ id: "paper", words: ["this paper"], access: "public", path: PAPER, release: "v9" }];
    const summary = paperScan(store, PLANNER, { paper: PAPER, commit: commitFiles({ [REGISTRY]: withNorms({ artifacts }) }) }, context());
    const defects = rows(scanOut(summary.commit)).filter((row) => row.type === "invalid_registry");
    expect(defects.map((row) => row.subject)).toEqual(["norms.artifacts.paper.release"]);
    expect(defects[0]!.detail).toContain("the artifact paper names the release tag v9, which is no tag of the repo");
    expect(summary.norms.skipped).toContain("project.source_differs_from_release");
  });
});

describe("a number the paper writes wrong", () => {
  test("leaves its claim supported but not accepted, and verdicts.json and the report give the line, the number and the value", () => {
    commitFiles({ [PAPER]: PAPER_TEXT.replace(".71 for Opus", ".68 for Opus"), [REGISTRY]: registryText(CLAIMS.map((entry) => (entry.id === "c_low" ? { ...entry, defeaters: [], ...confirmedAs("Opus has the lowest false-alarm rate, .68 for Opus.") } : entry)), []) }, "a wrong number");
    const out = outOf(paperEvaluate(store, PLANNER, { paper: PAPER }, context()).commit);
    const held = (JSON.parse(read(out, "verdicts.json")) as { claims: Entry[] }).claims.find((entry) => entry.id === "c_low")!;
    expect(held).toMatchObject({ status: "supported_not_accepted", accepted: false, wrongNumbers: [{ claim: "c_low", line: 5, text: ".68", operand: "opus", value: 0.7134 }] });
    expect(read(out, "report.md")).toContain("- Line 5 on c_low: writes .68, but opus is 0.7134");
  });
});

describe("claims whose defeaters answer each other", () => {
  const ids = Array.from({ length: 12 }, (_, at) => `c${String(at).padStart(2, "0")}`);
  /** Each claim has one defeater per other claim, answered by it: one cycle through all of them; `under` rests on c00 and c00 on `below`. */
  const files = (below: string) => {
    const entries = ids.map((id) => claim(id, "finding", { op: "less_than", operands: ["opus", "haiku"] }, { defeaters: ids.filter((other) => other !== id).map((other) => `by_${other}`), ...(id === "c00" ? { parents: ["under"] } : {}) }));
    const extra = [
      claim("under", "finding", { op: "less_than", operands: ["opus", "haiku"] }),
      claim("below", "finding", { op: "less_than", operands: ["opus", "haiku"] }, { parents: ["c00"], scope: below }),
    ];
    return { [REGISTRY]: registryText([...entries, ...extra], ids.map((id) => ({ id: `by_${id}`, answeredBy: id }))) };
  };
  const fingerprints = (commit: string) => Object.fromEntries(verdictsOf(outOf(commit)).flatMap((held) => (held.fingerprint === null ? [] : [[held.id, held.fingerprint]])));

  test("12 claims in one cycle are evaluated in under a second, and a change beneath one changes every claim resting on it", () => {
    const first = commitFiles(files("at high effort"), "a cycle");
    const started = performance.now();
    paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(performance.now() - started).toBeLessThan(1000);
    const before = fingerprints(first);
    expect(new Set(Object.values(before)).size).toBe(ids.length + 2);

    const second = commitFiles({ "README.md": "# Elsewhere\n" }, "elsewhere");
    paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(fingerprints(second)).toEqual(before);

    const third = commitFiles(files("at low effort"), "below changes");
    paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const after = fingerprints(third);
    expect(Object.keys(before).filter((id) => after[id] !== before[id]).sort()).toEqual(["below", ...ids, "under"]);
  });
});
