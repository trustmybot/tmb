// A CSV reader for a paper's data files, to RFC 4180: fields split on commas, records on CRLF or LF,
// a quoted field may hold commas, line breaks and doubled quotes. The first record is the header.

export type CsvTable = { header: string[]; rows: string[][] };
export type CsvRead = { ok: true; table: CsvTable } | { ok: false; reason: string };

function records(text: string): { ok: true; records: string[][] } | { ok: false; reason: string } {
  const result: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let fieldStarted = false;
  let line = 1;
  let quoteLine = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quoted) {
      if (char === '"') {
        if (text[at + 1] === '"') {
          field += '"';
          at++;
        } else quoted = false;
      } else {
        if (char === "\n") line++;
        field += char;
      }
      continue;
    }
    if (char === '"') {
      if (fieldStarted) return { ok: false, reason: `line ${line} has a quote inside an unquoted field: quote the whole field and double the quote` };
      quoted = true;
      fieldStarted = true;
      quoteLine = line;
    } else if (char === ",") {
      record.push(field);
      field = "";
      fieldStarted = false;
    } else if (char === "\n" || (char === "\r" && text[at + 1] === "\n")) {
      if (char === "\r") at++;
      record.push(field);
      result.push(record);
      record = [];
      field = "";
      fieldStarted = false;
      line++;
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (quoted) return { ok: false, reason: `the quoted field opened at line ${quoteLine} is never closed` };
  if (fieldStarted || record.length > 0) {
    record.push(field);
    result.push(record);
  }
  return { ok: true, records: result };
}

/** Reads CSV text with a header record; a record with another field count than the header is an error. */
export function readCsv(text: string): CsvRead {
  // A byte order mark, as spreadsheet programs write, is not part of the first column's name.
  const read = records(text.replace(/^\uFEFF/, ""));
  if (!read.ok) return read;
  const [header, ...rows] = read.records;
  if (!header) return { ok: false, reason: "the file is empty: it needs a header record" };
  for (const [index, row] of rows.entries()) {
    if (row.length !== header.length) return { ok: false, reason: `record ${index + 2} has ${row.length} fields, the header has ${header.length}` };
  }
  return { ok: true, table: { header, rows } };
}
