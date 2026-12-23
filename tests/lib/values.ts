// Fixed values the tests share, kept in one place so no test spells its own copy.

/** The author of every commit a test makes. */
export const TEST_AUTHOR = { name: "t", email: "t@example.com" } as const;

/** A code-graph release address where nothing answers, for TMB_CODE_GRAPH_RELEASES_URL. */
export const NO_CODE_GRAPH_RELEASES = "http://127.0.0.1:9";
