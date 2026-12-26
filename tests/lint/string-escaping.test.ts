// GitHub's code scan fails a pull request on a replace that escapes or strips only part of what it
// should, and on a regular expression that misses a form of the HTML it reads. This finds the same
// faults before the push (string-escaping.ts, which says what it cannot see).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "../lib/paths.ts";
import { escapingFaults, type Kind } from "./string-escaping.ts";

setDefaultTimeout(30_000);

/** Faults that stay, each by its file and code as a failure writes them, with its reason. */
const EXCEPTIONS: { file: string; code: string; reason: string }[] = [];

describe("string escaping", () => {
  test("no replace and no regular expression has a fault the code scan fails on, but for the exceptions, each still needed", () => {
    const files = [...new Bun.Glob("{src,scripts,tests}/**/*.{ts,tsx}").scanSync(REPO_ROOT)].map((file) => file.split(path.sep).join("/")).sort();
    expect(files.length).toBeGreaterThan(1000);
    const needed = new Set<string>();
    const faults = files.flatMap((file) =>
      escapingFaults(file, readFileSync(path.join(REPO_ROOT, file), "utf8")).flatMap(({ line, kind, code, instead }) => {
        const exception = EXCEPTIONS.find((listed) => listed.file === file && listed.code === code);
        if (exception) needed.add(`${file} ${code}`);
        return exception ? [] : [`${file}:${line} ${kind}: ${code}. Write ${instead}`];
      }),
    );
    // In a failure: write what the line says. An exception reported as no longer needed: take it off the list.
    expect({ faults, notNeeded: EXCEPTIONS.filter(({ file, code }) => !needed.has(`${file} ${code}`)) }).toEqual({ faults: [], notNeeded: [] });
  });
});

describe("the lint of string escaping", () => {
  const kinds = (code: string) => escapingFaults("a.ts", code).map((fault) => fault.kind);

  const SAMPLES: [Kind, { wrong: string[]; right: string[] }][] = [
    ["first match only", {
      wrong: [`s.replace("&", "?");`, `s.replace(/"/, "'");`, `s.replace("../", "");`, `s.replace(" ", "%20");`, `s.replace("[", "");`],
      right: [`s.replaceAll("&", "?");`, `s.replace(/"/g, "'");`, `s.replace("a", "b");`, `s.replace("[", "").replace("]", "");`, `s.replace("\\n", "");`, `while (s.includes("&")) s = s.replace("&", "+");`],
    }],
    ["backslash not escaped", {
      wrong: [String.raw`s.replace(/\|/g, "\\|");`, String.raw`s.replace(/['"]/g, "\\$&");`, String.raw`const DOT = /\./g; s.replace(DOT, "\\.");`,
        String.raw`let t = s.trim(); t = t.replace(/"/g, '\\"');`,
        String.raw`function f(t) { return t.replace(/"/g, '\\"'); } function g(t) { t = t.trim(); return t; }`],
      right: [String.raw`s.replace(/[\\|]/g, "\\$&");`, String.raw`s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");`, String.raw`const t = JSON.stringify(s); t.slice(1).replace(/'/g, "\\'");`, String.raw`s.replace(/\|/g, "/");`,
        String.raw`let t = s.replace(/\\/g, "\\\\"); t = t.replace(/"/g, '\\"');`,
        String.raw`function f(t) { t = t.replace(/\\/g, "\\\\"); t = t.trim(); return t.replace(/"/g, '\\"'); }`,
        String.raw`let t = s; if (raw) t = t.replace(/\\/g, "\\\\"); t = t.replace(/"/g, '\\"');`,
        String.raw`let t = ""; for (const c of s) t += c; t = t.replace(/"/g, '\\"');`,
        String.raw`s.replace(/[\\\n]/g, (c) => codes[c]).replace(/"/g, '\\"');`],
    }],
    ["one pass", {
      wrong: [`s.replace(/<[^>]+>/g, "");`, `s.replace(/<!--[\\s\\S]*?-->/g, "");`, `s.replace(/\\.\\.\\//g, "");`, `s.replace(/(?:[.][.][/])+/g, "");`, `s.replace(/<script\\b[^>]*>/gi, "");`],
      right: [`do { was = s; s = s.replace(/<[^>]+>/g, ""); } while (s !== was);`, `s.replace(/<[^>]+>/g, " ");`, `s.replace(/<b[^>]*>/g, "");`, `s.replace(/<!-- -->/g, "");`, `s.replace(/[./]/g, "");`, `s.replace(/[./]+/g, "");`, String.raw`s.replace(/[\s\.\/_-]+/g, "");`],
    }],
    ["tag filter", {
      wrong: [String.raw`/<script>([\s\S]*?)<\/script>/;`, String.raw`/<script[^>]*>([\s\S]*?)<\/script>/i;`, String.raw`/<style[^>]*>([^]*?)<\/style\b[^>]*>/;`, `/<!--.*--!?>/;`, `/-->/;`],
      right: [String.raw`/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/i;`, String.raw`/<!--[\s\S]*?--!?>/;`, `/<[^>]*>/;`, `/--!?>/;`],
    }],
    ["escaped twice", {
      wrong: [`s.replace(/</g, "&lt;").replace(/&/g, "&amp;");`, `s.replace(/&amp;/g, "&").replace(/&lt;/g, "<");`, `const t = s.replaceAll(" ", "%20"); t.replaceAll("%", "%25");`],
      right: [`s.replace(/&/g, "&amp;").replace(/</g, "&lt;");`, `s.replace(/&lt;/g, "<").replace(/&amp;/g, "&");`],
    }],
    ["replaced by itself", {
      wrong: [String.raw`s.replace(/\./g, "\.");`, `s.replaceAll("&", "&");`],
      right: [String.raw`s.replace(/\\/g, "\\\\");`, `s.replace(/a/gi, "a");`],
    }],
  ];

  // Beside a replace whose pattern is a name, a file is always parsed; alone, only when it shows a sign.
  test.each(SAMPLES)("%s: fails the wrong code and passes the right code, alone and beside another replace", (kind, { wrong, right }) => {
    for (const beside of ["", "\nother.replace(NAME, more);"]) {
      expect(wrong.map((code) => [code, kinds(code + beside)])).toEqual(wrong.map((code) => [code, [kind]]));
      expect(right.map((code) => [code, kinds(code + beside)])).toEqual(right.map((code) => [code, []]));
    }
  });

  test("names the line of the replace, not of its chain, its code and what to write instead", () => {
    expect(escapingFaults("a.ts", `const text = html\n  .trim()\n  .replace(/<[^>]+>/g, "");`)).toEqual([
      { line: 3, kind: "one pass", code: `replace(/<[^>]+>/g, "")`, instead: "the replace repeated until the text stays the same; in a test, textOf of tests/unit/dashboard/html-text.ts" },
    ]);
  });
});
