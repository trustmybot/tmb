// How a read shows what the syncer keeps of an item on the remote: a field the remote gave nothing for is left out.

/** The fields of T a read may leave out, never null. */
export type Given<T> = { [K in keyof T]?: NonNullable<T[K]> };

/** `fields` without those that say nothing: null, an empty list and an empty object. */
export function given<T extends Record<string, unknown>>(fields: T): Given<T> {
  const says = (value: unknown): boolean => value !== null && value !== undefined && (typeof value !== "object" || Object.keys(value).length > 0);
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => says(value))) as Given<T>;
}

/** A 0 or 1 column as a boolean; null when it holds neither. */
export const flagOf = (value: number | null): boolean | null => (value === null ? null : value === 1);

/** A JSON column's value; null when it holds none. */
export const jsonOf = <T>(value: string | null): T | null => (value === null ? null : (JSON.parse(value) as T));
