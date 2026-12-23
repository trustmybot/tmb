import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type DocumentGraph, parseDocument, parseLatex, sourceLineOf, structuralDefects, validateRegistry, withSourceFiles } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PAPER = "p/paper.tex";

function parsed(files: Record<string, string>, paper = PAPER): DocumentGraph {
  const result = parseLatex(paper, (file) => files[file]);
  if (!result.ok) throw new Error(result.error.reason);
  return result.document;
}

const texts = (document: DocumentGraph) => document.sentences.map((sentence) => sentence.text);
const checkStructure = (document: DocumentGraph) => structuralDefects(document, validateRegistry({ version: 1, claims: [] })).map(({ type, subject, detail, sites }) => ({ type, subject, detail, lines: sites }));
const typesOf = (document: DocumentGraph) => checkStructure(document).map((finding) => finding.type);

describe("sections and sentences", () => {
  test("reads the abstract, \\section to \\subparagraph, starred too, and the title", () => {
    const document = parsed({
      [PAPER]: [
        "\\title{A study}",
        "\\begin{document}",
        "\\begin{abstract}",
        "We study rates.",
        "\\end{abstract}",
        "\\section{Intro}",
        "\\subsection*{Aim}",
        "\\subsubsection{Scope}",
        "\\paragraph{Note}",
        "\\subparagraph{Detail}",
        "\\end{document}",
      ].join("\n"),
    });
    expect(document.sections.map(({ level, title, line }) => [level, title, line])).toEqual([
      [1, "A study", 1],
      [2, "Abstract", 3],
      [2, "Intro", 6],
      [3, "Aim", 7],
      [4, "Scope", 8],
      [5, "Note", 9],
      [6, "Detail", 10],
    ]);
    expect(document.sentences.find((sentence) => sentence.text === "We study rates.")).toMatchObject({ line: 4, section: 1, kind: "prose" });
  });

  test("splits paragraphs into sentences with their lines, and reduces text macros to their text", () => {
    const document = parsed({
      [PAPER]: ["\\section{Results}", "Opus is \\emph{fast} and \\textbf{exact}.", "It costs \\$5 \\& more~today -- a ``lot''.", "", "A new paragraph."].join("\n"),
    });
    expect(texts(document).slice(1)).toEqual(["Opus is fast and exact.", 'It costs $5 & more today – a "lot".', "A new paragraph."]);
    expect(document.sentences.slice(1).map((sentence) => sentence.line)).toEqual([2, 3, 5]);
  });

  test("a \\footnote is its own sentence, after the sentence it sits in", () => {
    const document = parsed({ [PAPER]: "\\section{A}\nOpus wins.\\footnote{The margin is small.} Haiku loses.\n" });
    expect(texts(document).slice(1)).toEqual(["Opus wins. Haiku loses.", "The margin is small."].flatMap((text) => (text.includes("Haiku") ? ["Opus wins.", "Haiku loses."] : [text])));
  });

  test("expands \\newcommand and \\def without arguments where used", () => {
    const document = parsed({ [PAPER]: "\\newcommand{\\tool}{Checker}\n\\def\\team{the lab}\n\\section{A}\n\\tool{} was built by \\team.\n" });
    expect(texts(document)).toContain("Checker was built by the lab.");
    expect(document.latex!.unread).toEqual([]);
  });
});

describe("claim tags", () => {
  test("a tag tags the sentence it ends, or the sentence on the line before when alone on a line", () => {
    const document = parsed({ [PAPER]: ["\\section{A}", "Opus wins. % claim: c1", "Haiku loses.", "% claim: c2, c3", "Sonnet ties."].join("\n") });
    expect(document.sentences.filter((sentence) => sentence.claims.length > 0).map(({ text, claims }) => [text, claims])).toEqual([
      ["Opus wins.", ["c1"]],
      ["Haiku loses.", ["c2", "c3"]],
    ]);
  });

  test("other comments are stripped, and \\% is not a comment", () => {
    const document = parsed({ [PAPER]: "\\section{A}\nOpus wins 5\\% of runs. % a note 99\n" });
    expect(texts(document)).toContain("Opus wins 5% of runs.");
    expect(document.numbers.map((number) => number.text)).toEqual(["5%"]);
  });
});

describe("includes", () => {
  const FILES = {
    [PAPER]: ["\\section{Results}", "\\input{sections/body}", "Teams pick Opus."].join("\n"),
    "p/sections/body.tex": "Opus has a rate of .71 here. % claim: c4\n\\include{deep}\n",
    "p/deep.tex": "Haiku has 12 runs.\n",
  };

  test("reads \\input and \\include to any depth, and maps each sentence's line to its file", () => {
    const document = parsed(FILES);
    expect(texts(document)).toEqual(["Results", "Opus has a rate of .71 here.", "Haiku has 12 runs.", "Teams pick Opus."]);
    expect(document.sentences.map((sentence) => sourceLineOf(document, PAPER, sentence.line))).toEqual([
      { file: PAPER, line: 1 },
      { file: "p/sections/body.tex", line: 1 },
      { file: "p/deep.tex", line: 1 },
      { file: PAPER, line: 3 },
    ]);
    expect(document.latex!.read).toEqual([PAPER, "p/sections/body.tex", "p/deep.tex"]);
  });

  test("a missing or cyclic include is the structural finding latex_include at the line of its \\input", () => {
    const document = parsed({ [PAPER]: "\\section{A}\nOpus wins.\n\\input{gone}\n\\input{loop}\n", "p/loop.tex": "Haiku loses.\n\\input{loop}\n" });
    const findings: { subject: string; lines: number[]; files?: string[] }[] = checkStructure(document).filter((finding) => finding.type === "latex_include");
    expect(withSourceFiles(findings, document, PAPER).map(({ subject, lines, files }) => [subject, lines, files])).toEqual([
      ["p/gone.tex", [3], undefined],
      ["p/loop.tex", [2], ["p/loop.tex"]],
    ]);
  });

  test("an \\input, \\include or \\bibliography path that leaves the repo is latex_include naming the path as written, and is never read", () => {
    const asked: string[] = [];
    const files: Record<string, string> = { [PAPER]: "\\input{../../shared/macros}\n\\section{A}\nOpus wins \\cite{smith20}.\n\\include{../../../ch}\n\\bibliography{../../refs}\n" };
    const result = parseLatex(PAPER, (file) => {
      asked.push(file);
      return files[file];
    });
    if (!result.ok) throw new Error(result.error.reason);
    const includes = checkStructure(result.document).filter((finding) => finding.type === "latex_include");
    expect(includes.map(({ subject, lines }) => [subject, lines])).toEqual([
      ["../../../ch", [4]],
      ["../../refs", [5]],
      ["../../shared/macros", [1]],
    ]);
    expect(includes[0]!.detail).toContain("not a file at the commit");
    expect(asked).toEqual([PAPER]);
  });

  test("a file included many times is read once, and a cycle through it is still found with its chain", () => {
    const files: Record<string, string> = { [PAPER]: "\\section{A}\n\\input{f0}\n\\input{f0}\n" };
    for (let depth = 0; depth < 8; depth++) files[`p/f${depth}.tex`] = depth < 7 ? `Opus wins.\n\\input{f${depth + 1}}\n\\input{f${depth + 1}}\n` : "Haiku loses.\n\\input{f0}\n";
    const reads = new Map<string, number>();
    const result = parseLatex(PAPER, (file) => {
      reads.set(file, (reads.get(file) ?? 0) + 1);
      return files[file];
    });
    if (!result.ok) throw new Error(result.error.reason);
    expect([...reads.values()].every((count) => count === 1)).toBe(true);
    expect([...reads.keys()].sort()).toEqual(Object.keys(files).sort());
    const cycle = result.document.latex!.includes.find((include) => include.problem === "cycle")!;
    expect(cycle.chain).toEqual(["p/f0.tex", "p/f1.tex", "p/f2.tex", "p/f3.tex", "p/f4.tex", "p/f5.tex", "p/f6.tex", "p/f7.tex", "p/f0.tex"]);
  });

  test("withSourceFiles writes a detail's line of an included file as file:line", () => {
    const document = parsed(FILES);
    expect(withSourceFiles({ detail: "the sentence on line 3 is wrong", line: 3 }, document, PAPER)).toEqual({ detail: "the sentence on line 3 is wrong", line: 3 });
    const included = document.sentences[1]!.line;
    const site: { detail: string; line: number; file?: string } = { detail: `the sentence on line ${included} is wrong`, line: included };
    expect(withSourceFiles(site, document, PAPER)).toEqual({
      detail: "the sentence on line p/sections/body.tex:1 is wrong",
      line: 1,
      file: "p/sections/body.tex",
    });
  });

  test("a Markdown paper is unchanged by withSourceFiles", () => {
    const result = parseDocument("# A\n\nOpus wins.\n");
    if (!result.ok) throw new Error(result.error.reason);
    const value = { line: 3, lines: [3], detail: "line 3" };
    expect(withSourceFiles(value, result.document, "a.md")).toBe(value);
  });
});

describe("references, citations, floats and numbers", () => {
  const FILES = {
    [PAPER]: [
      "\\section{Results}\\label{sec:res}",
      "As Table~\\ref{tab:a} shows, Opus wins \\citep[see][p.~3]{smith20,nobody}.",
      "See \\autoref{fig:x}, \\cref{sec:res}, \\eqref{eq:a} and \\ref{missing}.",
      "The rate is $0.71$ over \\num{120} runs.",
      "\\begin{table}",
      "\\caption{Rates by model.}\\label{tab:a}",
      "\\begin{tabular}{lr}",
      "\\toprule",
      "Model & Rate \\\\",
      "\\midrule",
      "Opus & .93 \\\\",
      "\\bottomrule",
      "\\end{tabular}",
      "\\end{table}",
      "\\begin{figure}",
      "\\includegraphics{plot.png}",
      "\\caption{A plot.}\\label{fig:x}",
      "\\end{figure}",
      "\\begin{equation}",
      "x = 42 \\label{eq:a}",
      "\\end{equation}",
      "\\bibliography{refs}",
    ].join("\n"),
    "p/refs.bib": "@article{smith20,\n  title = {X},\n}\n@misc{other, title = {Y}}\n",
  };

  test("captions, table cells, figures and references are in the graph", () => {
    const document = parsed(FILES);
    expect(document.captions.map(({ kind, number, text }) => [kind, number, text])).toEqual([
      ["table", 1, "Table 1. Rates by model."],
      ["figure", 1, "Figure 1. A plot."],
    ]);
    expect(document.tables.map((table) => table.rows)).toEqual([
      [
        ["Model", "Rate"],
        ["Opus", ".93"],
      ],
    ]);
    expect(document.sentences.filter((sentence) => sentence.kind === "table").map(({ text, line }) => [text, line])).toEqual([
      ["| Model | Rate |", 9],
      ["| Opus | .93 |", 11],
    ]);
    expect(document.figures.map((figure) => figure.src)).toEqual(["plot.png"]);
    expect(document.crossReferences.map(({ kind, target }) => [kind, target])).toEqual([
      ["table", "1"],
      ["figure", "1"],
      ["section", "1"],
      ["equation", "1"],
      ["label", "missing"],
    ]);
  });

  test("a \\cite with optional arguments and several keys resolves against the .bib file; an unknown key is unresolved_citation", () => {
    const document = parsed(FILES);
    expect(document.citations.map((citation) => citation.keys)).toEqual([["smith20", "nobody"]]);
    expect(document.references.map((reference) => reference.key)).toEqual(["smith20"]);
    expect(document.latex!.read).toEqual([PAPER, "p/refs.bib"]);
    const findings = checkStructure(document);
    expect(findings.filter((finding) => finding.type === "unresolved_citation").map(({ subject, lines }) => [subject, lines])).toEqual([["nobody", [2]]]);
    expect(findings.filter((finding) => finding.type === "dangling_cross_reference").map(({ subject, lines }) => [subject, lines])).toEqual([["missing", [3]]]);
  });

  test("biblatex forms resolve against \\addbibresource", () => {
    const document = parsed({ [PAPER]: "\\addbibresource{refs.bib}\n\\section{A}\nAs \\textcite{smith20} and \\parencite[p.~2]{other} show.\n", "p/refs.bib": FILES["p/refs.bib"] });
    expect(document.citations.map((citation) => citation.keys)).toEqual([["smith20"], ["other"]]);
    expect(typesOf(document)).not.toContain("unresolved_citation");
  });

  test("a .bib file missing from the repo is latex_include, and its keys are not reported one by one", () => {
    const document = parsed({ [PAPER]: "\\section{A}\nAs \\cite{smith20} shows.\n\\bibliography{gone}\n" });
    expect(typesOf(document)).toContain("latex_include");
    expect(typesOf(document)).not.toContain("unresolved_citation");
  });

  test("a .bib file of 20,000 entries gives each key the line it starts on", () => {
    const entries = Array.from({ length: 20_000 }, (_, index) => `@article{k${index},\n  title = {T${index}},\n}`);
    const document = parsed({ [PAPER]: "\\section{A}\nOpus wins \\cite{k0,k19999}.\n\\bibliography{big}\n", "p/big.bib": `${entries.join("\n")}\n` });
    const bib = document.latex!.files.find((file) => file.file === "p/big.bib")!;
    expect(document.references.map((reference) => [reference.key, reference.line - bib.offset])).toEqual([
      ["k0", 1],
      ["k19999", 59_998],
    ]);
  });

  test("numbers in inline math, \\num and a decimal with no leading zero are numbers; display math's are not", () => {
    const document = parsed(FILES);
    const numbers = document.numbers.map((number) => [number.text, number.value]);
    expect(numbers).toContainEqual(["0.71", 0.71]);
    expect(numbers).toContainEqual(["120", 120]);
    expect(numbers).toContainEqual([".93", 0.93]);
    expect(numbers.map(([text]) => text)).not.toContain("42");
    expect(texts(document)).not.toContainEqual(expect.stringContaining("42"));
  });
});

describe("unknown constructs", () => {
  test("an unknown environment or a macro with arguments is latex_unread once by name, with its count, and its content is in no sentence", () => {
    const document = parsed({
      [PAPER]: ["\\newcommand{\\pct}[1]{#1\\%}", "\\section{A}", "Opus wins \\pct{5} and \\pct{7}.", "\\begin{widget}secret 99\\end{widget}", "Haiku \\frobnicate{hidden 33} loses."].join("\n"),
    });
    const unread = checkStructure(document).filter((finding) => finding.type === "latex_unread");
    expect(unread.map(({ subject, lines }) => [subject, lines])).toEqual([
      ["\\begin{widget}", [4]],
      ["\\frobnicate", [5]],
      ["\\pct", [3]],
    ]);
    expect(unread[0]!.detail).toContain("used once");
    expect(unread[2]!.detail).toContain("used 2 times");
    const all = texts(document).join(" ");
    for (const hidden of ["secret", "99", "hidden", "33", "5", "7"]) expect(all).not.toContain(hidden);
  });

  test("a self-recursive macro stops at the expansion bound as latex_unread naming it and its line, and the rest of the paper is read", () => {
    const document = parsed({ [PAPER]: ["\\newcommand{\\a}{\\a\\a\\a\\a\\a\\a\\a\\a\\a\\a}", "\\section{A}", "Opus wins \\a here.", "Haiku loses."].join("\n") });
    const unread = checkStructure(document).filter((finding) => finding.type === "latex_unread");
    expect(unread.map(({ subject, lines }) => [subject, lines])).toEqual([["\\a", [3]]]);
    expect(texts(document)).toContain("Haiku loses.");
  });

  test("verbatim and lstlisting bodies are skipped silently, tags and all", () => {
    const document = parsed({ [PAPER]: "\\section{A}\nOpus wins.\n\\begin{verbatim}\nx = 777 % claim: c9\n\\end{verbatim}\n\\begin{lstlisting}\ny = 888\n\\end{lstlisting}\n" });
    expect(document.latex!.unread).toEqual([]);
    expect(document.claimTags).toEqual([]);
    expect(texts(document).join(" ")).not.toMatch(/777|888/);
  });
});

describe("the expanded source's size", () => {
  const fanOut = (depth: number) => {
    const files: Record<string, string> = { [PAPER]: "\\input{f0}\n" };
    for (let at = 0; at < depth; at++) files[`p/f${at}.tex`] = `\\input{f${at + 1}}\n\\input{f${at + 1}}\n`;
    files[`p/f${depth}.tex`] = `${"Opus wins. ".repeat(100)}\n`;
    return files;
  };

  test("files that each include the next twice are refused, naming the limit and the file, instead of expanding without bound", () => {
    const files = fanOut(19);
    const started = performance.now();
    const result = parseLatex(PAPER, (file) => files[file]);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(result).toMatchObject({ ok: false, error: { reason: expect.stringMatching(/^with its includes in place the source passes 16 MiB at the \\input of p\/f\d+\.tex/) } });
  });

  test("a source that includes a file many times within the limit is read", () => {
    const files = fanOut(6);
    expect(parseLatex(PAPER, (file) => files[file]).ok).toBe(true);
  });
});
