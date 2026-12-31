// One issue type may stand in the record in two cases, as "Bug" and "bug" when a remote and tmb spell it
// differently. The reads that group or count by type take both as one; the record keeps each as it is.
import type { RecordReader } from "./record-reader.ts";

export const isSameType = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** How each type is spelled whatever its case: as most issues of the whole record spell it, and as the capitalised of a tie, which sorts first. */
export function typeSpelling(reader: RecordReader): (type: string) => string {
  const spelled = new Map<string, string>();
  for (const { type } of reader.all("SELECT i.type FROM issues i WHERE i.type <> '' GROUP BY i.type ORDER BY count(*) DESC, i.type")) {
    const key = String(type).toLowerCase();
    if (!spelled.has(key)) spelled.set(key, String(type));
  }
  return (type) => spelled.get(type.toLowerCase()) ?? type;
}
