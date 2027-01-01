// What a run on OpenRouter has really cost, from OpenRouter's own report of each of its requests (ADAPTERS.md, "On OpenRouter"). OpenRouter
// keeps a report only for the key that made the request, and only some seconds after it was answered, so each is asked for until it is there.
import type { SessionRequest } from "../../adapters/index.ts";
import { type LocalServerFetch, OPENROUTER_REQUEST_MS, type OpenRouterReport, OpenRouterReports } from "../../engine/index.ts";

/** How many requests are looked up at a time. */
const AT_ONCE = 4;
/** How long after a lookup that found nothing the same request is asked for again: this much longer each time, up to the most. */
const ASK_AGAIN_MS = 2_000;
const ASK_AGAIN_MAX_MS = 15_000;
/** The run's limit counts as blind once this many ended answers, each newer than every answer with a report, have waited this long for theirs. */
const BLIND_ANSWERS = 2;
const BLIND_WAIT_MS = 60_000;
/** How long the lookups after the run's end may take in all, how often each is then repeated, and how often their end is checked. */
export const LAST_LOOKUPS_MS = 3 * OPENROUTER_REQUEST_MS;
const LAST_ASK_AGAIN_MS = 1_000;
const LAST_CHECK_MS = 100;

/** A request with no report yet; `endedAt` is when its answer was first seen to have ended, undefined while it is being written. */
type Waiting = { providerRequestId: string | null; endedAt: number | undefined; askAt: number; tries: number; isAsked: boolean };

/** A report with the id the record holds its request by. */
type HeldReport = OpenRouterReport & { readonly requestId: string };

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
  private readonly found = new Map<string, HeldReport>();
  private readonly working = new Set<Promise<void>>();
  private asking = 0;
  /** When the newest answer whose report names its cost ended. An answer that ended no later and has none is lost, not late. */
  private newestReportedEndedAt = -Infinity;
  /** When each answer whose report names no cost ended: to the limit it is an answer with no report. */
  private readonly uncostedEndedAt: number[] = [];
  private readonly stop = new AbortController();
  private isLast = false;
  private refused = false;
  private readonly client: OpenRouterReports;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<unknown>;

  /** `key` is the one the run's requests were made with. */
  constructor(key: string, ports: RealCostPorts = {}) {
    this.client = new OpenRouterReports(key, { fetch: ports.fetch, stop: this.stop.signal });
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

  /** How many of them have no known cost: no report, or one that names none. */
  get missing(): number {
    return this.waiting.size + this.uncostedEndedAt.length;
  }

  get reports(): readonly HeldReport[] {
    return [...this.found.values()];
  }

  get usd(): number {
    return this.reports.reduce((sum, { costUsd }) => sum + (costUsd ?? 0), 0);
  }

  /** Whether nothing now tells what the run spends. A single answer without a report never makes it so, as the run has spent at most that one since. */
  get isBlind(): boolean {
    const now = this.now();
    const withoutCost = [...[...this.waiting.values()].map(({ endedAt }) => endedAt), ...this.uncostedEndedAt];
    const late = withoutCost.filter((endedAt) => endedAt !== undefined && endedAt > this.newestReportedEndedAt && now - endedAt >= BLIND_WAIT_MS);
    return late.length >= BLIND_ANSWERS;
  }

  /** Takes the run's requests as the host's file now shows them. */
  add(requests: readonly SessionRequest[]): void {
    const now = this.now();
    for (const { id, providerRequestId, isEnded } of requests) {
      if (this.found.has(id)) continue;
      const request = this.waiting.get(id) ?? { providerRequestId, endedAt: undefined, askAt: now, tries: 0, isAsked: false };
      this.waiting.set(id, request);
      request.providerRequestId = providerRequestId;
      if (isEnded && request.endedAt === undefined) {
        request.askAt = now;
        request.tries = 0;
      }
      request.endedAt = isEnded ? (request.endedAt ?? now) : undefined;
    }
  }

  /** Starts the lookups that are due, and waits for none. */
  ask(): void {
    const now = this.now();
    for (const [id, request] of this.waiting) {
      if (this.refused || this.asking >= AT_ONCE) return;
      const { providerRequestId, isAsked, askAt } = request;
      if (providerRequestId !== null && !isAsked && askAt <= now) this.keepWorking(this.lookUp(id, providerRequestId, request));
    }
  }

  /** Looks up what is still missing and can be, until nothing is, the time for it is over or `stopLookups` was called. */
  async finish(): Promise<void> {
    const until = this.now() + LAST_LOOKUPS_MS;
    this.isLast = true;
    for (const request of this.waiting.values()) request.askAt = this.now();
    for (;;) {
      this.ask();
      const canFindMore = !this.refused && [...this.waiting.values()].some(({ providerRequestId }) => providerRequestId !== null);
      if (!canFindMore && this.working.size === 0) return;
      if (this.stop.signal.aborted || this.now() >= until) return;
      await this.wait(LAST_CHECK_MS);
    }
  }

  /** Ends the lookups under way and has `finish` return with the reports found so far. */
  stopLookups(): void {
    this.stop.abort();
  }

  private keepWorking(work: Promise<void>): void {
    const kept: Promise<void> = work.finally(() => this.working.delete(kept));
    this.working.add(kept);
  }

  private async lookUp(id: string, providerRequestId: string, request: Waiting): Promise<void> {
    request.isAsked = true;
    this.asking += 1;
    const answer = await this.client.reportOf(providerRequestId);
    this.asking -= 1;
    request.isAsked = false;
    request.tries += 1;
    request.askAt = this.now() + (this.isLast ? LAST_ASK_AGAIN_MS : Math.min(ASK_AGAIN_MS * request.tries, ASK_AGAIN_MAX_MS));
    if (answer.is === "key_refused") this.refused = true;
    if (answer.is !== "report") return;
    const report = { ...answer.report, requestId: id };
    this.waiting.delete(id);
    this.found.set(id, report);
    const endedAt = request.endedAt ?? this.now();
    if (report.costUsd === null) this.uncostedEndedAt.push(endedAt);
    else this.newestReportedEndedAt = Math.max(this.newestReportedEndedAt, endedAt);
    this.found.set(id, { ...report, quantization: await this.client.quantizationOf(report) });
  }
}
