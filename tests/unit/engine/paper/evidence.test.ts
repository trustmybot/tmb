// Evidence as a query over the paper's CSV data: each aggregate's value, and an unresolved entry with
// its reason for a missing file, a missing column, a cell that is not a number or a bad query.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readCsv, resolveEvidence } from "../../../../src/engine/paper/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const RATES = ["model,effort,rate,note", "opus,low,0.5,plain", "opus,high,0.25,plain", 'haiku,high,0.75,"a, ""quoted"" note"', "sonnet,high,n/a,", ""].join("\r\n");
const DATA = new Map([["data/rates.csv", RATES]]);

const query = (fields: Record<string, unknown>) => ({ file: "data/rates.csv", where: { effort: "high" }, column: "rate", aggregate: "value", ...fields });
const resolve = (id: string, fields: Record<string, unknown>, data: ReadonlyMap<string, string> = DATA) => resolveEvidence([{ id, query: query(fields) }], data)[0];

describe("readCsv", () => {
  test("reads RFC 4180 quoting: commas, doubled quotes and line breaks inside a quoted field, CRLF or LF records", () => {
    const read = readCsv('a,b\r\n"x, y","say ""hi"""\n"two\nlines",\r\n');
    expect(read).toEqual({ ok: true, table: { header: ["a", "b"], rows: [["x, y", 'say "hi"'], ["two\nlines", ""]] } });
  });

  test("refuses an unclosed quote, a stray quote and a record with another field count than the header", () => {
    expect(readCsv('a,b\n"open,1\n')).toEqual({ ok: false, reason: "the quoted field opened at line 2 is never closed" });
    expect(readCsv('a,b\nx"y,1\n')).toMatchObject({ ok: false, reason: expect.stringContaining("quote inside an unquoted field") });
    expect(readCsv("a,b\n1,2,3\n")).toEqual({ ok: false, reason: "record 2 has 3 fields, the header has 2" });
    expect(readCsv("")).toMatchObject({ ok: false, reason: expect.stringContaining("empty") });
  });
});

describe("resolveEvidence", () => {
  test("gives the one matching row's cell for value, and fails unless exactly one row matches", () => {
    expect(resolve("e", { where: { model: "opus", effort: "high" } })).toEqual({ id: "e", resolved: true, value: 0.25, rows: 1 });
    expect(resolve("e", { where: { model: "haiku" } })).toEqual({ id: "e", resolved: true, value: 0.75, rows: 1 });
    expect(resolve("e", { where: { model: "opus" } })).toEqual({ id: "e", resolved: false, reason: 'the value aggregate needs exactly one row of data/rates.csv where model = "opus", but 2 match' });
    expect(resolve("e", { where: { model: "gpt" } })).toMatchObject({ resolved: false, reason: expect.stringContaining("0 match") });
  });

  test("takes the minimum and maximum over a million matching rows", () => {
    const rates = ["model,rate", ...Array.from({ length: 1_000_000 }, (_, row) => `opus,${(row * 7919) % 1_000_003}`), ""].join("\n");
    const data = new Map([["data/big.csv", rates]]);
    const big = (aggregate: string) => resolveEvidence([{ id: "e", query: { file: "data/big.csv", where: { model: "opus" }, column: "rate", aggregate } }], data)[0];
    expect(big("min")).toEqual({ id: "e", resolved: true, value: 0, rows: 1_000_000 });
    expect(big("max")).toEqual({ id: "e", resolved: true, value: 1_000_002, rows: 1_000_000 });
  });

  test("counts, sums, averages and takes the minimum and maximum of the matching rows", () => {
    const opus = { where: { model: "opus" } };
    expect(resolve("e", { ...opus, aggregate: "count", column: undefined })).toEqual({ id: "e", resolved: true, value: 2, rows: 2 });
    expect(resolve("e", { where: {}, aggregate: "count", column: undefined })).toMatchObject({ value: 4 });
    expect(resolve("e", { ...opus, aggregate: "sum" })).toMatchObject({ value: 0.75 });
    expect(resolve("e", { ...opus, aggregate: "mean" })).toMatchObject({ value: 0.375 });
    expect(resolve("e", { ...opus, aggregate: "min" })).toMatchObject({ value: 0.25 });
    expect(resolve("e", { ...opus, aggregate: "max" })).toMatchObject({ value: 0.5 });
    expect(resolve("e", { where: { model: "gpt" }, aggregate: "count", column: undefined })).toMatchObject({ resolved: true, value: 0 });
    expect(resolve("e", { where: { model: "gpt" }, aggregate: "mean" })).toMatchObject({ resolved: false, reason: expect.stringContaining("no row of data/rates.csv matches") });
  });

  test("matches a where value written as a number or boolean against the cell's text", () => {
    const data = new Map([["data/rates.csv", "run,kept,cost\n1,true,2.5\n2,false,4\n"]]);
    expect(resolve("e", { where: { run: 2 }, column: "cost" }, data)).toMatchObject({ value: 4 });
    expect(resolve("e", { where: { kept: true }, column: "cost" }, data)).toMatchObject({ value: 2.5 });
  });

  test("leaves the evidence unresolved, with the reason, for a missing file, a missing column or a cell that is not a number", () => {
    expect(resolve("e", { file: "data/gone.csv" })).toEqual({ id: "e", resolved: false, reason: "the data file data/gone.csv is missing" });
    expect(resolve("e", { column: "recall" })).toEqual({ id: "e", resolved: false, reason: 'data/rates.csv has no column "recall"; its columns are model, effort, rate, note' });
    expect(resolve("e", { where: { size: "big" } })).toMatchObject({ resolved: false, reason: expect.stringContaining('no column "size"') });
    expect(resolve("e", { where: { model: "sonnet" } })).toEqual({ id: "e", resolved: false, reason: 'the cell "n/a" in column rate of data/rates.csv is not a number or an ISO date' });
    expect(resolve("e", { where: { model: "haiku" }, column: "note" })).toMatchObject({ resolved: false, reason: expect.stringContaining("is not a number") });
    expect(resolve("e", {}, new Map([["data/rates.csv", 'a\n"open\n']]))).toMatchObject({ resolved: false, reason: expect.stringContaining("is not valid CSV") });
  });

  test("leaves an entry with no query or a malformed one unresolved", () => {
    expect(resolveEvidence([{ id: "e" }], DATA)).toEqual([{ id: "e", resolved: false, reason: "it has no query" }]);
    expect(resolve("e", { aggregate: "median" })).toMatchObject({ resolved: false, reason: expect.stringContaining("aggregate must be one of value, count, sum, mean, min, max") });
    expect(resolve("e", { column: undefined })).toMatchObject({ resolved: false, reason: "its query's aggregate value needs a column" });
    expect(resolveEvidence([{ id: "e", query: "SELECT rate" }], DATA)[0]).toMatchObject({ resolved: false, reason: expect.stringContaining("must be an object") });
  });
});

describe("evidence from a JSON file by a dotted path", () => {
  const RESULTS = JSON.stringify({ runs: [{ recall: 0.82 }, { recall: 0.79 }], totals: { cost: 12.5, label: "pilot", frozen: "2026-03-14", flags: { kept: true }, none: null } });
  const JSON_DATA = new Map([["out/results.json", RESULTS]]);
  const at = (path: unknown, data: ReadonlyMap<string, string> = JSON_DATA) => resolveEvidence([{ id: "e", query: { file: "out/results.json", path } }], data)[0];

  test("reads the number or the ISO date at a path of keys and list positions", () => {
    expect(at("totals.cost")).toEqual({ id: "e", resolved: true, value: 12.5, rows: 1 });
    expect(at("runs.1.recall")).toEqual({ id: "e", resolved: true, value: 0.79, rows: 1 });
    expect(at("totals.frozen")).toEqual({ id: "e", resolved: true, value: "2026-03-14", rows: 1 });
  });

  test("a path that resolves to nothing or to no single value leaves the evidence unresolved, naming the path", () => {
    expect(at("totals.price")).toEqual({ id: "e", resolved: false, reason: 'the path totals.price in out/results.json resolves to nothing: totals has no key "price"' });
    expect(at("runs.5.recall")).toMatchObject({ resolved: false, reason: 'the path runs.5.recall in out/results.json resolves to nothing: runs has no item "5"' });
    expect(at("summary")).toMatchObject({ resolved: false, reason: expect.stringContaining('the path summary in out/results.json resolves to nothing: the top level has no key "summary"') });
    expect(at("totals.none")).toMatchObject({ resolved: false, reason: expect.stringContaining("the path totals.none in out/results.json resolves to nothing") });
    expect(at("totals.flags")).toMatchObject({ resolved: false, reason: "the path totals.flags in out/results.json resolves to an object, not to one number or ISO date" });
    expect(at("runs")).toMatchObject({ resolved: false, reason: expect.stringContaining("the path runs in out/results.json resolves to a list") });
    expect(at("totals.label")).toMatchObject({ resolved: false, reason: expect.stringContaining('the path totals.label in out/results.json resolves to "pilot"') });
    expect(at("totals.flags.kept")).toMatchObject({ resolved: false, reason: expect.stringContaining("totals.flags.kept") });
  });

  test("a missing or invalid JSON file, a bad path and CSV fields beside a path are unresolved with the reason", () => {
    expect(at("totals.cost", new Map())).toMatchObject({ resolved: false, reason: "the data file out/results.json is missing" });
    expect(at("totals.cost", new Map([["out/results.json", "{ not json"]]))).toMatchObject({ resolved: false, reason: expect.stringContaining("the data file out/results.json is not valid JSON") });
    expect(at("totals..cost")).toMatchObject({ resolved: false, reason: expect.stringContaining("its query's path must be dotted keys") });
    expect(resolveEvidence([{ id: "e", query: { file: "out/results.json", path: "totals.cost", aggregate: "value" } }], JSON_DATA)[0]).toMatchObject({ resolved: false, reason: "its query reads out/results.json by path, which takes no aggregate" });
    expect(resolveEvidence([{ id: "e", query: { file: "out/results.json", where: {}, column: "cost", aggregate: "value" } }], JSON_DATA)[0]).toMatchObject({ resolved: false, reason: expect.stringContaining("read by a path to one value") });
  });
});

describe("derived evidence", () => {
  const COUNTS = ["arm,n", "a,30", "b,10", "c,0"].join("\n");
  const DERIVE_DATA = new Map([["data/counts.csv", COUNTS], ["out/dates.json", JSON.stringify({ start: "2026-01-02" })]]);
  const count = (id: string, arm: string) => ({ id, query: { file: "data/counts.csv", where: { arm }, column: "n", aggregate: "value" } });
  const PARTS = [count("a", "a"), count("b", "b"), count("zero", "c"), { id: "start", query: { file: "out/dates.json", path: "start" } }];
  const derive = (op: string, of: string[]) => resolveEvidence([...PARTS, { id: "d", derive: { op, of } }], DERIVE_DATA).find((value) => value.id === "d");

  test("computes a ratio, a difference, a share and a sum from its parts, in the order of", () => {
    expect(derive("ratio", ["b", "a"])).toEqual({ id: "d", resolved: true, value: 0.333333333333, rows: 2 });
    expect(derive("difference", ["b", "a"])).toEqual({ id: "d", resolved: true, value: -20, rows: 2 });
    expect(derive("share", ["a", "b", "zero"])).toEqual({ id: "d", resolved: true, value: 0.75, rows: 3 });
    expect(derive("sum", ["a", "b", "zero"])).toEqual({ id: "d", resolved: true, value: 40, rows: 3 });
  });

  test("a derived entry may rest on another, listed before or after it", () => {
    const values = resolveEvidence([{ id: "total", derive: { op: "sum", of: ["a", "b"] } }, { id: "half", derive: { op: "ratio", of: ["total", "total2"] } }, { id: "total2", derive: { op: "sum", of: ["b", "b"] } }, ...PARTS], DERIVE_DATA);
    expect(values.slice(0, 3)).toEqual([
      { id: "total", resolved: true, value: 40, rows: 2 },
      { id: "half", resolved: true, value: 2, rows: 4 },
      { id: "total2", resolved: true, value: 20, rows: 2 },
    ]);
  });

  test("a zero divisor, an unresolved or a non-numeric part and a cycle are unresolved with the reason", () => {
    expect(derive("ratio", ["a", "zero"])).toEqual({ id: "d", resolved: false, reason: "its divisor zero is 0, so its ratio is undefined" });
    expect(derive("share", ["zero", "zero"])).toMatchObject({ resolved: false, reason: "the sum of zero, zero is 0, so its share is undefined" });
    expect(derive("sum", ["a", "start"])).toMatchObject({ resolved: false, reason: 'its part start is "2026-01-02", not a number, and sum takes numbers' });
    const unresolvedPart = resolveEvidence([...PARTS, { id: "gone", query: { file: "data/gone.csv", aggregate: "count" } }, { id: "d", derive: { op: "sum", of: ["a", "gone"] } }], DERIVE_DATA).at(-1);
    expect(unresolvedPart).toMatchObject({ resolved: false, reason: "its part gone is unresolved" });
    const cycle = resolveEvidence([{ id: "x", derive: { op: "sum", of: ["a", "y"] } }, { id: "y", derive: { op: "ratio", of: ["x", "b"] } }, { id: "z", derive: { op: "difference", of: ["y", "a"] } }, { id: "self", derive: { op: "sum", of: ["self", "a"] } }, ...PARTS], DERIVE_DATA);
    expect(cycle.slice(0, 4)).toEqual([
      { id: "x", resolved: false, reason: "its derivation is on a cycle through x, y" },
      { id: "y", resolved: false, reason: "its derivation is on a cycle through x, y" },
      { id: "z", resolved: false, reason: "its part y is unresolved" },
      { id: "self", resolved: false, reason: "its derivation is on a cycle through self" },
    ]);
  });

  test("a malformed derive, or one with a query beside it, is unresolved with the reason", () => {
    expect(derive("product", ["a", "b"])).toMatchObject({ resolved: false, reason: expect.stringContaining("op must be one of ratio, difference, share, sum") });
    expect(derive("ratio", ["a", "b", "zero"])).toMatchObject({ resolved: false, reason: "ratio takes exactly 2 evidence ids, got 3" });
    expect(derive("sum", ["a", "nowhere"])).toMatchObject({ resolved: false, reason: "its derive names nowhere, which is no evidence entry of the registry" });
    expect(resolveEvidence([...PARTS, { ...count("d", "a"), derive: { op: "sum", of: ["a", "b"] } }], DERIVE_DATA).at(-1)).toMatchObject({ resolved: false, reason: "it has both a query and a derive; give one" });
  });
});

describe("dates and count_distinct", () => {
  const LOG = ["event,on,model", "rule,2026-03-01,opus", "rule,2026-03-04T10:00:00Z,opus", "score,2026-03-04T09:00:00+00:00,haiku", "score,2026-03-09,opus", "score,,haiku", "note,soon,opus"].join("\n");
  const LOG_DATA = new Map([["data/log.csv", LOG]]);
  const on = (where: Record<string, string>, aggregate: string, column = "on") => resolveEvidence([{ id: "e", query: { file: "data/log.csv", where, column, aggregate } }], LOG_DATA)[0];

  test("min and max take the earliest and latest date by instant, kept as the data writes it, and value reads one date", () => {
    expect(on({ event: "rule" }, "max")).toEqual({ id: "e", resolved: true, value: "2026-03-04T10:00:00Z", rows: 2 });
    expect(on({ event: "rule" }, "min")).toMatchObject({ value: "2026-03-01" });
    expect(on({ event: "score", model: "opus" }, "value")).toMatchObject({ value: "2026-03-09" });
  });

  test("count_distinct counts the distinct non-blank values of the column among the matching rows", () => {
    expect(on({}, "count_distinct", "model")).toEqual({ id: "e", resolved: true, value: 2, rows: 6 });
    expect(on({ event: "score" }, "count_distinct")).toMatchObject({ value: 2 });
    expect(on({ event: "nothing" }, "count_distinct")).toMatchObject({ resolved: true, value: 0 });
    expect(on({}, "count_distinct")).toMatchObject({ value: 5 });
    expect(resolveEvidence([{ id: "e", query: { file: "data/log.csv", where: {}, aggregate: "count_distinct" } }], LOG_DATA)[0]).toMatchObject({ resolved: false, reason: "its query's aggregate count_distinct needs a column" });
  });

  test("a sum over dates, a date mixed with numbers and a date that is no real day are unresolved with the reason", () => {
    expect(on({ event: "rule" }, "sum")).toMatchObject({ resolved: false, reason: 'the cell "2026-03-01" in column on of data/log.csv is a date, and sum takes numbers' });
    const mixed = new Map([["data/log.csv", "id,on\n1,2026-03-01\n2,5\n"]]);
    expect(resolveEvidence([{ id: "e", query: { file: "data/log.csv", where: {}, column: "on", aggregate: "max" } }], mixed)[0]).toMatchObject({ resolved: false, reason: "column on of data/log.csv mixes the date 2026-03-01 with the number 5, so its max is undefined" });
    const notADay = new Map([["data/log.csv", "id,on\n1,2026-02-30\n"]]);
    expect(resolveEvidence([{ id: "e", query: { file: "data/log.csv", where: {}, column: "on", aggregate: "value" } }], notADay)[0]).toMatchObject({ resolved: false, reason: expect.stringContaining("is not a number or an ISO date") });
  });
});

test("a byte order mark at the start of a CSV file is not part of its first column's name", () => {
  expect(readCsv("\uFEFFmodel,rate\nopus,0.5\n")).toEqual({ ok: true, table: { header: ["model", "rate"], rows: [["opus", "0.5"]] } });
});
