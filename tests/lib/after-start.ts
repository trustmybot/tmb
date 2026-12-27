// What follows a planner's session start, `tmb after-session-start`, polls the remote and then keeps
// doctor's count, in a process of its own: a test of what it brings waits for it here.
import { openProjectStore } from "../../src/engine/index.ts";
import { usingStore } from "./record.ts";

const LIMIT_MS = 30_000;

/** What the record at `project` keeps of the process that follows a session start. */
export const startChecksOf = (project: string) => usingStore(openProjectStore(project, { create: false }), (store) => store.startChecks.state());

/** Waits until the process the last session start left behind has polled and kept its count, its last step; throws after 30 s. */
export async function afterStartDone(project: string): Promise<void> {
  const limit = Date.now() + LIMIT_MS;
  for (;;) {
    const { startedAt, found } = startChecksOf(project);
    if (startedAt !== null && found !== null && Date.parse(found.at) >= Date.parse(startedAt)) return;
    if (Date.now() > limit) throw new Error(`what follows the session start of ${project} did not end in ${LIMIT_MS / 1000} s: started ${startedAt}, last count ${found?.at ?? "none"}`);
    await Bun.sleep(50);
  }
}
