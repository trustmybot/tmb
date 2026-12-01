import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SIDEBAR, SOURCE_URL, buildWiki, generatedLine, pageName, readDocs } from "../../../scripts/wiki.ts";
import { INLINE_LINK, REFERENCE_DEFINITION, anchorsOf, proseLines } from "../../../scripts/markdown-links.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const REPO = path.join(import.meta.dir, "..", "..", "..");

function wikiOf(files: Record<string, string>): Map<string, string> {
  return buildWiki(new Map(Object.entries(files)));
}

/** The page body without the generated line and the blank line after it. */
function body(page: string | undefined): string {
  return (page ?? "").split("\n").slice(2).join("\n");
}

describe("pageName", () => {
  test("docs/README.md is Home", () => {
    expect(pageName("README.md")).toBe("Home");
  });

  test("a folder's README takes the folder's path", () => {
    expect(pageName("contributing/README.md")).toBe("contributing");
    expect(pageName("a/b/README.md")).toBe("a-b");
  });

  test("any other page is its path without .md, / turned to -", () => {
    expect(pageName("TEMPLATE.md")).toBe("TEMPLATE");
    expect(pageName("architecture/ADAPTERS.md")).toBe("architecture-ADAPTERS");
    expect(pageName("a/b/C_D.md")).toBe("a-b-C_D");
  });

  test("two files that make one page are refused", () => {
    expect(() => wikiOf({ "a-b.md": "x", "a/b.md": "y" })).toThrow(/both be the wiki page a-b/);
  });
});

describe("link rewrites", () => {
  const docs = {
    "README.md": "# Home\n",
    "architecture/README.md": "# Architecture\n",
    "architecture/ENGINE.md": "# Engine\n\n## The loop\n",
    "flows/1_INSTALL.md": "# Install\n",
  };

  function rewrite(docsPath: string, markdown: string): string {
    return body(wikiOf({ ...docs, [docsPath]: markdown }).get(pageName(docsPath)));
  }

  test("a link to another docs page becomes its page name, keeping the anchor", () => {
    expect(rewrite("flows/1_INSTALL.md", "See [the engine](../architecture/ENGINE.md#the-loop).")).toBe(
      "See [the engine](architecture-ENGINE#the-loop).",
    );
    expect(rewrite("architecture/ENGINE.md", "[i](../flows/1_INSTALL.md) and [h](../README.md)")).toBe("[i](flows-1_INSTALL) and [h](Home)");
  });

  test("a link to a folder README, or to the folder, becomes the folder's page", () => {
    expect(rewrite("README.md", "[a](architecture/README.md) [b](architecture/) [c](./architecture)")).toBe(
      "[a](architecture) [b](architecture) [c](architecture)",
    );
  });

  test("a relative link that leaves docs/ becomes the file on GitHub, keeping the anchor", () => {
    expect(rewrite("architecture/ENGINE.md", "[t](../../tests/README.md#rules) [s](../../src/engine/index.ts)")).toBe(
      `[t](${SOURCE_URL}/tests/README.md#rules) [s](${SOURCE_URL}/src/engine/index.ts)`,
    );
  });

  test("a docs file that is no page, such as an image, becomes the file on GitHub", () => {
    expect(rewrite("README.md", "![hero](assets/tmb-hero.svg)")).toBe(`![hero](${SOURCE_URL}/docs/assets/tmb-hero.svg)`);
  });

  test("absolute, mailto and same-page links stay as they are", () => {
    const line = "[a](https://example.com/x.md) [b](http://example.com) [c](mailto:a@b.c) [d](#the-loop)";
    expect(rewrite("architecture/ENGINE.md", line)).toBe(line);
  });

  test("reference definitions, bracketed targets and titles are rewritten", () => {
    expect(rewrite("README.md", '[engine]: architecture/ENGINE.md#the-loop\n[x](<flows/1_INSTALL.md> "Install")')).toBe(
      '[engine]: architecture-ENGINE#the-loop\n[x](<flows-1_INSTALL> "Install")',
    );
  });

  test("links in fenced code and code spans are kept as written", () => {
    const fenced = "```md\n[e](architecture/ENGINE.md)\n```\n~~~\n[e](architecture/ENGINE.md)\n~~~";
    expect(rewrite("README.md", fenced)).toBe(fenced);
    expect(rewrite("README.md", "`[e](architecture/ENGINE.md)` and [`code` e](architecture/ENGINE.md)")).toBe(
      "`[e](architecture/ENGINE.md)` and [`code` e](architecture-ENGINE)",
    );
  });

  test("a link out of the repo is refused", () => {
    expect(() => rewrite("README.md", "[x](../../outside.md)")).toThrow(/leaves the repo/);
  });
});

describe("sidebar and generated line", () => {
  const wiki = wikiOf({
    "README.md": "# tmb\n",
    "TEMPLATE.md": "# Template\n",
    "flows/README.md": "# Flows\n",
    "flows/1_INSTALL.md": "# Install\n",
    "architecture/ENGINE.md": "# Engine\n",
    "architecture/README.md": "# Architecture\n",
  });

  test("the sidebar lists Home, top pages, then each folder with its README first", () => {
    expect(wiki.get(SIDEBAR)).toBe(
      [
        "**[Home](Home)**",
        "",
        "- [Template](TEMPLATE)",
        "",
        "**architecture**",
        "",
        "- [Architecture](architecture)",
        "- [Engine](architecture-ENGINE)",
        "",
        "**flows**",
        "",
        "- [Flows](flows)",
        "- [Install](flows-1_INSTALL)",
        "",
      ].join("\n"),
    );
  });

  test("each page opens with the generated line linking its source", () => {
    expect(wiki.get("architecture-ENGINE")).toBe(`${generatedLine("architecture/ENGINE.md")}\n\n# Engine\n`);
    expect(generatedLine("architecture/ENGINE.md")).toContain(`(${SOURCE_URL}/docs/architecture/ENGINE.md)`);
    expect(generatedLine("architecture/ENGINE.md")).toMatch(/^> Generated from \[docs\/architecture\/ENGINE\.md\]/);
  });

  test("front matter stays first, the generated line after it", () => {
    const page = wikiOf({ "A.md": "---\nname: a\n---\n\n# A\n" }).get("A");
    expect(page).toBe(`---\nname: a\n---\n${generatedLine("A.md")}\n\n\n# A\n`);
  });
});

describe("over the real docs/ folder", () => {
  const docs = readDocs(path.join(REPO, "docs"));
  const wiki = buildWiki(docs);
  const pageSources = new Map([...docs].map(([docsPath, markdown]) => [pageName(docsPath), markdown]));

  test("one page per docs file, plus the sidebar", () => {
    expect(wiki.size).toBe(docs.size + 1);
    expect(wiki.has("Home")).toBe(true);
    expect(wiki.has("contributing")).toBe(true);
  });

  test("every link the script writes points to a page it writes or to an absolute URL", () => {
    const broken: string[] = [];
    for (const [page, markdown] of wiki) {
      for (const { text } of proseLines(markdown)) {
        const withoutCode = text.replace(/`+[^`]*`+/g, "");
        const targets = [...withoutCode.matchAll(INLINE_LINK)].map((match) => match[1] ?? "");
        const reference = REFERENCE_DEFINITION.exec(withoutCode)?.[1];
        if (reference !== undefined) targets.push(reference);
        for (const raw of targets) {
          const target = raw.replace(/^<|>$/g, "");
          if (/^(?:https?:|mailto:)/i.test(target)) continue;
          const [name = "", anchor] = target.split("#");
          const linked = name === "" ? page : name;
          if (!wiki.has(linked)) broken.push(`${page}: ${target} (no such page)`);
          else if (anchor && linked !== SIDEBAR && !anchorsOf(pageSources.get(linked) ?? "").has(anchor.toLowerCase())) {
            broken.push(`${page}: ${target} (no heading for #${anchor})`);
          }
        }
      }
    }
    expect(broken).toEqual([]);
  });

  test("the script writes the pages into the given folder", () => {
    const out = mkdtempSync(path.join(tmpdir(), "tmb-wiki-"));
    try {
      const result = spawnSync("bun", [path.join(REPO, "scripts", "wiki.ts"), out], { encoding: "utf8", timeout: 30_000 });
      expect(result.status).toBe(0);
      expect(readdirSync(out).sort()).toEqual([...wiki.keys()].map((page) => `${page}.md`).sort());
      expect(readFileSync(path.join(out, "Home.md"), "utf8")).toBe(wiki.get("Home")!);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("the script with no folder exits with its usage", () => {
    const result = spawnSync("bun", [path.join(REPO, "scripts", "wiki.ts")], { encoding: "utf8", timeout: 30_000 });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage: bun scripts/wiki.ts <out-dir>");
  });
});
