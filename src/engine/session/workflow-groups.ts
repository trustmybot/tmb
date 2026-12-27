// The news of one workflow's checks that is told in one line, and so claimed as one change: the failures on one commit at one place, or the
// passes on one commit of a base branch, given to the same sessions by the same rules (docs/architecture/COMMUNICATION.md, section 4).
// A claim names one event. Which others it covers is read from the record, by the deliveries made before the claim, so each session finds
// the same holder whichever of the events its own line named, and a failure read after the claim is claimed by itself.
import type { Delivery, Message, StoredEvent, Store } from "../record/index.ts";

/** Whether an event says that a check passed after a failure. */
export const isPass = ({ data }: StoredEvent): boolean => "next_pass_commit" in data;

/** The events of the checks of one workflow, commit and place with this one's, itself included, oldest first; itself alone for a check with no workflow and for any other change. */
export function eventsOfWorkflow(store: Store, event: StoredEvent): string[] {
  if (event.recordKind !== "failed_check") return [event.id];
  const events = store.failedChecks.eventsOfWorkflow(event.recordId, isPass(event) ? String(event.data.next_pass_commit) : null);
  if (store.getFailedCheck(event.recordId)?.ranOn !== "merge_queue") return events.length === 0 ? [event.id] : events.map(({ id }) => id);
  const pullRequestsOf = (id: string): string => store.failedChecks.pullRequestsTiedTo(id).join(" ");
  const own = pullRequestsOf(event.recordId);
  const alike = new Map([...new Set(events.map(({ checkId }) => checkId))].map((id) => [id, pullRequestsOf(id) === own]));
  return events.length === 0 ? [event.id] : events.filter(({ checkId }) => alike.get(checkId)).map(({ id }) => id);
}

/** Whom one change was given to and by which rules, as text that is equal for two changes given alike. */
export const givenTo = (store: Store, deliveries: readonly Delivery[]): string =>
  [...new Set(deliveries.map(({ sessionId, rule }) => `${store.sessions.newestOf(sessionId)} ${rule}`))].sort().join(", ");

/** A request about an event of a group, the events it covers, and the event that ended it without the work, as then the change can be claimed again. */
type Claimed = { request: Message; covers: string[]; endedBy: string | null };
const ENDED_UNDONE: readonly unknown[] = ["canceled", "rejected", "failed"];

/** The requests ever made about events of `group`, oldest first. Each covers the events given to the same sessions as its own before it was made, but for those another request stood for then. */
function claimsOf(store: Store, group: readonly string[]): Claimed[] {
  const claims: Claimed[] = [];
  const requests = store.failedChecks.requestsAbout(group).map((id) => store.messages.get(id)!);
  const deliveries = requests.length === 0 ? [] : store.deliveries.ofEvents(group).filter(({ rule }) => rule !== null);
  for (const request of requests) {
    const about = request.aboutEvent!;
    const history = store.history(request.id);
    const madeBy = history[0]!.id;
    const before = Map.groupBy(deliveries.filter(({ eventId, createdAt }) => eventId < madeBy && createdAt <= request.createdAt), ({ eventId }) => eventId);
    const same = givenTo(store, before.get(about) ?? []);
    const held = new Set(claims.filter(({ endedBy }) => endedBy === null || endedBy > madeBy).flatMap(({ covers }) => covers));
    claims.push({
      request,
      covers: group.filter((id) => id === about || (before.has(id) && !held.has(id) && givenTo(store, before.get(id)!) === same)),
      endedBy: history.find(({ data }) => ENDED_UNDONE.includes(data.state))?.id ?? null,
    });
  }
  return claims;
}

/** The request that stands for each event of a group; none for one that can be claimed. */
export function requestsOfGroup(store: Store, group: readonly string[]): ReadonlyMap<string, Message> {
  if (group.length > 1) return new Map(claimsOf(store, group).filter(({ endedBy }) => endedBy === null).flatMap(({ request, covers }) => covers.map((id) => [id, request] as const)));
  const request = store.messages.ofChange(group[0]!);
  return new Map(request === null ? [] : [[group[0]!, request]]);
}

const groupOf = (store: Store, eventId: string): string[] => {
  const [event] = store.eventsById([eventId]);
  return event === undefined ? [eventId] : eventsOfWorkflow(store, event);
};

/** The request that stands for an outside change, also one that names another event of its group; null when the change can be claimed. */
export const requestAbout = (store: Store, eventId: string): Message | null => requestsOfGroup(store, groupOf(store, eventId)).get(eventId) ?? null;

/** The events a request about an outside change covers, oldest first; none for a request with a text of its own. */
export function eventsCovered(store: Store, request: Message): string[] {
  if (request.aboutEvent === null) return [];
  const group = groupOf(store, request.aboutEvent);
  return group.length === 1 ? group : claimsOf(store, group).find(({ request: { id } }) => id === request.id)!.covers;
}
