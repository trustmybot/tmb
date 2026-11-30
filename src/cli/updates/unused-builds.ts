// The line a session start shows about builds kept for sessions that no running session uses.
import { formatBytes } from "./builds.ts";
import type { Updater } from "./updater.ts";
import { version } from "../../engine/index.ts";

/** Builds kept for sessions that no running session uses any more, as one line; null when there are none. */
export function unusedBuildsLine(updater: Updater): string | null {
  const unused = updater.keptBuilds().filter((build) => build.usedBy.length === 0 && build.version !== version);
  if (unused.length === 0) return null;
  const size = formatBytes(unused.reduce((sum, build) => sum + build.bytes, 0));
  return `${unused.length} old ${updater.program.name} build${unused.length === 1 ? "" : "s"} (${size}) no running session uses can be removed with \`${updater.program.name} doctor --fix\`.`;
}
