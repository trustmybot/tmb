// A session start's sync, for the tests of the hook command.
import type { SessionStartSync } from "../../../src/cli/commands/hook.ts";

/** A sync that has nothing to poll and has already ended. */
export const noPoll: SessionStartSync = async () => ({ ended: () => true, outcomes: () => [], giveUp: () => false });
