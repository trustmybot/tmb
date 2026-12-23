// A listing of a host's folder that many lookups share while the record is read once.

/**
 * `list`, read once for all the lookups of one read of the record: a run list, tmb doctor and a session
 * start each judge their runs and sessions without a pause. The listing is dropped when that read ends,
 * so a tool server, which lives for hours, sees what the host has written since.
 */
export function oncePerRead<T>(list: (dir: string) => T): (dir: string) => T {
  let last: { dir: string; listing: T } | null = null;
  return (dir) => {
    if (last?.dir !== dir) {
      last = { dir, listing: list(dir) };
      queueMicrotask(() => {
        last = null;
      });
    }
    return last.listing;
  };
}
