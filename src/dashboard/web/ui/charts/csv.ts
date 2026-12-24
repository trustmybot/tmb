// A chart's rows as a table: the same rows the table view shows and the CSV download holds.

export type Cell = string | number;

export interface ChartTable {
  columns: readonly string[];
  /** The colour of what each column's header names, such as a period, shown as a mark before it on the page. */
  columnColours?: readonly (string | undefined)[];
  rows: readonly (readonly Cell[])[];
}

const NEEDS_QUOTES = /[",\r\n]/;

export const csvCell = (cell: Cell) => {
  const text = String(cell);
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** RFC 4180 CSV: a header row, then one line per row, a cell with a comma, a quote or a line break quoted. */
export const toCsv = (table: ChartTable) => [table.columns, ...table.rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';

/** A file name from a chart's title: lower case words joined by hyphens. */
export const csvFileName = (title: string) => `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chart'}.csv`;

export function downloadCsv(table: ChartTable, fileName: string) {
  const url = URL.createObjectURL(new Blob([toCsv(table)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
