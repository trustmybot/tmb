// The Files tab's search, run as `tmb dashboard` over a repo: it finds a directory or a file by parts of its
// path, opens it with a press or with Enter, and reads the paths once it is opened.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { upsertArea } from "../../../src/engine/graph/index.ts";
import { openGraphDb, openProjectStore } from "../../../src/engine/index.ts";
import { gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { renderSteps } from "./api-fixtures.ts";
import { onceBuilt, spawnDashboard } from "./server.ts";

setDefaultTimeout(30_000);

let scratch: string;
let server: ChildProcess;
let base: string;

beforeAll(async () => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-file-search-")));
  const notes = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`notes/n${i + 10}.md`, "# Note\n"]));
  const commit = gitRepo(scratch, { ".gitignore": RECORD_IGNORE, "src/pay/card.ts": "export function charge(): number {\n  return 1;\n}\n", "src/cart.ts": "export const cart = 1;\n", ...notes });
  const opened = openProjectStore(scratch, { create: true });
  if (!opened.ok) throw opened.error;
  opened.store.close();
  ({ url: base, process: server } = await spawnDashboard(scratch));
  await onceBuilt(() => fetch(new URL("api/graph/tree?path=.", base)));
  const db = openGraphDb(scratch);
  try {
    upsertArea(db, { kind: "agent", role: "planner", host: "claude-code" } as never, { name: "pay area", purpose: "Takes the money.", include: ["src/pay"], exclude: [] }, commit);
  } finally {
    db.close();
  }
}, 60_000);

afterAll(() => {
  server?.kill("SIGTERM");
  rmSync(scratch, { recursive: true, force: true });
});

const FILES = "#/code/files";
const SEARCH = 'input[aria-label="Search for a directory or file"]';
const OPEN_SEARCH = 'button[aria-label="Search for a directory or file"]';
const GROUPS = "[data-search-group]";
const OPTIONS = '[role="listbox"] [role="option"]';
const CHOSEN = '[role="option"][aria-selected="true"]';
const isPathsRead = (read: string) => read.includes("graph/files");

test("the Files tab searches directories and files only, and reads their paths once the search opens", () => {
  const [closed, found, inPath, many, none] = renderSteps(base, [
    { hash: FILES, texts: ["notes"], selectors: [OPEN_SEARCH, 'button[aria-label*="area or function"]'] },
    { hash: FILES, texts: ["src/pay/card.ts"], press: [OPEN_SEARCH], fill: [{ selector: SEARCH, value: "PAY" }], selectors: [GROUPS, OPTIONS, CHOSEN] },
    { hash: FILES, texts: ["src/pay/card.ts"], fill: [{ selector: SEARCH, value: "card src" }], selectors: [OPTIONS] },
    { hash: FILES, texts: ["2 more files match. Add a word to narrow the search."], fill: [{ selector: SEARCH, value: "notes" }], selectors: [OPTIONS] },
    { hash: FILES, texts: ["No directory or file matches “charge”."], fill: [{ selector: SEARCH, value: "charge" }], selectors: [OPTIONS] },
  ]);
  expect(closed!.found[OPEN_SEARCH]).toHaveLength(1);
  expect(closed!.found['button[aria-label*="area or function"]']).toEqual([]);
  expect(closed!.reads.filter(isPathsRead)).toEqual([]);
  expect(found!.found[GROUPS]!.map((group) => group.match(/^(Directories|Files)/)?.[0])).toEqual(["Directories", "Files"]);
  expect(found!.found[OPTIONS]).toEqual(["paysrc/pay", "card.tssrc/pay/card.ts"]);
  expect(found!.found[CHOSEN]).toEqual([]);
  expect(inPath!.found[OPTIONS]).toEqual(["card.tssrc/pay/card.ts"]);
  expect(many!.found[OPTIONS]).toHaveLength(11);
  expect(none!.found[OPTIONS]).toEqual([]);
  expect(none!.reads.filter(isPathsRead)).toHaveLength(1);
  expect(none!.reads.filter((read) => read.includes("graph/search"))).toEqual([]);
});

const PATH = 'nav[aria-label="Path"]';
const typed = (value: string, text: string) => ({ hash: FILES, texts: [text], fill: [{ selector: SEARCH, value }], selectors: [CHOSEN] });

test("a directory opens in the Files tab and a file where the tab's list leads, by a press and by the keys", () => {
  const listed = 'tr[data-path="src/cart.ts"] a';
  const [, , pressedDir, , , keyedDir, , pressedFile, , keyedFile, , fromList] = renderSteps(base, [
    { hash: FILES, texts: ["src"], press: [OPEN_SEARCH] },
    typed("pay", "src/pay/card.ts"),
    { hash: FILES, texts: ["card.ts"], press: [`${GROUPS}[data-search-group="Directories"] a`], selectors: [PATH, OPTIONS] },
    typed("pay", "src/pay/card.ts"),
    { hash: FILES, texts: ["src/pay/card.ts"], keys: { selector: SEARCH, pressed: ["ArrowUp", "ArrowUp"] }, selectors: [CHOSEN] },
    { hash: FILES, texts: ["card.ts"], keys: { selector: SEARCH, pressed: ["Enter"] }, selectors: [PATH] },
    typed("cart", "src/cart.ts"),
    { hash: FILES, texts: ["Code Graph"], press: [`${GROUPS}[data-search-group="Files"] a`] },
    { hash: FILES, texts: ["src"], press: [OPEN_SEARCH], fill: [{ selector: SEARCH, value: "cart" }] },
    { hash: FILES, texts: ["Code Graph"], keys: { selector: SEARCH, pressed: ["ArrowDown", "Enter"] } },
    { hash: `${FILES}?dir=src`, texts: ["cart.ts"] },
    { hash: `${FILES}?dir=src`, texts: ["Code Graph"], press: [listed] },
  ]);
  expect(pressedDir!.hash).toBe("#/code/files?dir=src%2Fpay");
  expect(pressedDir!.found[PATH]![0]).toContain("src/pay");
  expect(pressedDir!.found[OPTIONS]).toEqual([]);
  expect(keyedDir!.hash).toBe("#/code/files?dir=src%2Fpay");
  expect(fromList!.hash).toBe("#/code?file=src%2Fcart.ts");
  expect([pressedFile!.hash, keyedFile!.hash]).toEqual([fromList!.hash, fromList!.hash]);
});

test("Escape closes the search and the arrow keys wrap around its results", () => {
  const [, down, up, escaped] = renderSteps(base, [
    { hash: FILES, texts: ["src/pay/card.ts"], press: [OPEN_SEARCH], fill: [{ selector: SEARCH, value: "pay" }] },
    { hash: FILES, texts: ["src/pay/card.ts"], keys: { selector: SEARCH, pressed: ["ArrowDown"] }, selectors: [CHOSEN] },
    { hash: FILES, texts: ["src/pay/card.ts"], keys: { selector: SEARCH, pressed: ["ArrowUp"] }, selectors: [CHOSEN] },
    { hash: FILES, texts: [], keys: { selector: SEARCH, pressed: ["Escape"] }, selectors: [SEARCH, OPTIONS] },
  ]);
  expect(down!.found[CHOSEN]).toEqual(["paysrc/pay"]);
  expect(up!.found[CHOSEN]).toEqual(["card.tssrc/pay/card.ts"]);
  expect(escaped!.found[SEARCH]).toEqual([]);
  expect(escaped!.found[OPTIONS]).toEqual([]);
});
