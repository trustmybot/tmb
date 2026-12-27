// Unit: a docs task may change only the prose, data and image types on tmb's fixed list, and the
// list in the reference is the one the engine uses (trustmybot/tmb#185).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { DOCS_EXTENSIONS, DOCS_FILENAMES, isDocsFile, isProseOrImage } from "../../../../src/engine/workspace/docs-files.ts";
import { REPO_ROOT } from "../../../lib/paths.ts";

setDefaultTimeout(30_000);

describe("the docs task's file types", () => {
  test("allows prose, data and images, by last extension and without regard to case", () => {
    for (const file of ["docs/guide.md", "README.MD", "notes.txt", "a.rst", "b.adoc", "c.json", "d.yaml", "e.yml", "f.toml", "g.csv", "h.tsv"]) {
      expect(isDocsFile(file)).toBe(true);
    }
    for (const file of ["img/a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "flow.svg", "archive.tar.json"]) expect(isDocsFile(file)).toBe(true);
  });

  test("allows the listed files that carry no extension, in any case, in any folder", () => {
    for (const file of ["LICENSE", "sub/License", "NOTICE", "AUTHORS", "CHANGELOG", "README", "COPYING"]) expect(isDocsFile(file)).toBe(true);
  });

  test("refuses code, markup and query files, and any type the list does not name", () => {
    for (const file of ["src/a.ts", "App.vue", "Card.svelte", "index.html", "q.sql", "Makefile", "build.gradle", "a.mdx", "x.zzunknown", "NOTES"]) {
      expect(isDocsFile(file)).toBe(false);
    }
    // A leading dot starts a hidden file's name, not an extension.
    expect(isDocsFile(".md")).toBe(false);
    expect(isDocsFile("guide.md.ts")).toBe(false);
  });

  test("prose, images and the listed names are docs alone; data and code are not", () => {
    for (const file of ["docs/guide.MD", "flow.svg", "b.JPG", "LICENSE", "sub/readme"]) expect(isProseOrImage(file)).toBe(true);
    for (const file of ["package.json", ".github/workflows/ci.yml", "a.yaml", "b.toml", "c.csv", "d.tsv", "src/a.ts", "Makefile", ".md"]) expect(isProseOrImage(file)).toBe(false);
  });

  test("plain text may be a build's input, so a docs task may change it but it is not docs alone", () => {
    for (const file of ["requirements.txt", "sub/CMakeLists.txt", "notes.TXT"]) {
      expect(isDocsFile(file)).toBe(true);
      expect(isProseOrImage(file)).toBe(false);
    }
  });

  test("the reference lists exactly the engine's types", () => {
    const reference = readFileSync(path.join(REPO_ROOT, "docs", "reference", "README.md"), "utf8");
    const start = reference.indexOf("### What a docs task may change");
    expect(start).toBeGreaterThanOrEqual(0);
    // The section ends at the next heading of level 2.
    const end = reference.indexOf("\n## ", start);
    const section = reference.slice(start, end === -1 ? undefined : end);
    const rows = section.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| Kind"));
    const listed = rows.flatMap((row) => [...row.split("|")[2]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]!));
    expect(listed.toSorted()).toEqual([...DOCS_EXTENSIONS, ...DOCS_FILENAMES].toSorted());
    // The kinds it says make a branch docs alone are the ones the engine takes.
    const docsAlone = rows.filter((row) => /^\| (Prose|Images|Files with no extension) \|/.test(row)).join("");
    expect(listed.filter((type) => docsAlone.includes(`\`${type}\``)).toSorted()).toEqual(listed.filter((type) => isProseOrImage(type.startsWith(".") ? `a${type}` : type)).toSorted());
  });
});
