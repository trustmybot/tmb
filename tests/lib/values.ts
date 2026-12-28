// Fixed values the tests share, kept in one place so no test spells its own copy.

import type { HostRoleModels, Settings, SyncSettings } from "../../src/engine/workspace/setting-types.ts";

/** The author of every commit a test makes. */
export const TEST_AUTHOR = { name: "t", email: "t@example.com" } as const;

/** The `sync` setting that turns every kind off one by one, as before `sync.enabled`: every kind disabled, as labels, milestones and releases follow their own switch. */
export const SYNC_OFF = {
  issues: { enabled: false },
  pull_requests: { enabled: false },
  labels: { enabled: false },
  milestones: { enabled: false },
  releases: { enabled: false },
} satisfies Required<Omit<SyncSettings, "enabled" | "preset" | "mentions_from">>;

/** The `role_models` setting `tmb init` writes on Claude Code: a default for the worker and the reviewer. */
export const CLAUDE_CODE_DEFAULT_MODELS = {
  "claude-code": {
    worker: { model: "claude-opus-5-6", effort: "medium" },
    reviewer: { model: "claude-opus-5-6", effort: "medium" },
  },
} satisfies HostRoleModels;

/** What each setting left unset reads as once tmb wrote the file: the defaults it writes there. */
export const WRITTEN_DEFAULTS = {
  pr_merger: "human",
  wake_from: [],
  attribution: true,
  tmb_files: "private",
  role_hosts: {},
  graph_resolution: "type-based",
  dashboard: { color_mode: "auto", background: "static", font: "jetbrains-mono", docks: "shown", identity: "shown" },
} satisfies Partial<Settings>;
