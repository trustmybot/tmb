// The `code-graph` command a compiled tmb carries: none here. scripts/build.ts, through
// scripts/code-graph-command-plugin.ts, replaces this module with one that embeds the files.

export type EmbeddedCodeGraph = {
  /** The version of the @trustmybot/code-graph package tmb is built with. */
  version: string;
  /** What the command needs in one folder, its binary last. */
  files: readonly { name: string; /** On disk, in bytes. */ size: number; /** The embedded file's path. */ source: string; gzip: boolean }[];
};

export default null as EmbeddedCodeGraph | null;
