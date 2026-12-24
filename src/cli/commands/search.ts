// `tmb search`: search issues, notes and decisions.
import type { SearchHit } from "../../engine/index.ts";
import { listed, parseWithJson, words } from "../program/index.ts";
import { JSON_NOTE, RecordCommand, type RecordRequest } from "./record.ts";

export class SearchCommand extends RecordCommand {
  readonly name = "search";
  readonly summary = "Search issues, notes and decisions";
  readonly listing = listed("Work");

  usage(): string {
    return `  tmb search <query>        Search issues, notes and decisions
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): RecordRequest {
    const { values, positionals } = parseWithJson(args, {});
    return { operation: "issue_search", input: { query: words(positionals, "search query") }, json: values.json === true, format: formatHits };
  }
}

function formatHits(hits: SearchHit[]): string {
  if (hits.length === 0) return "No matches.";
  // A doc names no issue, so its own id leads its line.
  return hits.map((hit) => `${hit.issueId ?? hit.id}  ${hit.state.padEnd(6)}  ${hit.title}${hit.more === 0 ? "" : `  (+${hit.more} more)`}\n  ${hit.kind === "issue" ? "" : `${hit.kind} ${hit.id}: `}${hit.snippet}`).join("\n");
}
