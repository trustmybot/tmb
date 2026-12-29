import type { Row } from "./rows.ts";

/** A dashboard list the user can pin rows on. */
export type PinList = "issues" | "tasks" | "runs";

/** One pinned row of a list: what it names, the repo it belongs to, when it was pinned and the row as the list reads it. */
export type PinnedRow = { kind: "issue" | "task" | "run" | "check"; id: string; repo: string | null; at: string; row: Row };

/** GET /api/pins/:list: the list's pinned rows, newest pin first, and how many one repo keeps. */
export type ListPins = { cap: number; pins: PinnedRow[] };
