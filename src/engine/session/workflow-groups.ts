// The news of one workflow's checks that is told in one line, and so claimed as one change: the failures on one commit at one place, or the
// passes on one commit of a base branch, or the ends of failures on one commit there whose checks no longer run, whoever each was given to (docs/architecture/COMMUNICATION.md, section 4).
// A claim names one event. Which failures it holds is read from the record, by the deliveries and the pull requests from before the claim, so
// each session finds the same holder whichever of the events its own line named. It holds every event of each, also those read after it, but not
// the one that ends the failure.
import type { Message, StoredEvent, Store } from "../record/index.ts";

/** Whether an event says that a check passed after a failure. */
export const isPass = ({ data }: StoredEvent): boolean => "next_pass_commit" in data;

/** Whether an event of a failure on a base branch says that its check no longer runs there. */
export const isGone = ({ data }: StoredEvent): boolean => data.no_pass === 1;

const passCommitOf = (event: StoredEvent): string | null => (isPass(event) ? String(event.data.next_pass_commit) : null);

type GroupEvent = { id: string; checkId: string };
/** A request about an event of a group, the events it covers, and the event that ended it without the work, as then the change can be claimed again. */
type Claimed = { request: Message; covers: string[]; endedBy: string | null };
/** The events whose claims are read together, oldest first: those of one workflow, commit and place, in a merge queue whatever their pull requests. */
type Group = { events: readonly GroupEvent[]; hasWorkflow: boolean; claims: readonly Claimed[] };
const ENDED_UNDONE: readonly unknown[] = ["canceled", "rejected", "failed"];

/** The pull requests of each check of a group as they were when `eventId` was made, to compare; the same for all where none are tied. */
function pullRequestsBefore(events: readonly StoredEvent[], eventId: string): (checkId: string) => string | undefined {
  const tied = new Map(events.filter(({ id, data }) => id < eventId && "pull_requests" in data).map(({ recordId, data }) => [recordId, JSON.stringify(data.pull_requests)]));
  return (checkId) => tied.get(checkId);
}

/** The requests ever made about events of a group, oldest first. Each covers the checks given to any session before it was made, but for those another request held then. */
function claimsOf(store: Store, group: readonly GroupEvent[], isInQueue: boolean): Claimed[] {
  const requests = store.failedChecks.requestsAbout(group.map(({ id }) => id)).map((id) => store.messages.get(id)!);
  if (requests.length === 0) return [];
  const claims: (Claimed & { checks: ReadonlySet<string> })[] = [];
  const checkOf = new Map(group.map(({ id, checkId }) => [id, checkId]));
  const deliveries = store.deliveries.ofEvents([...checkOf.keys()]).filter(({ rule }) => rule !== null);
  const events = isInQueue ? store.eventsById([...checkOf.keys()]) : [];
  for (const request of requests) {
    const about = request.aboutEvent!;
    const own = checkOf.get(about)!;
    const history = store.history(request.id);
    const madeBy = history[0]!.id;
    const pullRequestsOf = pullRequestsBefore(events, madeBy);
    // Only a change that was given is claimed, but its claimer may have lost its delivery of it since.
    const given = [...deliveries.filter(({ eventId, createdAt }) => eventId < madeBy && createdAt <= request.createdAt).map(({ eventId }) => eventId), ...claims.map((claim) => claim.request.aboutEvent!), about];
    const held = new Set(claims.filter(({ endedBy }) => endedBy === null || endedBy > madeBy).flatMap(({ checks }) => [...checks]));
    const checks = new Set(given.map((id) => checkOf.get(id)!).filter((id) => !held.has(id) && pullRequestsOf(id) === pullRequestsOf(own)));
    claims.push({
      request,
      checks,
      covers: group.filter(({ id, checkId }) => id === about || checks.has(checkId)).map(({ id }) => id),
      endedBy: history.find(({ data }) => ENDED_UNDONE.includes(data.state))?.id ?? null,
    });
  }
  return claims;
}

/** Reads the groups of outside changes and who claimed them, each group once however many of its events are asked for, until the record has a newer event. */
export class WorkflowGroups {
  private readonly groups = new Map<string, Group>();
  private readThrough: string | null = null;

  constructor(private readonly store: Store) {}

  private groupOf(event: StoredEvent): Group {
    const newest = this.store.newestEventId();
    if (newest !== this.readThrough) this.groups.clear();
    this.readThrough = newest;
    const known = this.groups.get(event.id);
    if (known !== undefined) return known;
    const group = this.read(event);
    for (const { id } of group.events) this.groups.set(id, group);
    return group;
  }

  private read(event: StoredEvent): Group {
    const { store } = this;
    const { id, recordId, recordKind } = event;
    if (recordKind !== "failed_check") {
      const events = [{ id, checkId: recordId }];
      return { events, hasWorkflow: false, claims: claimsOf(store, events, false) };
    }
    const passCommit = passCommitOf(event);
    const endsWithoutPass = (each: StoredEvent): boolean => isGone(each) && store.getFailedCheck(recordId)?.ranOn === "base_branch";
    const isEndWithoutPass = endsWithoutPass(event);
    const ofWorkflow = store.failedChecks.eventsOfWorkflow(recordId, passCommit, isEndWithoutPass);
    const hasWorkflow = ofWorkflow.length > 0;
    const events = hasWorkflow ? ofWorkflow : store.history(recordId).filter((each) => passCommitOf(each) === passCommit && endsWithoutPass(each) === isEndWithoutPass).map((each) => ({ id: each.id, checkId: recordId }));
    return { events, hasWorkflow, claims: claimsOf(store, events, this.isInQueue(event)) };
  }

  private isInQueue({ recordId }: StoredEvent): boolean {
    return this.store.getFailedCheck(recordId)?.ranOn === "merge_queue";
  }

  /** What the changes that one line can tell have in common: the workflow, commit and place, in a merge queue with the same pull requests now. A check with no workflow and any other change share it with none. */
  lineKey(event: StoredEvent): string {
    const { events, hasWorkflow } = this.groupOf(event);
    if (!hasWorkflow) return event.id;
    return [events[0]!.id, ...(this.isInQueue(event) ? this.store.failedChecks.pullRequestsTiedTo(event.recordId) : [])].join(" ");
  }

  /** The request that stands for an outside change, also one that names another event of its group; null when the change can be claimed. */
  requestAbout(event: StoredEvent): Message | null {
    return this.groupOf(event).claims.findLast(({ covers, endedBy }) => endedBy === null && covers.includes(event.id))?.request ?? null;
  }

  /** The requests that ever covered an outside change, those that ended included, oldest first. */
  requestsEver(event: StoredEvent): Message[] {
    return this.groupOf(event).claims.filter(({ covers }) => covers.includes(event.id)).map(({ request }) => request);
  }

  /** The events a request about this outside change covers, oldest first. */
  coveredBy(request: Message, about: StoredEvent): string[] {
    return this.groupOf(about).claims.find(({ request: { id } }) => id === request.id)!.covers;
  }
}

/** `WorkflowGroups.requestAbout` for one change, by its event's id; null for one the record lacks. */
export function requestAbout(store: Store, eventId: string): Message | null {
  const [event] = store.eventsById([eventId]);
  return event === undefined ? null : new WorkflowGroups(store).requestAbout(event);
}

/** The events a request about an outside change covers, oldest first; none for a request with a text of its own. */
export function eventsCovered(store: Store, request: Message): string[] {
  if (request.aboutEvent === null) return [];
  const [about] = store.eventsById([request.aboutEvent]);
  return about === undefined ? [request.aboutEvent] : new WorkflowGroups(store).coveredBy(request, about);
}
