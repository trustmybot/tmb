// `tmb search`: search the areas, concepts and code by topic, and the issues, notes, decisions and pull request reviews.
import { existsSync } from "node:fs";
import { baseBranchOf, baseCommit, baseLayerState, cleanMessageOf, type CodeSearchAnswer, graphDbPath, graphProblem, HandlerError, hasOlderSchema, noGraph, repoOf, resolveRepo, runningName, SEARCHED_KINDS, type SearchedKind, searchWhole, type ShownHit } from "../../engine/index.ts";
import { count, HUMAN, listed, type Output, ParsedCommand, parseWithJson, UsageError, words } from "../program/index.ts";
import { leftOut } from "./issue.ts";
import { asTyped, displayTitle, inRecord, JSON_NOTE, type OpenedRecord, type RecordContext } from "./record.ts";

const TYPES = [...SEARCHED_KINDS, "issue"] as const;
type SearchType = (typeof TYPES)[number];

type SearchRequest = {
  readonly query: string;
  readonly area: string | undefined;
  /** What to search for; everything when undefined. */
  readonly type: SearchType | undefined;
  readonly limit: number | undefined;
  readonly repo: string | undefined;
  readonly json: boolean;
};

/** What a search found; a part not searched is left out. */
type Found = CodeFound & { issues?: ShownHit[] };

/** code_search's answer, with the code graph's warning when it is incomplete, and a notice when a newer reader wrote it, so it may be behind. */
type CodeFound = { warning?: string; newerReader?: string } & CodeSearchAnswer;

export class SearchCommand extends ParsedCommand<SearchRequest> {
  readonly name = "search";
  readonly summary = "Search areas, concepts, code and issues";
  readonly listing = listed("Work");

  constructor(private readonly context: RecordContext) {
    super();
  }

  usage(): string {
    return `  tmb search <words> [--area <name>] [--type concept|area|code|issue] [--limit <n>] [--repo <name>]
                            Search by topic: up to three concepts and three areas,
                            then the code, then the issues, notes, decisions and
                            pull request reviews; --area keeps to one area and
                            those nested in it, without issues; --type searches one
                            of them; --limit is the most of each, concepts and
                            areas counted apart; --repo names the repo whose code
                            is searched, in a workspace, when it is not the one
                            you are in
${JSON_NOTE}`;
  }

  protected parse(args: readonly string[]): SearchRequest {
    const { values, positionals } = parseWithJson(args, { area: { type: "string" }, type: { type: "string" }, limit: { type: "string" }, repo: { type: "string" } });
    const { area, repo } = values;
    const type = TYPES.find((each) => each === values.type);
    if (values.type !== undefined && type === undefined) throw new UsageError(`--type takes ${TYPES.slice(0, -1).join(", ")} or ${TYPES.at(-1)}, got ${values.type}`);
    if (type === "issue" && area !== undefined) throw new UsageError("--area cannot go with --type issue: an area holds code, and no issue is in one");
    if (type === "issue" && repo !== undefined) throw new UsageError("--repo cannot go with --type issue: it names the repo whose code is searched, and issues are searched in the whole project");
    if (area !== undefined && positionals.join("").trim() === "") throw new UsageError("--area needs search words; the dashboard's Code Graph page lists the concepts of an area");
    return { query: words(positionals, "search words"), area, type, limit: count(values.limit, "--limit"), repo, json: values.json === true };
  }

  protected execute(request: SearchRequest): Promise<number> {
    const { output } = this.context;
    return inRecord(this.context, this.name, async (record) => {
      const { query, limit, type, area, repo } = request;
      const issuesToo = type === "issue" || (type === undefined && area === undefined);
      const issues = issuesToo ? { issues: (await record.run("issue_search", { query, limit })) as ShownHit[] } : {};
      let code: CodeFound = {};
      if (type !== "issue") {
        if (repo !== undefined) resolveRepo(record.store, record.projectDir, repo);
        try {
          code = await searchedCode(record, request, type, output);
        } catch (error) {
          if (!issuesToo) throw error;
          output.err(`Areas, concepts and code were not searched: ${asTyped(cleanMessageOf(error))}`);
        }
      }
      const found: Found = { ...code, ...issues };
      if (!request.json) for (const said of [found.warning, found.newerReader]) if (said !== undefined) output.err(said);
      output.out(request.json ? JSON.stringify(found, null, 2) : formatFound(found, area));
    });
  }
}

/** code_search's answer for the repo the command names or was typed in; refused while that repo has no built graph, which a search never waits for. Says so first when the graph is to be brought up to date. */
async function searchedCode({ store, projectDir, cwd }: OpenedRecord, { query, area, limit, repo }: SearchRequest, type: SearchedKind | undefined, output: Output): Promise<CodeFound> {
  const searched = resolveRepo(store, projectDir, repo ?? repoOf(store, projectDir, cwd)?.name ?? undefined);
  const commit = baseCommit(searched.dir, baseBranchOf(searched));
  const problem = graphProblem(projectDir, searched.name);
  if (problem !== null) throw problem;
  const graph = `the code graph of ${searched.name === null ? "this project" : `the repo ${searched.name}`}`;
  const held = baseLayerState(projectDir, store, searched, commit);
  if (held === null) {
    const file = graphDbPath(projectDir, searched.name);
    const older = existsSync(file) && hasOlderSchema(file);
    throw new HandlerError(
      "refused",
      older
        ? `${graph} has an older schema than this tmb reads; the dashboard's Code Graph page brings it up to date, as an agent's next lookup does`
        : noGraph(projectDir, searched.name).message,
    );
  }
  if (commit !== null && !held.current) output.err(`Bringing ${graph} up to date first, which can take a while.`);
  const answer = await searchWhole(store, HUMAN, { query, area, limit, types: type === undefined ? undefined : [type], repo: searched.name ?? undefined }, { projectDir });
  const { freshness, topics, code, note, outside } = answer;
  const program = runningName();
  const newerReader = freshness.newerReader === null ? undefined : `A newer ${program} or code-graph wrote ${graph}. This ${program} leaves it as it is, so its answers may be behind; update ${program} to settle it.`;
  return { warning: freshness.warning ?? undefined, newerReader, topics, code, note, outside };
}

function formatFound({ topics = [], code = [], issues = [], note, outside = [] }: Found, area: string | undefined): string {
  const groups: [heading: string, lines: string[]][] = [
    ["Areas and concepts", topics.map(topicText)],
    [`Areas and concepts outside ${area}`, outside.map(({ kind, name }) => `${kind.padEnd(7)}  ${name}`)],
    ["Code", code.map(codeLine)],
    ["Issues, notes and decisions", issues.length === 0 ? [] : [formatHits(issues)]],
  ];
  const shown = groups.filter(([, lines]) => lines.length > 0).map(([heading, lines]) => `${heading}:\n${lines.join("\n")}`);
  if (note !== undefined) shown.unshift(note);
  return shown.length === 0 ? "No matches." : shown.join("\n\n");
}

function topicText(topic: NonNullable<CodeSearchAnswer["topics"]>[number]): string {
  if (topic.kind === "area") return `area     ${topic.name}\n  ${topic.purpose}`;
  const steps = topic.steps.map(({ path, name }, i) => `  ${i + 1}. ${path}${name === null ? "" : `#${name}`}`);
  return [`concept  ${topic.name}  (${topic.conceptKind}, ${topic.status})`, `  ${topic.text.replace(/\n/g, "\n  ")}`, ...steps].join("\n");
}

function codeLine(hit: NonNullable<CodeSearchAnswer["code"]>[number]): string {
  if (hit.kind === "dir") return `folder  ${hit.path}`;
  const test = hit.codeType === "test" ? "  (test)" : "";
  if (hit.kind === "file") return `file  ${hit.path}${test}`;
  return `${hit.symbolKind}  ${hit.qualifiedName}  ${hit.path}${hit.line === null ? "" : `:${hit.line}`}${test}`;
}

function formatHits(hits: ShownHit[]): string {
  return hits.map((hit) => {
    const reference = "ref" in hit && hit.ref !== null ? `  ${hit.ref}` : "";
    const link = hit.textWithheld === undefined && hit.url ? `  ${hit.url}` : "";
    const more = hit.more === 0 ? "" : `  (+${hit.more} more)`;
    const kind = hit.kind === "issue" ? "" : `${hit.kind.replaceAll("_", " ")}: `;
    return `${hitTitle(hit)}  ${hit.state}${reference}${link}${more}\n  ${kind}${hitText(hit)}`;
  }).join("\n");
}

/** The title of what a hit names; for a stranger's issue, who wrote it and that it is left out. */
function hitTitle(hit: ShownHit): string {
  if (hit.issueWriter !== undefined) return leftOut("title", hit.issueWriter, hit.issueWriter.remoteUrl);
  return hit.kind === "issue" && hit.textWithheld !== undefined ? leftOut("title", hit, hit.remoteUrl) : displayTitle(hit.title, "Untitled result");
}

/** The hit's matching text; for one whose text is left out, who wrote it and that it is left out. */
function hitText(hit: ShownHit): string {
  // A withheld text is empty; a hit whose title alone is left out still has its own.
  if (hit.textWithheld === undefined || hit.snippet !== "") return hit.snippet;
  return leftOut("text", hit, hit.kind === "issue" ? hit.remoteUrl : hit.url);
}
