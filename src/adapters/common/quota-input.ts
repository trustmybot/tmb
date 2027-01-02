import path from "node:path";

export function programOnAbsolutePath(program: string, searchPath: string | undefined): string | null {
  // A role can start from a different worktree than the quota probe.
  const absolute = (searchPath ?? "").split(path.delimiter).filter(path.isAbsolute);
  return absolute.length ? Bun.which(program, { PATH: absolute.join(path.delimiter) }) : null;
}

const utcReset = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

export function parseUtcReset(value: unknown): number {
  if (typeof value !== "string" || !utcReset.test(value)) return NaN;
  const reset = Date.parse(value);
  // Date.parse can roll invalid dates and hour 24 into the next day.
  return Number.isFinite(reset) && new Date(reset).toISOString().slice(0, 19) === value.slice(0, 19) ? reset : NaN;
}
