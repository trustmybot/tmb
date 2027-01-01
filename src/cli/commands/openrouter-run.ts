// What a run on OpenRouter has really cost, from OpenRouter's own report of each of its requests (ADAPTERS.md, "On OpenRouter"). OpenRouter
// keeps a report only for the key that made the request, and only some seconds after it was answered, so each is asked for until it is there.
import { type LocalServerFetch, OPENROUTER_REQUEST_MS, type OpenRouterReport, OpenRouterReports } from "../../engine/index.ts";

/** How many requests are looked up at a time. */
const AT_ONCE = 4;
/** How long after a lookup that found nothing the same request is asked for again: this much longer each time, up to the most. */
const ASK_AGAIN_MS = 2_000;
const ASK_AGAIN_MAX_MS = 15_000;
/** How long answers may wait with no report found before the run's limit counts as blind. */
const BLIND_MAX_MS = 60_000;
/** How long the lookups after the run's end may take in all, how often each is then repeated, and how often their end is checked. */
export const LAST_LOOKUPS_MS = 3 * OPENROUTER_REQUEST_MS;
const LAST_ASK_AGAIN_MS = 1_000;
const LAST_CHECK_MS = 100;

/** A request with no report yet; `place` numbers the run's requests in the order they appeared. */
type Waiting = { readonly place: number; readonly seenAt: number; askAt: number; tries: number; isAsked: boolean };

export type RealCostPorts = {
  /** Reaches OpenRouter; defaults to global fetch. */
  readonly fetch?: LocalServerFetch;
  /** A clock in milliseconds that never goes back. */
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<unknown>;
};

/** The requests of one run and the reports found of them. Nothing here throws or keeps its caller waiting but `finish`. */
export class RealCost {
  private readonly waiting = new Map<string, Waiting>();
  private readonly found = new Map<string, OpenRouterReport>();
  private readonly working = new Set<Promise<void>>();
  private asking = 0;
  private lastFound = { place: -1, at: -Infinity };
  private isLast = false;
  private refused = false;
  private readonly client: OpenRouterReports;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<unknown>;

  /** `key` is the one the run's requests were made with. */
  constructor(key: string, ports: RealCostPorts = {}) {
    this.client = new OpenRouterReports(key, { fetch: ports.fetch });
    this.now = ports.now ?? (() => performance.now());
    this.wait = ports.wait ?? ((ms) => Bun.sleep(ms));
  }

  /** Whether OpenRouter refused the key. */
  get isRefused(): boolean {
    return this.refused;
  }

  /** How many requests the run is known to have made. */
  get requests(): number {
    return this.waiting.size + this.found.size;
  }

  /** How many of them have no report. */
  get missing(): number {
    return this.waiting.size;
  }

  get reports(): readonly OpenRouterReport[] {
    return [...this.found.values()];
  }

  get usd(): number {
    return this.reports.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0);
  }

  /**
   * Whether nothing now tells what the run spends: for a minute no report was found while answers waited for theirs. Once one was found,
   * the newest answer alone does not count: its host may still be writing it, or its report may be lost while a long command runs.
   */
  get isBlind(): boolean {
    const late = [...this.waiting.values()].filter(({ place, seenAt }) => place > this.lastFound.place && this.now() - Math.max(seenAt, this.lastFound.at) >= BLIND_MAX_MS);
    return late.length > (this.found.size === 0 ? 0 : 1);
  }

  add(requestIds: readonly string[]): void {
    const now = this.now();
    for (const id of requestIds) {
      if (!this.waiting.has(id) && !this.found.has(id)) this.waiting.set(id, { place: this.requests, seenAt: now, askAt: now, tries: 0, isAsked: false });
    }
  }

  /** Starts the lookups that are due, and waits for none. */
  ask(): void {
    const now = this.now();
    for (const [id, request] of this.waiting) {
      if (this.refused || this.asking >= AT_ONCE) return;
      if (!request.isAsked && request.askAt <= now) this.keepWorking(this.lookUp(id, request));
    }
  }

  /** Looks up what is still missing, until nothing is or the time for it is over. */
  async finish(): Promise<void> {
    const until = this.now() + LAST_LOOKUPS_MS;
    this.isLast = true;
    for (const request of this.waiting.values()) request.askAt = this.now();
    for (;;) {
      this.ask();
      if ((this.refused || this.waiting.size === 0) && this.working.size === 0) return;
      if (this.now() >= until) return;
      await this.wait(LAST_CHECK_MS);
    }
  }

  private keepWorking(work: Promise<void>): void {
    const kept: Promise<void> = work.finally(() => this.working.delete(kept));
    this.working.add(kept);
  }

  private async lookUp(id: string, request: Waiting): Promise<void> {
    request.isAsked = true;
    this.asking += 1;
    const answer = await this.client.reportOf(id);
    this.asking -= 1;
    request.isAsked = false;
    request.tries += 1;
    request.askAt = this.now() + (this.isLast ? LAST_ASK_AGAIN_MS : Math.min(ASK_AGAIN_MS * request.tries, ASK_AGAIN_MAX_MS));
    if (answer.is === "key_refused") this.refused = true;
    if (answer.is !== "report") return;
    const { report } = answer;
    this.waiting.delete(id);
    this.found.set(id, report);
    this.lastFound = { place: Math.max(this.lastFound.place, request.place), at: this.now() };
    this.found.set(id, { ...report, quantization: await this.client.quantizationOf(report) });
  }
}
