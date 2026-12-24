// The output of one real run per host, on 2026-12-23, of a prompt that asked for one shell command: Claude Code
// 2.1.353, Codex 0.179.0 and agy 1.6.2. The prompt, the answer, the command, ids, paths and the user's own names are placeholders.
import { readFileSync } from "node:fs";
import path from "node:path";

/** The file of a host's recorded run. */
export const hostRunFile = (host: string): string => path.join(import.meta.dir, `${host}.jsonl`);

/** The lines of a host's recorded run. */
export const hostRunLines = (host: string): string[] => readFileSync(hostRunFile(host), "utf8").trimEnd().split("\n");

/** The host's own id for the session of its recorded run. */
export const hostRunSession = (host: string): string => `${host}-session-1`;
