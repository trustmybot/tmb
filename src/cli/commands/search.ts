// `tmb search`: search issues, notes, decisions and pull request reviews.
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
  // A doc names no issue, so its own id leads its line; a pull request's comment or review with no issue is led by its pull request, which `tmb issue show` reads.
  return hits.map((hit) => `${hit.issueId ?? ("pullRequestId" in hit ? hit.pullRequestId : hit.id)}  ${hit.state.padEnd(6)}  ${hit.title}${hit.more === 0 ? "" : `  (+${hit.more} more)`}\n  ${hit.kind === "issue" ? "" : `${hit.kind} ${hit.id}: `}${hitText(hit)}`).join("\n");
}

/** The hit's matching text; for a review whose text is left out, who wrote it and that it is left out. */
function hitText(hit: SearchHit): string {
  if (hit.kind !== "pull_request_review" || hit.textWithheld === undefined) return hit.snippet;
  return `(text left out: written by ${hit.remoteAuthor ?? "an unnamed account"}, ${hit.authorAssociation ?? "unknown"})`;
}
