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
    expect(resolve("e", { where: { model: "sonnet" } })).toEqual({ id: "e", resolved: false, reason: 'the cell "n/a" in column rate of data/rates.csv is not a number' });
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
