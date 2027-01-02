// The Live page's projects: the one place that decides what a project is, which group an open issue is in and why, and which projects changed together.
import path from "node:path";
import {
  ABANDONED,
  type ActivitySource,
  AREA_GROUP,
  type Connections,
  DAY_MS,
  DONE,
  FROM_REMOTE,
  IN_PROGRESS,
  IN_REVIEW,
  type IssueSummary,
  labelsInForce,
  oneWordName,
  outcomeState,
  PANEL_REPORT,
  runLastEventAt,
  runSigns,
  sessionLiveness,
  VERDICT_PASS,
  workingRepos,
} from "../../engine/index.ts";
import type { BlockedReason, FinishedItem, LiveItem, LiveProject, LiveProjects, NowReason, PlannedReason, ProjectConversation, Row } from "../answers/index.ts";
import { NEEDS_HUMAN_LABEL } from "./attention-queries.ts";
import { PULL_REQUEST_ISSUES_SQL } from "./intents.ts";
import { nameKey } from "./named-sessions.ts";
import { PULL_REQUEST_ENDED_AT_SQL, PULL_REQUEST_STATE_SQL } from "./pull-request-reads.ts";
import { CHOSEN_ID, ISSUE_IN_REPO, LISTED, parseJson, PROJECT_FOLDER, type RecordReader } from "./record-reader.ts";
import { CURRENT_SESSION_FIRST, sessionSignsReader } from "./session-signs.ts";
import type { WorkReader } from "./work-reader.ts";

/** How many days back a project's finished work goes. */
export const FINISHED_DAYS = 7;
const AREA_PREFIX = `${AREA_GROUP}/`;
/** The status of an issue that is next to be worked on. */
const TODO = "todo";
const OPEN_BRANCH_STATES = new Set(["open", "approved", "pr_open"]);

const OPEN_ISSUES_SQL = "SELECT i.id, i.body, p.path AS repo FROM issues i JOIN repos p ON p.id = i.repo_id";
const DECISIONS_SQL = `SELECT issue_id, body FROM comments WHERE kind = 'decision' AND issue_id IN ${LISTED}`;
/** Keep the newest verdict at each commit. The recorded tip stands in when Git cannot read the branch. */
const FAILED_REVIEWS_SQL = `
WITH verdicts AS (
  SELECT r.feature_id, r.commit_sha, r.verdict, max(r.id)
  FROM features f JOIN reviews r ON r.feature_id = f.id
  WHERE f.state IN (${[...OPEN_BRANCH_STATES].map((state) => `'${state}'`).join(", ")}) AND r.verdict <> '${PANEL_REPORT}'
  GROUP BY r.feature_id, r.commit_sha
)
SELECT v.feature_id, v.commit_sha, (
  SELECT t.commit_sha FROM tasks t WHERE t.feature_id = v.feature_id AND t.state = '${DONE}' AND t.commit_sha IS NOT NULL
  ORDER BY t.id DESC LIMIT 1
) AS recorded_tip
FROM verdicts v
WHERE v.verdict <> '${VERDICT_PASS}' AND NOT EXISTS (
  SELECT 1 FROM waivers w WHERE w.feature_id = v.feature_id AND w.commit_sha = v.commit_sha
)`;
/** The open issue each issue has waited on longest. */
const BLOCKERS_SQL = `
SELECT l.issue_id, b.id, b.title, min(l.id) FROM issue_links l JOIN issues b ON b.id = l.target_id
WHERE l.kind = 'blocked_by' AND l.removed_at IS NULL AND b.state = 'open' GROUP BY l.issue_id`;
const TASKS_SQL = `
SELECT t.id, t.issue_id, t.title, t.state, t.feature_id, t.commit_sha, f.name AS feature_name, f.state AS feature_state
FROM tasks t LEFT JOIN features f ON f.id = t.feature_id WHERE t.state <> '${ABANDONED}' AND t.issue_id IN ${LISTED} ORDER BY t.id DESC`;
const OPEN_PULL_REQUESTS_SQL = `
SELECT p.id, p.title, p.feature_id FROM pull_requests p JOIN features f ON f.id = p.feature_id
WHERE ${PULL_REQUEST_STATE_SQL} = 'open' AND p.remote_gone_at IS NULL ORDER BY p.id`;
const FINISHED_SQL = `
SELECT p.id, p.title, p.labels, r.path AS repo, ${PULL_REQUEST_ENDED_AT_SQL} AS merged_at
FROM pull_requests p JOIN repos r ON r.id = p.repo_id LEFT JOIN features f ON f.id = p.feature_id`;
const ISSUES_SERVED_SQL = `
SELECT served.of, i.id, i.title, i.labels FROM (${PULL_REQUEST_ISSUES_SQL}) served JOIN issues i ON i.id = served.issue_id
WHERE served.of IN ${LISTED} ORDER BY i.id`;
/** Each issue's newest task made in a conversation. */
const NEWEST_TASKS_SQL = `
SELECT i.labels, p.path AS repo, s.conversation_id, max(t.id) AS task_id
FROM tasks t JOIN issues i ON i.id = t.issue_id JOIN repos p ON p.id = i.repo_id JOIN sessions s ON s.id = t.session_id`;
const CONVERSATION_SESSIONS_SQL = `SELECT id, conversation_id, host, started_at, ended_at FROM sessions WHERE conversation_id IN ${LISTED} ${CURRENT_SESSION_FIRST}`;

type Place = Pick<LiveProject, "kind" | "name">;
type PlacesOf = (labels: readonly string[], repo: unknown) => Place[];
/** What a search keeps of a project is marked item by item, since its counts are of them all. */
type Found<T> = { item: T; isFound: boolean };
type Draft = Place & { why: string | null; now: Found<LiveItem<NowReason>>[]; blocked: Found<LiveItem<BlockedReason>>[]; planned: Found<LiveItem<PlannedReason>>[]; finished: Found<FinishedItem>[] };
type Grouped = { group: "now"; why: NowReason } | { group: "blocked"; why: BlockedReason } | { group: "planned"; why: PlannedReason };
type OpenIssue = { summary: IssueSummary; body: string; repo: string };
type MatchesSearch = (...texts: readonly (string | null)[]) => boolean;

export type LiveProjectsAsk = { search?: string; repo?: string; source?: ActivitySource; connections?: Connections | null };

const keyOf = ({ kind, name }: Place): string => `${kind}/${name}`;
const labelsOf = (row: Row): string[] => parseJson(row.labels, []) as string[];
const COMBINING_DIACRITICAL_MARKS = /[\u0300-\u036f]/g;
/** Lowercase first to fold capital sharp S and theta symbol. Keep marks through uppercasing so the iota subscript can become a letter. */
export const foldSearch = (text: string): string =>
  text.normalize("NFD").toLowerCase().toUpperCase().normalize("NFD").replace(COMBINING_DIACRITICAL_MARKS, "");

function searchFor(search: string): MatchesSearch | undefined {
  const terms = search.match(/\S+/g);
  if (terms === null) return undefined;
  const words = terms.map(foldSearch);
  return (...texts) => {
    const text = foldSearch(texts.join("\n"));
    return words.every((word) => text.includes(word));
  };
}

/** The projects of work with these labels in the repo at `repo`: its areas', else its repo's, the project folder's by the project's name. */
const placesIn = (project: string): PlacesOf => (labels, repo) => {
  const areas = [...new Set(labels.filter((label) => label.startsWith(AREA_PREFIX)))];
  return areas.length > 0 ? areas.map((label) => ({ kind: "area", name: label })) : [{ kind: "repo", name: repo === PROJECT_FOLDER ? project : String(repo) }];
};

/** How many required outcomes a body ticks, of those not struck out: the engine counts the unmet ones, here of the body and of it with every box unticked. */
function outcomesOf(body: string): { ticked: number; total: number } {
  const total = outcomeState(body.replace(/\[[xX]\]/g, "[ ]")).unmet;
  return { ticked: total - outcomeState(body).unmet, total };
}

export class LiveProjectQueries {
  constructor(
    private readonly reader: RecordReader,
    private readonly work: WorkReader,
  ) {}

  /** The work of the project at `projectDir` by project: those that need the user first, then those with a live conversation, then by name. */
  liveProjects(projectDir: string, { search = "", repo, source, connections }: LiveProjectsAsk = {}): LiveProjects {
    const matches = searchFor(search);
    const placesOf = placesIn(path.basename(projectDir));
    const areas = this.areaLabels(repo);
    const drafts = new Map<string, Draft>();
    const draftOf = (place: Place): Draft => {
      const key = keyOf(place);
      const draft = drafts.get(key) ?? { ...place, why: place.kind === "area" ? (areas.get(place.name) ?? null) : null, now: [], blocked: [], planned: [], finished: [] };
      drafts.set(key, draft);
      return draft;
    };
    for (const name of areas.keys()) draftOf({ kind: "area", name });

    const issues = this.openIssues(repo);
    const decisions = matches === undefined ? undefined : Map.groupBy(
      this.reader.all(DECISIONS_SQL, JSON.stringify(issues.map(({ summary }) => summary.id))),
      ({ issue_id }) => issue_id,
    );
    const groupOf = this.grouping(projectDir, issues);
    for (const issue of issues) {
      const { id, title, priority, milestone, labels } = issue.summary;
      const facts = { issue_id: id, title, priority, milestone };
      const grouped = groupOf(issue);
      const detail = grouped.why.detail;
      const isFound = matches?.(
        title, issue.body, detail !== null && "title" in detail ? detail.title : null,
        ...(decisions?.get(id) ?? []).map(({ body }) => String(body)),
      ) ?? true;
      for (const draft of placesOf(labels, issue.repo).map(draftOf)) {
        if (grouped.group === "now") draft.now.push({ item: { ...facts, ...grouped.why }, isFound });
        else if (grouped.group === "blocked") draft.blocked.push({ item: { ...facts, ...grouped.why }, isFound });
        else draft.planned.push({ item: { ...facts, ...grouped.why }, isFound });
      }
    }

    const links = new Map<string, LiveProjects["links"][number]>();
    for (const { item, places } of this.finished(placesOf, repo)) {
      const isFound = matches?.(item.title, ...item.issues.map(({ title }) => title)) ?? true;
      for (const draft of places.map(draftOf)) draft.finished.push({ item, isFound });
      const names = places.map(({ name }) => name).sort();
      names.forEach((a, at) => {
        for (const b of names.slice(at + 1)) {
          const key = JSON.stringify([a, b]);
          links.set(key, { a, b, count: (links.get(key)?.count ?? 0) + 1 });
        }
      });
    }

    const conversations = this.conversations([...drafts.values()], placesOf, { repo, source, connections });
    const projects = [...drafts.values()].flatMap((draft): LiveProject[] => {
      const isWhole = matches?.(draft.name, draft.why) ?? true;
      const shown = <T>(items: readonly Found<T>[]): T[] => items.filter(({ isFound }) => isWhole || isFound).map(({ item }) => item);
      const [now, blocked, planned, finished] = [shown(draft.now), shown(draft.blocked), shown(draft.planned), shown(draft.finished)];
      if (!isWhole && now.length + blocked.length + planned.length + finished.length === 0) return [];
      const needsYou = draft.blocked.filter(({ item }) => item.reason === "decision").length;
      return [
        {
          name: draft.name,
          why: draft.why,
          kind: draft.kind,
          conversation: conversations.get(keyOf(draft)) ?? null,
          counts: { now: draft.now.length, needs_you: needsYou, waiting: draft.blocked.length - needsYou, planned: draft.planned.length, finished: draft.finished.length },
          now,
          blocked,
          planned,
          finished,
        },
      ];
    });
    const rankOf = ({ counts, conversation }: LiveProject): number => (counts.needs_you > 0 ? 0 : 2) + (conversation?.live ? 0 : 1);
    const listed = new Set(projects.filter(({ kind }) => kind === "area").map(({ name }) => name));
    return {
      days: FINISHED_DAYS,
      projects: projects.sort((a, b) => rankOf(a) - rankOf(b) || a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind)),
      links: [...links.values()].filter(({ a, b }) => listed.has(a) && listed.has(b)).sort((x, y) => x.a.localeCompare(y.a) || x.b.localeCompare(y.b)),
    };
  }

  /** The area labels of the lists in force, each with its description: the chosen repo's list, else the project's and those of the repos with one of their own. */
  private areaLabels(repo?: string): Map<string, string> {
    const settings = this.reader.readableSettings();
    if (settings === null) return new Map();
    const withOwn = workingRepos(settings.repos ?? {}).filter((name) => settings.labels === FROM_REMOTE || settings.repos![name]!.labels !== undefined);
    const areas = new Map<string, string>();
    for (const name of repo === undefined ? [null, ...withOwn] : [repo]) {
      for (const [label, description] of Object.entries(labelsInForce(this.reader.store, settings, name).list.groups[AREA_GROUP]?.labels ?? {})) {
        if (!areas.has(label)) areas.set(label, description);
      }
    }
    return areas;
  }

  /** The open issues their remote still holds: those to do next first, then by the engine's order of priority and age. */
  private openIssues(repo?: string): OpenIssue[] {
    const rows = new Map(this.reader.allIn(repo, OPEN_ISSUES_SQL, ISSUE_IN_REPO, ["i.state = 'open'", "i.remote_gone_at IS NULL"], "").map((row) => [row.id, row]));
    const issues = this.reader.store.listIssues({ state: "open", order: "priority" }).flatMap((summary): OpenIssue[] => {
      const row = rows.get(summary.id);
      return row === undefined ? [] : [{ summary, body: String(row.body), repo: String(row.repo) }];
    });
    const { next = [], later = [] } = Object.groupBy(issues, ({ summary }) => (summary.status === TODO ? "next" : "later"));
    return [...next, ...later];
  }

  /** Puts each of `issues` in its one group, by the first rule that fits. */
  private grouping(projectDir: string, issues: readonly OpenIssue[]): (issue: OpenIssue) => Grouped {
    const blockers = new Map(this.reader.all(BLOCKERS_SQL).map((row) => [row.issue_id, row]));
    const tasks = Map.groupBy(this.reader.all(TASKS_SQL, JSON.stringify(issues.map(({ summary }) => summary.id))), (task) => task.issue_id);
    const openPullRequests = new Map(this.reader.all(OPEN_PULL_REQUESTS_SQL).map((row) => [row.feature_id, row]));
    const failedReviews = this.branchesWithFailedReview(projectDir);
    const isMerged = this.mergedWork([...tasks.values()].flat());
    return ({ summary, body }) => {
      if (summary.labels.includes(NEEDS_HUMAN_LABEL)) return { group: "blocked", why: { reason: "decision", detail: null } };
      const blocker = blockers.get(summary.id);
      if (blocker !== undefined) return { group: "blocked", why: { reason: "issue", detail: { issue_id: String(blocker.id), title: String(blocker.title) } } };
      const own = tasks.get(summary.id) ?? [];
      const task = own.find(({ state }) => state === IN_PROGRESS || state === IN_REVIEW);
      if (task !== undefined) return { group: "now", why: { reason: "task", detail: { task_id: String(task.id), title: String(task.title) } } };
      const branchOf = ({ feature_id, feature_name }: Row) => ({ feature_id: String(feature_id), name: String(feature_name) });
      const failed = own.find(({ feature_id }) => failedReviews.has(String(feature_id)));
      if (failed !== undefined) return { group: "blocked", why: { reason: "review", detail: branchOf(failed) } };
      const pullRequest = own.map(({ feature_id }) => openPullRequests.get(feature_id)).find((found) => found !== undefined);
      if (pullRequest !== undefined) return { group: "now", why: { reason: "pull_request", detail: { pull_request_id: String(pullRequest.id), title: pullRequest.title as string | null } } };
      const onBranch = own.find(({ feature_state }) => OPEN_BRANCH_STATES.has(String(feature_state)));
      if (onBranch !== undefined) return { group: "now", why: { reason: "branch", detail: branchOf(onBranch) } };
      if (own.length > 0 && own.every(isMerged)) return { group: "now", why: { reason: "outcomes", detail: outcomesOf(body) } };
      return { group: "planned", why: { reason: null, detail: null } };
    };
  }

  /** A panel can change how the engine resolves a failed review, but the same branch still counts as blocked. */
  private branchesWithFailedReview(projectDir: string): Set<string> {
    const candidates = Map.groupBy(this.reader.all(FAILED_REVIEWS_SQL), ({ feature_id }) => feature_id);
    const failed = new Set<string>();
    if (candidates.size === 0) return failed;

    const tipOf = this.reader.cachedTipOf(projectDir);
    for (const state of OPEN_BRANCH_STATES) {
      for (const feature of this.reader.store.listFeatures(state)) {
        const reviews = candidates.get(feature.id);
        if (reviews === undefined) continue;
        const tip = tipOf(feature) ?? reviews[0]!.recorded_tip;
        if (reviews.some(({ commit_sha }) => commit_sha === tip)) failed.add(feature.id);
      }
    }
    return failed;
  }

  /** Whether a task of those given is done and its work merged, by its feature branch or the pull request it is bound to. */
  private mergedWork(tasks: Row[]): (task: Row) => boolean {
    const done = tasks.filter(({ state }) => state === DONE);
    const boundTo = this.work.bindings(done, this.work.closingsOf(done));
    return (task) => task.state === DONE && (task.feature_state === "merged" || boundTo.get(String(task.id))?.merged === true);
  }

  /** The pull requests merged in the last FINISHED_DAYS, newest first, each with its projects: its own areas, else those of the issues it serves. */
  private finished(placesOf: PlacesOf, repo?: string): { item: FinishedItem; places: Place[] }[] {
    const since = new Date(this.reader.now() - FINISHED_DAYS * DAY_MS).toISOString();
    const merged = [`${PULL_REQUEST_STATE_SQL} = 'merged'`, `julianday(${PULL_REQUEST_ENDED_AT_SQL}) >= julianday(?)`];
    const rows = this.reader.allIn(repo, FINISHED_SQL, `p.repo_id = ${CHOSEN_ID}`, merged, "ORDER BY julianday(merged_at) DESC, p.id DESC", since);
    const served = Map.groupBy(this.reader.all(ISSUES_SERVED_SQL, JSON.stringify(rows.map(({ id }) => id))), (issue) => issue.of);
    return rows.map((row) => {
      const issues = served.get(row.id) ?? [];
      const own = labelsOf(row);
      const labels = own.some((label) => label.startsWith(AREA_PREFIX)) ? own : issues.flatMap(labelsOf);
      return {
        item: { pull_request_id: String(row.id), title: row.title as string | null, merged_at: String(row.merged_at), issues: issues.map(({ id, title }) => ({ id: String(id), title: String(title) })) },
        places: placesOf(labels, row.repo),
      };
    });
  }

  /** The conversation that works on each of `places`, by its key: the one of its name, a live one before another and the last active first, else the one that made the newest task on its issues. */
  private conversations(places: readonly Place[], placesOf: PlacesOf, { repo, source, connections }: LiveProjectsAsk): Map<string, ProjectConversation> {
    const { store } = this.reader;
    const named = Map.groupBy(store.sessions.currentPlannerSessions().filter(({ hostName, name }) => (hostName ?? name) !== null), nameKey);
    const newest = new Map<string, { task: string; conversation: string }>();
    for (const row of this.reader.allIn(repo, NEWEST_TASKS_SQL, ISSUE_IN_REPO, ["s.conversation_id IS NOT NULL"], "GROUP BY i.id")) {
      for (const key of placesOf(labelsOf(row), row.repo).map(keyOf)) {
        const task = String(row.task_id);
        if (task > (newest.get(key)?.task ?? "")) newest.set(key, { task, conversation: String(row.conversation_id) });
      }
    }
    const candidates = places.map((place) => {
      const ofName = (named.get(oneWordName(place.name)) ?? []).map(({ conversationId }) => conversationId!);
      return { key: keyOf(place), ids: ofName.length > 0 ? ofName : [newest.get(keyOf(place))?.conversation ?? []].flat() };
    });

    const now = new Date(this.reader.now());
    const signsOfRun = runSigns(store, now, source);
    const runs = this.reader.all(`SELECT r.id, r.session_id, ${runLastEventAt("r")} AS last_event_at FROM runs r WHERE r.ended_at IS NULL`).map((run) => ({ session_id: run.session_id as string | null, ...signsOfRun(String(run.id), String(run.last_event_at)) }));
    const rows = this.reader.all(CONVERSATION_SESSIONS_SQL, JSON.stringify([...new Set(candidates.flatMap(({ ids }) => ids))]));
    const signsOf = sessionSignsReader(store, rows, sessionLiveness(store, runs, now, source, connections));
    const names = this.reader.namedSessions({ activity: source, connections: () => connections ?? null });
    const withOpenRun = new Set(runs.map(({ session_id }) => session_id));
    const read = new Map(
      [...Map.groupBy(rows, (session) => String(session.conversation_id))].map(([id, sessions]): [string, ProjectConversation] => {
        const { live, last_event_at } = signsOf(sessions);
        // The Live read lists no conversation whose every session ended, unless a run still names one.
        const isListed = sessions.some((session) => session.ended_at === null || withOpenRun.has(String(session.id)));
        return [id, { ...names.ofConversation(id)!, id, live: live && isListed, last_event_at }];
      }),
    );
    return new Map(
      candidates.flatMap(({ key, ids }) => {
        const [first] = ids.flatMap((id) => read.get(id) ?? []).sort((a, b) => Number(b.live) - Number(a.live) || b.last_event_at.localeCompare(a.last_event_at));
        return first === undefined ? [] : [[key, first] as const];
      }),
    );
  }
}
