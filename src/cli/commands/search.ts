// `tmb search`: search the areas, concepts and code by topic, and the issues, notes, decisions and pull request reviews.
import { baseBranchOf, baseLayerState, cleanMessageOf, type CodeSearchAnswer, graphProblem, HandlerError, repoOf, resolveRepo, SEARCHED_KINDS, type SearchedKind, type ShownHit } from "../../engine/index.ts";
import { count, listed, ParsedCommand, parseWithJson, UsageError, words } from "../program/index.ts";
import { leftOut } from "./issue.ts";
import { asTyped, inRecord, JSON_NOTE, type OpenedRecord, type RecordContext } from "./record.ts";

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
type Found = CodeSearchAnswer & { issues?: ShownHit[] };

export class SearchCommand extends ParsedCommand<SearchRequest> {
  readonly name = "search";
  readonly summary = "Search areas, concepts, code and issues";
  readonly listing = listed("Work");

  constructor(private readonly context: RecordContext) {
    super();
  }

  usage(): string {
    return `  tmb search <words> [--area <name>] [--type concept|area|code|issue] [--limit <n>] [--repo <name>]
                            Search by topic: the areas and concepts, then the code,
                            then the issues, notes and decisions; --area keeps to one
                            area and those nested in it, without issues; --type
                            searches one of them; --limit is the most of each;
                            --repo names the repo whose code is searched, in a
                            workspace, when it is not the one you are in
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
      let code: CodeSearchAnswer = {};
      if (type !== "issue") {
        if (repo !== undefined) resolveRepo(record.store, record.projectDir, repo);
        try {
          code = await searchedCode(record, request, type);
        } catch (error) {
          if (!issuesToo) throw error;
          output.err(`Areas, concepts and code were not searched: ${asTyped(cleanMessageOf(error))}`);
        }
      }
      const found: Found = { ...code, ...issues };
      output.out(request.json ? JSON.stringify(found, null, 2) : formatFound(found, area));
    });
  }
}

/** code_search's answer for the repo the command names or was typed in; refused while that repo has no built graph, which a search never waits for. */
async function searchedCode({ store, projectDir, cwd, run }: OpenedRecord, { query, area, limit, repo }: SearchRequest, type: SearchedKind | undefined): Promise<CodeSearchAnswer> {
  const searched = resolveRepo(store, projectDir, repo ?? repoOf(store, projectDir, cwd)?.name ?? undefined);
  baseBranchOf(searched);
  const problem = graphProblem(projectDir, searched.name);
  if (problem !== null) throw problem;
  if (baseLayerState(projectDir, store, searched, null) === null) {
    const whose = searched.name === null ? "this project" : `the repo ${searched.name}`;
    throw new HandlerError("refused", `the code graph of ${whose} is not built yet; the dashboard's Code Graph page builds it, as an agent's first lookup does`);
  }
  const answer = (await run("code_search", { query, area, limit, types: type === undefined ? undefined : [type], repo: searched.name ?? undefined })) as CodeSearchAnswer;
  const { topics, code, note, outside } = answer;
  return { topics, code, note, outside };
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
  const test = hit.lane === "test" ? "  (test)" : "";
  if (hit.kind === "file") return `file  ${hit.path}${test}`;
  return `${hit.symbolKind}  ${hit.qualifiedName}  ${hit.path}${hit.line === null ? "" : `:${hit.line}`}${test}`;
}

function formatHits(hits: ShownHit[]): string {
  // A doc names no issue, so its own id leads its line; a pull request's comment or review with no issue is led by its pull request, which `tmb issue show` reads.
  return hits.map((hit) => `${hit.issueId ?? ("pullRequestId" in hit ? hit.pullRequestId : hit.id)}  ${hit.state.padEnd(6)}  ${hitTitle(hit)}${hit.more === 0 ? "" : `  (+${hit.more} more)`}\n  ${hit.kind === "issue" ? "" : `${hit.kind} ${hit.id}: `}${hitText(hit)}`).join("\n");
}

/** The title of what a hit names; for a stranger's issue, who wrote it and that it is left out. */
function hitTitle(hit: ShownHit): string {
  if (hit.issueWriter !== undefined) return leftOut("title", hit.issueWriter, hit.issueWriter.remoteUrl);
  return hit.kind === "issue" && hit.textWithheld !== undefined ? leftOut("title", hit, hit.remoteUrl) : hit.title;
}

/** The hit's matching text; for one whose text is left out, who wrote it and that it is left out. */
function hitText(hit: ShownHit): string {
  // A withheld text is empty; a hit whose title alone is left out still has its own.
  if (hit.textWithheld === undefined || hit.snippet !== "") return hit.snippet;
  return leftOut("text", hit, hit.kind === "issue" ? hit.remoteUrl : hit.url);
}
