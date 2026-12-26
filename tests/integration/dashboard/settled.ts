// Waits until the dashboard's page has settled, for the scripts that render it in a process of their own: no
// read of its queries is pending and its document has not changed for QUIET_MS. Or waits a turn for the page to
// show something, having it ask at once whether the record changed.
import type { QueryClient } from "@tanstack/react-query";

/** How often a script looks at the page again. */
export const TURN_MS = 5;
/** How long the page must rest. Counted in turns of TURN_MS, not by the clock, so that a process the machine holds up still gives the page its turns. */
const QUIET_MS = 20;
/** How long it must rest while a write has no answer yet: long enough for a quick one to be shown, and no wait for the end of a slow one, as tests look at the page during it. */
const QUIET_DURING_WRITE_MS = 60;
/** How long a page may take for one step. */
export const DEADLINE_MS = 10_000;

type Change = { type: string; attributeName: string | null };
type Observer = { observe(target: object, options: object): void; takeRecords(): Change[] };

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, TURN_MS));

/** The query by which the page polls for a changed record. */
const VERSION = "__version";

/** How many reads of the page have no answer yet, those a test holds back left out. */
const pendingReads = (client: QueryClient, neverAnswered: () => readonly string[]) => client.isFetching({ predicate: ({ queryKey }) => !neverAnswered().includes(String(queryKey[0])) });

/**
 * One turn of a wait for the page to show something. Once every read is answered, it has the page's poll for a changed
 * record ask now and not at its next interval. It asks for nothing else: the page itself must read again what changed.
 * A poll that `neverAnswered` names, as settledPage takes it, stays silent.
 */
export function newsTurn(client: QueryClient, neverAnswered: () => readonly string[] = () => []): () => Promise<void> {
  return () => {
    if (!neverAnswered().includes(VERSION) && pendingReads(client, neverAnswered) === 0) void client.refetchQueries({ queryKey: [VERSION] });
    return turn();
  };
}

/**
 * The wait for `page` to settle, to call after each step. `neverAnswered` names the reads a test holds back,
 * by the path their query is kept under, which the page is not waited on for.
 */
export function settledPage(page: object, client: QueryClient, neverAnswered: () => readonly string[] = () => []): (deadline?: number) => Promise<void> {
  let changed = false;
  // An animation moves only styles, which no test reads.
  const see = (changes: Change[]) => void (changed ||= changes.some(({ type, attributeName }) => type !== "attributes" || attributeName !== "style"));
  const Observing = (globalThis as unknown as { MutationObserver: new (see: (changes: Change[]) => void) => Observer }).MutationObserver;
  const observer = new Observing(see);
  observer.observe(page, { subtree: true, childList: true, characterData: true, attributes: true });
  const pending = () => pendingReads(client, neverAnswered);
  return async (deadline = Date.now() + DEADLINE_MS) => {
    let rested = 0;
    while (rested < (client.isMutating() > 0 ? QUIET_DURING_WRITE_MS : QUIET_MS)) {
      if (Date.now() > deadline) throw new Error(`the page never settled: ${pending()} reads pending; it shows: ${((page as { textContent?: string | null }).textContent ?? "").slice(0, 1500)}`);
      changed = false;
      await turn();
      // happy-dom holds an observer weakly: this use also keeps it from being collected, which would end its reports.
      see(observer.takeRecords());
      rested = changed || pending() > 0 ? 0 : rested + TURN_MS;
    }
  };
}
