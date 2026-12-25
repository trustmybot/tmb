// A stand-in for one issue on GitHub behind the dashboard's edits, with the syncer's own writer over it: no network.
import type { RemoteIssueWriter } from "../../../src/engine/index.ts";
import { writeIssue } from "../../../src/syncer/index.ts";

/** GitHub's issue, changed there by `change` and by what the dashboard sends, with the timeline it gives. */
export function github() {
  let issue: Record<string, any> = { node_id: "I1", number: 1, html_url: "https://github.com/o/r/issues/1", title: "Mirrored", body: "", state: "open", labels: [], assignees: [], milestone: null, user: { login: "ann" }, created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-26T00:00:00Z" };
  let minutes = 0;
  const sent: Record<string, unknown>[] = [];
  const timeline: { __typename: string; createdAt: string; actor: { login: string } }[] = [];
  const answer = (body: unknown) => ({ sent: true as const, status: 200, headers: {}, body: JSON.stringify(body) });
  const change = (fields: Record<string, unknown>, event?: string) => {
    const at = `2026-11-27T00:${String(++minutes).padStart(2, "0")}:00Z`;
    issue = { ...issue, ...fields, updated_at: at };
    if (event !== undefined) timeline.push({ __typename: event, createdAt: at, actor: { login: "ann" } });
  };
  const writer: RemoteIssueWriter = (target, edit, beforeSend) =>
    writeIssue({
      target,
      edit,
      beforeSend,
      ask: async (request) => answer(request.graphql === undefined ? issue : { data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: timeline } }] } }),
      send: async ({ fields }) => {
        sent.push(fields);
        change({ ...fields, ...(Array.isArray(fields.labels) ? { labels: fields.labels.map((name) => ({ name })) } : {}), ...(Array.isArray(fields.assignees) ? { assignees: fields.assignees.map((login) => ({ login })) } : {}) });
        return answer(issue);
      },
    });
  return { writer, sent, change, issue: () => issue };
}
