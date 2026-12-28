// Waits until a page a render script drew outside `act` has settled, on top of settledPage: its first drawing has
// begun, no write waits for an answer, and its styles have rested too.
import type { QueryClient } from "@tanstack/react-query";
import { DEADLINE_MS, settledPage, TURN_MS } from "../../integration/dashboard/settled.ts";

type Client = Pick<QueryClient, "isFetching" | "isMutating">;
type Observer = { observe(target: object, options: object): void; takeRecords(): unknown[] };

/** The client of a page that reads nothing by query. */
export const NO_QUERIES = { isFetching: () => 0, isMutating: () => 0 } satisfies Client as unknown as QueryClient;

const turn = () => new Promise<void>((resolve) => setTimeout(resolve, TURN_MS));

/** The wait for `page` to be drawn and to settle, to call after the first drawing and after each step. */
export function drawnPage(page: { textContent: string | null }, client: QueryClient = NO_QUERIES): () => Promise<void> {
  const settled = settledPage(page, client);
  let restyled = false;
  const Observing = (globalThis as unknown as { MutationObserver: new (see: () => void) => Observer }).MutationObserver;
  const observer = new Observing(() => void (restyled = true));
  observer.observe(page, { subtree: true, attributes: true, attributeFilter: ["style"] });
  const isWriting = () => client.isMutating() > 0;
  return async () => {
    const deadline = Date.now() + DEADLINE_MS;
    while (!page.textContent) {
      if (Date.now() > deadline) throw new Error("the page was never drawn: it shows nothing");
      await turn();
    }
    for (let wasBusy = true; wasBusy; ) {
      wasBusy = isWriting();
      restyled = false;
      await settled(deadline);
      // happy-dom holds an observer weakly: this use also keeps it from being collected, which would end its reports.
      wasBusy ||= isWriting() || observer.takeRecords().length > 0 || restyled;
    }
  };
}
