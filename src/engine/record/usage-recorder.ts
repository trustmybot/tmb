// Records what one reading of a host's log says a run or a session used: each request under the run whose agent made it, in the
// transaction of the `cost` the reading gives. A cost that comes with no request is held as totals.
import type { EventLog } from "./event-log.ts";
import type { ModelRequestRepository, NewModelRequest, RequestConditions, UsageOwner } from "./model-requests.ts";
import { type AgentRun, runsOfAgents } from "./run-agents.ts";
import type { ModelUsage } from "./usage.ts";
import type { Billing } from "./values.ts";

/**
 * Requests that may be a run's and are not among those its reading gives: those of the agent `agentId`, null when the host names none.
 * `starter_unknown`: the host does not say which agent started it. `unreadable`: it was started inside the run, and its log cannot be read.
 */
export type MissingRequests = { agentId: string | null; cause: "starter_unknown" | "unreadable" };

/** What a reading gives beside its `cost`, which is the sum of the requests with no `agentId`; `missingRequests` only when some may be missing. */
export type RequestReading = { requests?: NewModelRequest[]; missingRequests?: MissingRequests[] };

/** How many agents' requests may be missing from a run, per cause; null when none is known to be. */
export type MissingCounts = Partial<Record<MissingRequests["cause"], number>>;

type OwnerRow = { host: string | null; provider: string | null; billing: Billing | null; ended_at: string | null };

const OWNER_SQL = {
  run: "SELECT host, provider, billing, ended_at FROM runs WHERE id = ?",
  session: "SELECT host, provider, billing, ended_at FROM sessions WHERE id = ?",
} as const;
/** The host of a run that names none, as the upgrade to version 80 has it. */
const UNKNOWN_HOST = "unknown";

const startOf = ({ request, last }: NewModelRequest): number => Date.parse(request.firstUsedAt ?? last ?? "");

/** The run of an agent that made a request: the last one that had started by then, else the first. */
function runAt(runs: readonly AgentRun[], request: NewModelRequest): string {
  const at = startOf(request);
  return (runs.findLast(({ startedAt }) => Date.parse(startedAt) <= at) ?? runs[0]!).id;
}

export class UsageRecorder {
  constructor(
    private readonly log: EventLog,
    private readonly requests: ModelRequestRepository,
  ) {}

  /**
   * Records the requests of a reading of `owner`, whose stored cost is `cost` now; a cost with none is held as totals. It never throws, as
   * its caller is a host's hook: a reading the record refuses is held as totals too, which a later reading may prove.
   */
  record(owner: UsageOwner, cost: ModelUsage[] | null, { requests = [] }: RequestReading): void {
    const own = requests.filter(({ agentId }) => agentId === undefined);
    const recordTotal = () => {
      if (cost !== null) this.requests.recordTotal(owner, this.conditionsOf(owner), cost, this.endOf(owner));
    };
    const isRecorded = this.attempt(() => (own.length === 0 ? recordTotal() : this.requests.record(owner, this.conditionsOf(owner), own)));
    if (!isRecorded) this.attempt(recordTotal);
    if (owner.of === "run") this.attempt(() => this.recordStarted(owner, requests.filter(({ agentId }) => agentId !== undefined)));
  }

  /** Holds a cost whose split was found later as totals of its parts, when totals are all the owner holds. Never throws, as `record`. */
  resplit(owner: UsageOwner, cost: ModelUsage[]): void {
    const isTotal = () => this.requests.requestsOf(owner).every(({ total, agentId }) => total === "split" || total === "unsplit" || agentId !== undefined);
    this.attempt(() => { if (isTotal()) this.requests.recordTotal(owner, this.conditionsOf(owner), cost, this.endOf(owner)); });
  }

  /** Runs `write` whole or not at all, in the caller's transaction; false when it failed. */
  private attempt(write: () => void): boolean {
    try {
      this.log.write(write);
      return true;
    } catch {
      return false;
    }
  }

  /** Records the requests of the agents started inside the run: under each agent's own run when it has one, else under this one. */
  private recordStarted(run: UsageOwner, requests: readonly NewModelRequest[]): void {
    if (requests.length === 0) return;
    const conditions = this.conditionsOf(run);
    const runs = runsOfAgents(this.log, conditions.host, [...new Set(requests.map(({ agentId }) => agentId!))]);
    const isOfOwnRun = ({ agentId }: NewModelRequest) => runs.has(agentId!);
    this.requests.record(run, conditions, requests.filter((request) => !isOfOwnRun(request)));
    for (const [id, made] of Map.groupBy(requests.filter(isOfOwnRun), (request) => runAt(runs.get(request.agentId!)!, request))) {
      const own = made.map(({ agentId: _, ...request }) => request);
      const owner: UsageOwner = { of: "run", id };
      this.requests.record(owner, this.conditionsOf(owner), own, { isWhole: false });
    }
  }

  /** The event data that says which requests a run's reading may miss, an agent with a run of its own left out; none when the reading gives no requests, or says what the run holds. */
  missingData(runId: string, { requests, missingRequests = [] }: RequestReading): { missing_requests?: MissingCounts | null } {
    if (requests === undefined) return {};
    const row = this.log.db.query("SELECT host, missing_requests FROM runs WHERE id = ?").get(runId) as { host: string | null; missing_requests: string | null } | null;
    if (row === null) return {};
    const runs = runsOfAgents(this.log, row.host ?? UNKNOWN_HOST, missingRequests.flatMap(({ agentId }) => agentId ?? []));
    const counts: MissingCounts = {};
    for (const { agentId, cause } of missingRequests) if (agentId === null || !runs.has(agentId)) counts[cause] = (counts[cause] ?? 0) + 1;
    const missing = Object.keys(counts).length === 0 ? null : counts;
    return (missing === null ? null : JSON.stringify(missing)) === row.missing_requests ? {} : { missing_requests: missing };
  }

  /** Sets who served the owner's requests, how they were billed where that is not known, and, for a local server, their model. Never throws, as `record`. */
  setConditions(owner: UsageOwner, conditions: { provider?: string; billing?: Billing; model?: string }): void {
    this.attempt(() => this.requests.setConditions(owner, conditions));
  }

  private rowOf(owner: UsageOwner): OwnerRow {
    const row = this.log.db.query(OWNER_SQL[owner.of]).get(owner.id) as OwnerRow | null;
    if (row === null) throw new Error(`no ${owner.of} ${owner.id}`);
    return row;
  }

  private conditionsOf(owner: UsageOwner): RequestConditions {
    const { host, provider, billing } = this.rowOf(owner);
    return { host: host ?? UNKNOWN_HOST, provider, billing };
  }

  /** Up to when a cost with no time of its own counts: the owner's end, else now. */
  private endOf(owner: UsageOwner): string {
    return this.rowOf(owner).ended_at ?? this.log.now();
  }
}
