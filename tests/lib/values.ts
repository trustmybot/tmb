// Fixed values the tests share, kept in one place so no test spells its own copy.

import type { SyncSettings } from "../../src/engine/workspace/setting-types.ts";

/** The author of every commit a test makes. */
export const TEST_AUTHOR = { name: "t", email: "t@example.com" } as const;

/** A code-graph release address where nothing answers, for TMB_CODE_GRAPH_RELEASES_URL. */
export const NO_CODE_GRAPH_RELEASES = "http://127.0.0.1:9";

/** The `sync` setting that turns every kind off one by one, as before `sync.enabled`: every kind disabled, as labels, milestones and releases follow their own switch. */
export const SYNC_OFF = {
  issues: { enabled: false },
  pull_requests: { enabled: false },
  labels: { enabled: false },
  milestones: { enabled: false },
  releases: { enabled: false },
} satisfies Required<Omit<SyncSettings, "enabled" | "preset" | "mentions_from">>;
