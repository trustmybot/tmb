// `tmb history`: every recorded change to an issue or note.
import type { ShownEvent, Store } from "../../engine/index.ts";
import { listed, only, parseWithJson } from "../program/index.ts";
import { leftOut } from "./issue.ts";
import { displayTitle, issueReference, JSON_NOTE, RecordCommand, type RecordRequest, taskTitle, who } from "./record.ts";

export class HistoryCommand extends RecordCommand {
  readonly name = "history";
  readonly summary = "Show changes to a record";
  readonly listing = listed("Work");

  usage(): string {
    return `  tmb history <id>          Show every recorded change to an issue, task or note
                            Find the record ID with --json on its list or detail
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): RecordRequest {
    const { values, positionals } = parseWithJson(args, {});
    return { operation: "issue_history", input: { id: only(positionals, "record id") }, json: values.json === true, format: formatHistory };
  }
}

function formatHistory(events: ShownEvent[], store: Store): string {
  return events.map((event) => {
    const kind = event.recordKind.replaceAll("_", " ");
    const fields = historyFields(event, store);
    const withheld = event.withheld === undefined ? "" : `\n  ${event.withheld.join(", ")} ${leftOut("text", event, event.url)}`;
    return `${event.at}  ${kind} ${event.type.replaceAll("_", " ")} by ${who(event.actor)}${fields}${withheld}`;
  }).join("\n");
}

function historyFields(event: ShownEvent, store: Store): string {
  const lines = Object.entries(event.data).flatMap(([field, value]) => {
    const label = field.replaceAll("_", " ");
    if (typeof value === "string") {
      if (field === "issue_id" || field === "target_id" && event.recordKind === "issue_link") return [`${label.replace(/ id$/, "")}: ${issueReference(store, value)}`];
      if (field === "task_id" || field === "replaces" && event.recordKind === "task") return [`task: ${taskTitle(store, value)}`];
      if (field === "feature_id") return [`feature branch: ${store.getFeature(value)?.name ?? "unknown branch"}`];
      if (field === "pull_request_id") return [`pull request: ${store.getPullRequest(value)?.url ?? "link unavailable"}`];
    }
    if (value == null || field === "id" || field.endsWith("_id") || field === "remote" || field === "cause_ref" || field === "resumed_from" || field === "carried_from") return [];
    return [`${label}: ${JSON.stringify(value).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")}`];
  });
  return lines.length === 0 ? "" : `\n  ${lines.join("\n  ")}`;
}
