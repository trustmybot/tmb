// paper_scan and paper_evaluate: the planner's alone (checks.dry-run); they read the paper, its registry
// and its data at one commit through git, write only their out folder, the same bytes each run, and
// with since list the claims whose fingerprint changed.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { defaultPermissions } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { HandlerError, OPERATIONS, paperEvaluate, paperScan, toolsOutOfReach } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSettings } from "../../../../lib/config.ts";
import { git } from "../../../../lib/git.ts";
import { gitRepo } from "../../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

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

const CLAIMS: Entry[] = [
  claim("c_low", "finding", { op: "lowest_of", operands: ["opus", "haiku"] }, { defeaters: ["d1"] }),
  claim("c_acc", "finding", { op: "within", operands: ["opus"], lower: 0.7, upper: 0.72 }),
  claim("c_ref", "finding", { op: "less_than", operands: ["haiku", "opus"] }, { parents: ["c_rec"] }),
  claim("c_rec", "recommendation", { op: "less_than", operands: ["opus", "haiku"] }),
];

function registryText(claims: Entry[] = CLAIMS): string {
  return `${JSON.stringify(
    {
      claims,
      evidence: [rate("opus", "opus", "Opus"), rate("haiku", "haiku", "Haiku")],
      defeaters: [{ id: "d1", text: "The labels may be noisy." }],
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
const outOf = (commit: string) => path.join(project, ".tmb", "paper-review", commit.slice(0, 8));
const read = (folder: string, file: string) => readFileSync(path.join(folder, file), "utf8");
const rows = (folder: string) => read(folder, "findings.jsonl").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { layer: string; type: string; subject: string; lines: number[] });
const typesOf = (folder: string, layer: string) => rows(folder).filter((row) => row.layer === layer).map((row) => row.type);
const verdictsOf = (folder: string) => (JSON.parse(read(folder, "verdicts.json")) as { claims: { id: string; status: string; fingerprint: string | null }[] }).claims;
const filesIn = (folder: string) => Object.fromEntries(readdirSync(folder).sort().map((file) => [file, read(folder, file)]));

describe("the operation table", () => {
  for (const tool of ["paper_scan", "paper_evaluate"] as const) {
    test(`${tool} is a write to its out folder with a closed schema needing paper, and only the planner may call it`, () => {
      const operation = OPERATIONS[tool];
      expect(operation.inputSchema.additionalProperties).toBe(false);
      expect(operation.inputSchema.required).toEqual(["paper"]);
      expect(operation.annotations).toEqual({ readOnlyHint: false, openWorldHint: false });
      expect("permission" in operation && operation.permission).toBe("checks.dry-run");
      expect(toolsOutOfReach(defaultPermissions("planner"))).not.toContain(tool);
      for (const role of ["worker", "reviewer"] as const) expect(toolsOutOfReach(defaultPermissions(role))).toContain(tool);
    });
  }

  test("refuses a worker and the reviewer, writing nothing", async () => {
    for (const actor of [WORKER, REVIEWER]) {
      for (const tool of ["paper_scan", "paper_evaluate"] as const) {
        await expect(Promise.resolve().then(() => OPERATIONS[tool].run(store, actor, { paper: PAPER }, context()))).rejects.toThrow("(checks.dry-run)");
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
    expect(verdictsOf(outOf(tip.commit)).find((held) => held.id === "c_ref")!.status).toBe("supported_accepted");
    expect(typesOf(outOf(tip.commit), "structural")).not.toContain("invalid_registry");
  });

  test("reads the selected workspace repo despite inherited Git directory and index settings", () => {
    const selected = path.join(project, "selected");
    const other = path.join(project, "other");
    const fetched = gitRepo(selected, { [PAPER]: PAPER_TEXT, [REGISTRY]: registryText(), [DATA]: RATES });
    writeFileSync(path.join(selected, DATA), "model,rate\nopus,0.7134\nhaiku,0.70\n");
    git(selected, "add", DATA);
    git(selected, "commit", "-q", "-m", "local rates");
    const local = git(selected, "rev-parse", "HEAD");
    git(selected, "update-ref", "refs/remotes/origin/main", fetched);
    gitRepo(other, { [PAPER]: "# A different paper\n", [REGISTRY]: "{}", [DATA]: RATES });
    writeSettings(project, { base_branch: null, repos: { selected: { base_branch: "main" }, other: { base_branch: "main" } } });

    const args = { paper: PAPER, out: "review" };
    expect(() => paperEvaluate(store, PLANNER, args, context())).toThrow("name the one this works in with repo");
    const inherited = {
      GIT_DIR: path.join(other, ".git"),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: path.join(other, ".git", "index"),
    };
    const original = Object.entries(inherited).map(([name]) => [name, process.env[name]] as const);
    const out = path.join(selected, "review");
    try {
      Object.assign(process.env, inherited);
      expect(paperEvaluate(store, PLANNER, { ...args, repo: "selected" }, context()).commit).toBe(fetched);
      expect(verdictsOf(out).find(({ id }) => id === "c_ref")?.status).toBe("refuted");
      expect(paperEvaluate(store, PLANNER, { ...args, repo: "selected", commit: "main" }, context()).commit).toBe(local);
      expect(verdictsOf(out).find(({ id }) => id === "c_ref")?.status).toBe("supported_accepted");
      for (const [name, value] of Object.entries(inherited)) expect(process.env[name]).toBe(value);
      expect(existsSync(path.join(other, "review"))).toBe(false);
    } finally {
      for (const [name, value] of original) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("reads the original pinned commit when Git replacement objects are disabled", () => {
    const pinned = git(project, "rev-parse", "HEAD");
    const replacement = commitFiles({ [DATA]: "model,rate\nopus,0.7134\nhaiku,0.70\n" }, "replacement rates");
    git(project, "replace", pinned, replacement);

    const input = { paper: PAPER, commit: pinned };
    const refVerdict = () => verdictsOf(outOf(pinned)).find(({ id }) => id === "c_ref")?.status;
    const original = process.env.GIT_NO_REPLACE_OBJECTS;
    try {
      delete process.env.GIT_NO_REPLACE_OBJECTS;
      expect(paperEvaluate(store, PLANNER, input, context()).commit).toBe(pinned);
      expect(refVerdict()).toBe("supported_accepted");

      process.env.GIT_NO_REPLACE_OBJECTS = "1";
      expect(paperEvaluate(store, PLANNER, input, context()).commit).toBe(pinned);
      expect(refVerdict()).toBe("refuted");
    } finally {
      if (original === undefined) delete process.env.GIT_NO_REPLACE_OBJECTS;
      else process.env.GIT_NO_REPLACE_OBJECTS = original;
    }
  });

  test("refuses a missing paper, registry or data file at the commit by its path", () => {
    expect(() => paperScan(store, PLANNER, { paper: "papers/study/none.md" }, context())).toThrow("no paper papers/study/none.md");
    expect(() => paperScan(store, PLANNER, { paper: PAPER, registry: "papers/study/other.json" }, context())).toThrow("no registry papers/study/other.json");
    git(project, "rm", "-q", DATA);
    git(project, "commit", "-q", "-m", "drop the data");
    mkdirSync(path.dirname(path.join(project, DATA)), { recursive: true });
    writeFileSync(path.join(project, DATA), RATES);
    expect(() => paperEvaluate(store, PLANNER, { paper: PAPER }, context())).toThrow(`no data file ${DATA}`);
    expect(paperScan(store, PLANNER, { paper: PAPER }, context()).claims.registered).toBe(4);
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
    const out = outOf(summary.commit);
    expect(readdirSync(out).sort()).toEqual(["argument-graph.json", "findings.jsonl", "summary.json"]);
    expect(typesOf(out, "structural")).toEqual(["untagged_claim_sentence", "retired_name", "missing_path", "count_mismatch"]);
    expect(rows(out).find((row) => row.type === "missing_path")).toMatchObject({ subject: "papers/study/notes.md", lines: [11] });
    expect(rows(out).find((row) => row.type === "count_mismatch")).toMatchObject({ subject: "three models", lines: [13] });
    expect(typesOf(out, "semantic")).toEqual([]);
    expect(typesOf(out, "norm")).toEqual([]);
    expect(summary.norms).toEqual({ findings: 0, skipped: ["venue.abstract_word_limit", "venue.anonymous_authors", "preregistration.deviations_stated", "project.release_links"], overridden: 1 });
    expect(summary.claims).toEqual({ registered: 4, inGraph: 4, leftOut: [] });
    expect(JSON.parse(read(out, "summary.json"))).toEqual(summary);
  });

  test("finds a retired name only with a vocabulary", () => {
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(typesOf(outOf(summary.commit), "structural")).not.toContain("retired_name");
    expect(summary.vocabulary).toBeNull();
  });

  test("a structural norm's finding is reported on the scan", () => {
    commitFiles({ [PAPER]: PAPER_TEXT.replace("H1 was supported.", "H2 was supported.") });
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(typesOf(outOf(summary.commit), "norm")).toEqual(["preregistration.hypotheses_reported", "project.internal_codes"]);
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

  test("leaves out the claims of a tag naming no registry claim, and keeps the other analyses running", () => {
    commitFiles({ [PAPER]: `${PAPER_TEXT}Opus is fast. <!-- claim: c_none -->\n` });
    const summary = paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(summary.claims.leftOut).toEqual(["c_none"]);
    expect(typesOf(outOf(summary.commit), "structural")).toContain("unknown_claim_tag");
  });
});

describe("paper_evaluate", () => {
  test("writes each claim's final verdict and the report, findings by layer, skipped and overridden norms and the counted judgment items", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER, vocabulary: "docs/keys.md" }, context());
    const out = outOf(summary.commit);
    expect(readdirSync(out).sort()).toEqual(["argument-graph.json", "findings.jsonl", "report.md", "summary.json", "verdicts.json"]);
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
    expect(report).toContain("- d1: the defeater d1 has no answer");
    expect(report).toContain("### c_rec: untested\n\nReason chain:\n\n- c_rec (untested): the sub-claim c_ref is refuted\n- c_ref (refuted): haiku = 0.74 is not less than opus = 0.7134");
    expect(report).toContain("- Line 5: .71 matched opus");
    for (const heading of ["### Structural", "### Semantic", "### Reporting guideline", "## Reporting guidelines skipped", "## Findings overridden", "## Judgment items (1)"]) expect(report).toContain(heading);
    expect(report).toContain("| count_mismatch | three models | says 3, lists 2 | 13 |");
    expect(report).toContain("- venue.anonymous_authors (venue, prohibition): the registry sets no reporting guideline setting venue.anonymous");
    expect(report).toContain('- project.internal_codes on "H1" (line 9), overridden by preregistration.hypotheses_reported');
    expect(report).toContain("- Line 10: Most runs were short.");
  });

  test("writes a fingerprint per claim in the argument graph and the verdicts", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    const out = outOf(summary.commit);
    const graph = JSON.parse(read(out, "argument-graph.json")) as { nodes: { id: string; kind: string; fingerprint?: string }[] };
    const fingerprints = Object.fromEntries(verdictsOf(out).map((held) => [held.id, held.fingerprint]));
    for (const node of graph.nodes.filter((held) => held.kind === "claim")) expect(node.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.fromEntries(graph.nodes.filter((held) => held.kind === "claim").map((node) => [node.id, node.fingerprint]))).toEqual(fingerprints as Record<string, string>);
  });

  test("a scan after an evaluation leaves only the scan's files", () => {
    const summary = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    paperScan(store, PLANNER, { paper: PAPER }, context());
    expect(readdirSync(outOf(summary.commit)).sort()).toEqual(["argument-graph.json", "findings.jsonl", "summary.json"]);
  });
});

describe("seeded paper review outcomes", () => {
  const fixture = (file: string) => readFileSync(new URL(`../../paper/fixtures/seeded-review/${file}`, import.meta.url), "utf8");
  const paper = fixture("paper.md");
  const registry = fixture("claims.json");
  const data = fixture("data/rates.csv");
  const control: Record<string, string> = { [PAPER]: paper, [REGISTRY]: registry, [DATA]: data };
  const accepted = {
    minimum: "supported_accepted",
    "reported-rate": "supported_accepted",
    "target-band": "supported_accepted",
    "use-aster": "supported_accepted",
  };

  const cases: {
    name: string;
    files: Record<string, string>;
    verdicts: typeof accepted;
    findings: ReturnType<typeof rows>;
    reportText: string[];
  }[] = [
    {
      name: "clean control produces no false alarms",
      files: {},
      verdicts: accepted,
      findings: [],
      reportText: ["- Line 3: .71 matched aster"],
    },
    {
      name: "drifted number produces a finding even with a supported predicate",
      files: { [PAPER]: paper.replace(".71 for Aster", ".68 for Aster") },
      verdicts: accepted,
      findings: [{ layer: "semantic", type: "number_mismatch", subject: ".68 for aster", lines: [3] }],
      reportText: ["| number_mismatch | .68 for aster |"],
    },
    {
      name: "wrong superlative in prose is missed and the registered claim stays accepted",
      files: { [PAPER]: paper.replace("Aster has the lowest rate.", "Birch has the lowest rate.") },
      verdicts: accepted,
      findings: [],
      reportText: ["- minimum (supported): aster = 0.7134 is the lowest of aster, birch"],
    },
    {
      name: "recommendation resting on a refuted claim produces a finding",
      files: { [REGISTRY]: registry.replace('"lower": 0.7, "upper": 0.72', '"lower": 0.75, "upper": 0.8') },
      verdicts: { ...accepted, "target-band": "refuted", "use-aster": "untested" },
      findings: [{ layer: "norm", type: "argument_graph.recommendation_support", subject: "use-aster", lines: [6] }],
      reportText: ["| argument_graph.recommendation_support | use-aster | the recommendation use-aster rests on target-band (refuted) | 6 |"],
    },
    {
      name: "unanswered defeater is listed on the claim without a finding row",
      files: { [REGISTRY]: registry.replace(', "answer": "A second rater verified the labels."', "") },
      verdicts: { ...accepted, minimum: "supported_not_accepted" },
      findings: [],
      reportText: ["### minimum: supported but not accepted", "- label-audit: the defeater label-audit has no answer"],
    },
  ];

  for (const { name, files, verdicts, findings, reportText } of cases) {
    test(name, () => {
      for (const [file, seeded] of Object.entries(files)) expect(seeded).not.toBe(control[file]);
      const commit = commitFiles({ ...control, ...files }, name);
      const input = { paper: PAPER, commit };
      const out = outOf(commit);
      const summary = paperEvaluate(store, PLANNER, input, context());
      expect(summary.dataFiles).toEqual([DATA]);
      expect(summary.judgmentItems).toBe(0);
      expect(Object.fromEntries(verdictsOf(out).map(({ id, status }) => [id, status]))).toEqual(verdicts);
      expect(rows(out).map(({ layer, type, subject, lines }) => ({ layer, type, subject, lines }))).toEqual(findings);

      const report = read(out, "report.md");
      for (const text of reportText) expect(report).toContain(text);
      if (verdicts.minimum === "supported_accepted") expect(report).not.toContain("Unanswered defeaters:");

      const first = filesIn(out);
      rmSync(out, { recursive: true });
      paperEvaluate(store, PLANNER, input, context());
      expect(filesIn(out)).toEqual(first);
    });
  }
});

describe("since", () => {
  test("lists the claims whose fingerprint changed, were added or were removed, and every claim is still evaluated", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    expect(first.since).toBeNull();
    const kept = CLAIMS.filter((held) => held.id !== "c_acc");
    const added = claim("c_new", "finding", { op: "less_than", operands: ["opus", "haiku"] });
    commitFiles({
      [REGISTRY]: registryText([...kept, added]),
      [PAPER]: PAPER_TEXT.replace("Opus stays within its band. <!-- claim: c_acc -->", "Opus beats Haiku. <!-- claim: c_new -->"),
      [DATA]: "model,rate\nopus,0.7134\nhaiku,0.80\n",
    });
    const since = path.posix.join(".tmb", "paper-review", first.commit.slice(0, 8));
    const second = paperEvaluate(store, PLANNER, { paper: PAPER, since }, context());
    expect(second.since).toEqual({ out: since, commit: first.commit, changed: ["c_low", "c_rec", "c_ref"], added: ["c_new"], removed: ["c_acc"] });
    expect(second.verdicts).toEqual({ supported_accepted: 1, supported_not_accepted: 1, refuted: 1, untested: 1 });
    const report = read(outOf(second.commit), "report.md");
    expect(report).toContain(`## Changed since \`${first.commit}\`\n\n- Changed: \`c_low\`, \`c_rec\`, \`c_ref\`\n- Added: \`c_new\`\n- Removed: \`c_acc\``);
  });

  test("a change to a sub-claim alone changes its parent's fingerprint", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ [PAPER]: PAPER_TEXT.replace("Haiku is lower than Opus, .75 for Haiku.", "Haiku is below Opus, .75 for Haiku.") });
    const since = path.posix.join(".tmb", "paper-review", first.commit.slice(0, 8));
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since }, context()).since).toMatchObject({ changed: ["c_rec", "c_ref"], added: [], removed: [] });
  });

  test("an unchanged paper at a new commit lists no change", () => {
    const first = paperEvaluate(store, PLANNER, { paper: PAPER }, context());
    commitFiles({ "README.md": "# Elsewhere\n" });
    const since = path.posix.join(".tmb", "paper-review", first.commit.slice(0, 8));
    expect(paperEvaluate(store, PLANNER, { paper: PAPER, since }, context()).since).toMatchObject({ changed: [], added: [], removed: [] });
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

  test.skipIf(process.platform === "win32")("preserves private permissions when replacing evaluation and scan output", () => {
    const input = { paper: PAPER, out: "review" };
    paperEvaluate(store, PLANNER, input, context());
    const out = path.join(project, "review");
    const report = path.join(out, "report.md");
    const findings = path.join(out, "findings.jsonl");
    const expected = filesIn(out);
    chmodSync(report, 0o600);
    chmodSync(findings, 0o640);

    paperEvaluate(store, PLANNER, input, context());
    expect(filesIn(out)).toEqual(expected);
    expect(statSync(report).mode & 0o777).toBe(0o600);
    expect(statSync(findings).mode & 0o777).toBe(0o640);

    paperScan(store, PLANNER, input, context());
    expect(statSync(findings).mode & 0o777).toBe(0o640);
    expect(existsSync(report)).toBe(false);
  });

  test("refuses linked output files before overwriting an earlier evaluation", () => {
    const input = { paper: PAPER, out: "review" };
    paperEvaluate(store, PLANNER, input, context());
    const out = path.join(project, "review");
    const target = path.join(project, "own-report.md");
    const destination = path.join(out, "report.md");
    writeFileSync(target, "# Our own report\n");
    writeFileSync(path.join(out, "findings.jsonl"), "previous findings\n");
    rmSync(destination);
    symlinkSync(target, destination);
    const before = filesIn(out);

    for (const tool of [paperEvaluate, paperScan]) {
      expect(() => tool(store, PLANNER, input, context())).toThrow(/unsafe paper review output.*report\.md/i);
      expect(filesIn(out)).toEqual(before);
      expect(readlinkSync(destination)).toBe(target);
      expect(read(project, "own-report.md")).toBe("# Our own report\n");
    }
  });

  test("refuses a dangling output link, a hard link and a directory without changing other outputs", () => {
    const out = path.join(project, "review");
    const target = path.join(project, "own-findings.jsonl");
    mkdirSync(out);
    writeFileSync(path.join(out, "argument-graph.json"), "previous graph\n");
    const destination = path.join(out, "findings.jsonl");
    const scan = () => paperScan(store, PLANNER, { paper: PAPER, out: "review" }, context());
    symlinkSync(target, destination);
    expect(scan).toThrow(/unsafe paper review output.*findings\.jsonl/i);
    expect(readlinkSync(destination)).toBe(target);
    expect(existsSync(target)).toBe(false);

    rmSync(destination);
    writeFileSync(target, "own findings\n");
    linkSync(target, destination);
    expect(scan).toThrow(/unsafe paper review output.*findings\.jsonl/i);
    expect(read(project, "own-findings.jsonl")).toBe("own findings\n");

    rmSync(destination);
    mkdirSync(destination);
    expect(scan).toThrow(/unsafe paper review output.*findings\.jsonl/i);
    expect(read(out, "argument-graph.json")).toBe("previous graph\n");
    expect(existsSync(path.join(out, "summary.json"))).toBe(false);
  });

  test("refuses an out folder that is the repo, outside it or in its git folder", () => {
    for (const out of [".", "../elsewhere", ".git/review"]) expect(() => paperScan(store, PLANNER, { paper: PAPER, out }, context())).toThrow(HandlerError);
  });
});
