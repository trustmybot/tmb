// Mirrors docs/ to the GitHub wiki as a read-only view (trustmybot/tmb#304).
//   bun scripts/wiki.ts <out-dir>   writes one wiki page per docs/**/*.md, and _Sidebar.md, into out-dir
// A page is named by its path under docs/ without .md, "/" turned to "-": docs/README.md is Home, and
// a folder's README.md takes the folder's name. Relative links between docs pages point to the pages;
// any other relative link points to the file on GitHub. docs/ stays the only place to edit.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { INLINE_LINK, REFERENCE_DEFINITION, SKIPPED_SCHEME, proseLines } from "../tests/lint/links.ts";

export const SOURCE_URL = "https://github.com/trustmybot/tmb/blob/dev";
export const SIDEBAR = "_Sidebar";

const INLINE_LINK_WITH_INDICES = new RegExp(INLINE_LINK.source, "gd");
const CODE_SPAN = /`+[^`]*`+/g;
const FRONT_MATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n/;
const TITLE = /^\s{0,3}#\s+(.*?)\s*#*\s*$/;

/** The wiki page name of a markdown file, given by its path under docs/ with "/" separators. */
export function pageName(docsPath: string): string {
  const withoutExtension = docsPath.replace(/\.md$/i, "");
  if (withoutExtension === "README") return "Home";
  const folderReadme = /^(.*)\/README$/.exec(withoutExtension);
  return (folderReadme ? folderReadme[1]! : withoutExtension).replace(/\//g, "-");
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Where a link written in the docs file at docsPath points on the wiki. pages maps each docs path to
 * its page name. Absolute and same-page links are kept; a link to another docs page becomes its page
 * name; any other relative link becomes the file's URL on GitHub.
 */
export function rewriteTarget(target: string, docsPath: string, pages: ReadonlyMap<string, string>): string {
  if (target === "" || target.startsWith("#") || SKIPPED_SCHEME.test(target)) return target;
  const hashAt = target.indexOf("#");
  const pathPart = (hashAt === -1 ? target : target.slice(0, hashAt)).split("?")[0]!;
  const anchor = hashAt === -1 ? "" : target.slice(hashAt);
  const repoPath = path.posix.normalize(path.posix.join("docs", path.posix.dirname(docsPath), safeDecode(pathPart)));
  const underDocs = repoPath.startsWith("docs/") ? repoPath.slice("docs/".length).replace(/\/$/, "") : null;
  if (underDocs !== null) {
    const page = pages.get(underDocs) ?? pages.get(`${underDocs}/README.md`);
    if (page !== undefined) return `${page}${anchor}`;
  }
  if (repoPath.startsWith("../")) throw new Error(`${docsPath}: the link ${target} leaves the repo`);
  return `${SOURCE_URL}/${encodeURI(repoPath)}${anchor}`;
}

/** Replaces each piece of text at [start, end) in line, the pieces given in order and apart. */
function splice(line: string, pieces: { start: number; end: number; text: string }[]): string {
  let result = "";
  let at = 0;
  for (const piece of pieces) {
    result += line.slice(at, piece.start) + piece.text;
    at = piece.end;
  }
  return result + line.slice(at);
}

/** One line of prose with its link targets rewritten; links inside code spans are left alone. */
function rewriteLine(line: string, rewrite: (target: string) => string): string {
  // Code spans become same-length filler, so the link patterns match at the same offsets as on the line.
  const masked = line.replace(CODE_SPAN, (span) => "x".repeat(span.length));
  const pieces: { start: number; end: number; text: string }[] = [];
  const replaceAt = (start: number, end: number) => {
    const raw = line.slice(start, end);
    const bracketed = raw.startsWith("<") && raw.endsWith(">");
    const target = bracketed ? raw.slice(1, -1) : raw;
    const rewritten = rewrite(target);
    if (rewritten !== target) pieces.push({ start, end, text: bracketed ? `<${rewritten}>` : rewritten });
  };
  for (const match of masked.matchAll(INLINE_LINK_WITH_INDICES)) {
    const span = match.indices?.[1];
    if (span) replaceAt(span[0], span[1]);
  }
  const reference = REFERENCE_DEFINITION.exec(masked);
  if (reference?.[1] !== undefined) {
    const end = reference.index + reference[0].length;
    replaceAt(end - reference[1].length, end);
  }
  return splice(line, pieces);
}

/** A docs page's markdown with its links rewritten for the wiki; fenced code is kept as is. */
export function rewriteLinks(markdown: string, docsPath: string, pages: ReadonlyMap<string, string>): string {
  const lines = markdown.split(/\r?\n/);
  for (const { text, line } of proseLines(markdown)) {
    lines[line - 1] = rewriteLine(text, (target) => rewriteTarget(target, docsPath, pages));
  }
  return lines.join("\n");
}

/** The line each page opens with: it is generated, and where its source is. */
export function generatedLine(docsPath: string): string {
  const source = `docs/${docsPath}`;
  return `> Generated from [${source}](${SOURCE_URL}/${encodeURI(source)}). Edit it there: a change made on the wiki is overwritten.`;
}

function withGeneratedLine(markdown: string, docsPath: string): string {
  const frontMatter = FRONT_MATTER.exec(markdown)?.[0] ?? "";
  return `${frontMatter}${generatedLine(docsPath)}\n\n${markdown.slice(frontMatter.length)}`;
}

function titleOf(markdown: string, fallback: string): string {
  for (const { text } of proseLines(markdown)) {
    const title = TITLE.exec(text)?.[1];
    if (title) return title.replace(/[[\]]/g, "");
  }
  return fallback;
}

/** The sidebar: Home first, then each folder's pages under the folder's name, folders and pages sorted. */
export function sidebar(docs: ReadonlyMap<string, string>, pages: ReadonlyMap<string, string>): string {
  const groups = new Map<string, string[]>();
  for (const docsPath of [...docs.keys()].sort()) {
    const page = pages.get(docsPath)!;
    if (page === "Home") continue;
    const folder = path.posix.dirname(docsPath);
    const isFolderReadme = path.posix.basename(docsPath).toLowerCase() === "readme.md";
    const entry = `- [${titleOf(docs.get(docsPath)!, page)}](${page})`;
    const list = groups.get(folder) ?? [];
    if (isFolderReadme) list.unshift(entry);
    else list.push(entry);
    groups.set(folder, list);
  }
  const sections = ["**[Home](Home)**"];
  const top = groups.get(".");
  if (top) sections.push(top.join("\n"));
  for (const folder of [...groups.keys()].filter((name) => name !== ".").sort()) {
    sections.push(`**${folder}**\n\n${groups.get(folder)!.join("\n")}`);
  }
  return `${sections.join("\n\n")}\n`;
}

/**
 * The wiki's pages for the given docs files (path under docs/ to markdown), as page name to markdown,
 * the sidebar included. Throws when two files would make the same page.
 */
export function buildWiki(docs: ReadonlyMap<string, string>): Map<string, string> {
  const pages = new Map<string, string>();
  const owners = new Map<string, string>();
  for (const docsPath of docs.keys()) {
    const page = pageName(docsPath);
    const owner = owners.get(page.toLowerCase());
    if (owner !== undefined) throw new Error(`docs/${owner} and docs/${docsPath} would both be the wiki page ${page}; rename one`);
    owners.set(page.toLowerCase(), docsPath);
    pages.set(docsPath, page);
  }
  const wiki = new Map<string, string>();
  for (const [docsPath, markdown] of docs) {
    wiki.set(pages.get(docsPath)!, withGeneratedLine(rewriteLinks(markdown, docsPath, pages), docsPath));
  }
  wiki.set(SIDEBAR, sidebar(docs, pages));
  return wiki;
}

/** Every markdown file under docsDir, as its path under docsDir ("/" separators) to its text. */
export function readDocs(docsDir: string): Map<string, string> {
  const docs = new Map<string, string>();
  const files = readdirSync(docsDir, { recursive: true, encoding: "utf8" })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => file.toLowerCase().endsWith(".md"))
    .sort();
  for (const file of files) docs.set(file, readFileSync(path.join(docsDir, file), "utf8"));
  return docs;
}

if (import.meta.main) {
  const outDir = process.argv[2];
  if (!outDir) {
    console.error("usage: bun scripts/wiki.ts <out-dir>");
    process.exit(2);
  }
  const wiki = buildWiki(readDocs(path.join(import.meta.dir, "..", "docs")));
  mkdirSync(outDir, { recursive: true });
  for (const [page, markdown] of wiki) writeFileSync(path.join(outDir, `${page}.md`), markdown);
  console.log(`wiki: ${wiki.size} pages written to ${outDir}`);
}
