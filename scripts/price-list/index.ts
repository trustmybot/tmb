// Reads four vendors' token prices and the ECB's exchange rates into one JSON file, by adding rows only (trustmybot/tmb#840).
//   bun scripts/price-list/index.ts <file> [--accept <vendor|ecb>]...   update the file (a missing file starts empty)
//   bun scripts/price-list/index.ts --check <file>                      check that the file is whole and in the written form
// Each source is read on its own: one that cannot be read, or changes implausibly, changes nothing, prints
// "<source>: <reason>" on stderr and makes the exit code 1, while the others are still written. --accept lets a named
// source through the plausibility rules only. Nothing from a page is run or put in a command.
import { existsSync, readFileSync } from "node:fs";
import { dayOf } from "./ecb.ts";
import { emptyFile, parseFile, problems, readFile, serialize, writeAtomic } from "./file.ts";
import { rowsToAdd } from "./merge.ts";
import { ecbImplausible, vendorImplausible } from "./plausibility.ts";
import { SOURCE_NAMES, SOURCE_URL, fetchText, readEcb, readVendor, type Fetch, type SourceName } from "./sources.ts";
import type { PriceFile } from "./types.ts";

export type Io = { fetchText: Fetch; now: () => Date; out: (line: string) => void; err: (line: string) => void };
export const realIo: Io = { fetchText, now: () => new Date(), out: (l) => console.log(l), err: (l) => console.error(l) };

const USAGE = "usage: bun scripts/price-list/index.ts <file> [--accept <vendor|ecb>]...\n       bun scripts/price-list/index.ts --check <file>";

export type Args = { file: string; check: boolean; accept: Set<SourceName> };

export function parseArgs(argv: string[]): Args | string {
  let file: string | null = null;
  let check = false;
  const accept = new Set<SourceName>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--check") {
      check = true;
      const next = argv[++i];
      if (!next || next.startsWith("--") || file) return USAGE;
      file = next;
    } else if (arg === "--accept") {
      const name = argv[++i] as SourceName | undefined;
      if (!name || !SOURCE_NAMES.includes(name)) return `--accept takes one of ${SOURCE_NAMES.join(", ")}, got ${name ?? "nothing"}\n${USAGE}`;
      accept.add(name);
    } else if (arg.startsWith("--") || file) return USAGE;
    else file = arg;
  }
  if (!file || (check && accept.size > 0)) return USAGE;
  return { file, check, accept };
}

type Outcome = { name: SourceName; value: Awaited<ReturnType<typeof readVendor>> | Awaited<ReturnType<typeof readEcb>> } | { name: SourceName; error: string };

async function readAll(io: Io): Promise<Outcome[]> {
  return Promise.all(
    SOURCE_NAMES.map(async (name): Promise<Outcome> => {
      try {
        return { name, value: name === "ecb" ? await readEcb(io.fetchText) : await readVendor(name, io.fetchText) };
      } catch (e) {
        return { name, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
}

/** The file after one source's read, or the reason it changes nothing. */
function apply(file: PriceFile, outcome: Outcome, accepted: boolean, now: string, io: Io): PriceFile | string {
  if ("error" in outcome) return outcome.error;
  const { name, value } = outcome;
  let next: PriceFile;
  if (name === "ecb") {
    const feed = value as Awaited<ReturnType<typeof readEcb>>;
    const days = file.exchange_rates.days;
    const last = days.at(-1);
    if (last && feed.date < last.date) return `the feed's date ${feed.date} is older than the file's latest day ${last.date}`;
    const isNew = !last || feed.date > last.date;
    if (isNew && !accepted) {
      const why = ecbImplausible(last, feed);
      if (why) return `refused: ${why}; check the feed, then run with --accept ecb`;
    }
    next = { ...file, exchange_rates: { source: SOURCE_URL.ecb, checked_at: now, days: isNew ? [...days, dayOf(feed, now)] : days } };
    io.out(`ecb: ${isNew ? `day ${feed.date} added` : `day ${feed.date} already in the file`}`);
  } else {
    const parsed = value as Awaited<ReturnType<typeof readVendor>>;
    if (!accepted) {
      const why = vendorImplausible(file.prices, name, parsed, now);
      if (why) return `refused: ${why}; check the page, then run with --accept ${name}`;
    }
    const added = rowsToAdd(file.prices, parsed, { vendor: name, currency: "USD", source: SOURCE_URL[name], now });
    next = { ...file, vendors: { ...file.vendors, [name]: { source: SOURCE_URL[name], checked_at: now } }, prices: [...file.prices, ...added] };
    io.out(`${name}: ${added.length} rows added, ${parsed.listed.length} prices listed, ${parsed.skipped.length} models skipped`);
    for (const s of parsed.skipped) io.out(`${name}: skipped ${s.model}: ${s.reason}`);
  }
  const found = problems(next);
  return found.length > 0 ? `the result is not a whole price file, nothing written for it:\n${found.join("\n")}` : next;
}

export async function main(argv: string[], io: Io = realIo): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    io.err(args);
    return 2;
  }
  if (args.check) {
    try {
      const file = parseFile(readFileSync(args.file, "utf8"), args.file);
      io.out(`${args.file}: ${file.prices.length} price rows, ${file.exchange_rates.days.length} exchange rate days`);
      return 0;
    } catch (e) {
      io.err((e as Error).message);
      return 1;
    }
  }
  let before: string | null;
  let file: PriceFile;
  try {
    before = existsSync(args.file) ? readFileSync(args.file, "utf8") : null;
    file = before === null ? emptyFile() : readFile(args.file);
  } catch (e) {
    io.err((e as Error).message);
    return 1;
  }
  const now = io.now().toISOString();
  let failed = false;
  let anyRead = false;
  for (const outcome of await readAll(io)) {
    let result: PriceFile | string;
    try {
      result = apply(file, outcome, args.accept.has(outcome.name), now, io);
    } catch (e) {
      result = e instanceof Error ? e.message : String(e);
    }
    if (typeof result === "string") {
      io.err(`${outcome.name}: ${result}`);
      failed = true;
    } else {
      file = result;
      anyRead = true;
    }
  }
  const after = serialize(file);
  if (anyRead && after !== before) writeAtomic(args.file, after);
  return failed ? 1 : 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
