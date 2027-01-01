// The checks of the work the record holds: the settings, unfinished work, done and
// abandoned tasks' checkouts, the code graph and the remote's sync (trustmybot/tmb#160). Each reads only; a fix
// runs only after the Human's yes.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";
import { activityProbeOf } from "../../../adapters/index.ts";
import { type ActivitySource, BASE_LAYER, baseCommit, baseLanguages, cleanMessageOf, configFilePath, detectBaseBranch, emptySettings, endedReviewWorktrees, EXTRACTOR_VERSION, firstBuildFailed, gapState, reindexStep, gapText, GRAPH_SCHEMA_VERSION, graphDbPath, graphProblem, graphUnusable, isBuilding, isLeftToNewerReader, lacksBaseGraph, runsChosenCodeGraph, syncerRuns, joinGaps, keptCheckouts, labelsInForce, layerGaps, machinePlaces, MINIFIED, type OldGraph, oldGraphs, openGraphDbReadOnly, openProjectStore, otherNote, PROJECT_DIR_NAME, removeTaskCheckout, repoDirOf, reposByValue, reviewWorktreeRemoval, sessionActive, type Settings, settingsSynced, listsSource, syncNoEffect, shellWord, stalledRunLine, stalledRuns, startsFirstBuild, type Store, type SyncRow, type Task, taskCheckoutBlocker, taskDrift, taskDriftLines, tasksToCleanUp, TEAMS_ROW, TOO_LARGE, TOOL_WARNING_SHARE, toolRows, unnamedRepos, withoutKeys, workingRepos, unreadLists, SETTING_LABELS } from "../../../engine/index.ts";
import { displayTitle, taskTitle } from "../record.ts";
import type { LayerGaps } from "../../../engine/index.ts";
import { FAILURES_ROW, LISTENER_ROW, listenerRuns, LISTS, listsSynced, REVIEWED_ROW, saysUpdateGh } from "../../../syncer/index.ts";
import { finding } from "./record-check.ts";
import type { DoctorEnv, Finding } from "./types.ts";
import { unnamedFix, unnamedSummary } from "./wiring-checks.ts";

const NEWER_GRAPH = / was written by a code-graph newer than /;

export function settingsCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding[] {
  const empty = emptySettings(settings);
  const setIt = { say: `ask the planner to set it, or edit ${configFilePath(path.join(projectDir, PROJECT_DIR_NAME))}` };
  const findings: Finding[] = [];
  const unnamed = unnamedRepos(projectDir, settings.repos);
  if (unnamed.length > 0) findings.push(finding("settings", { status: "warn", summary: unnamedSummary("the repos are not set", unnamed), details: unnamed, fix: unnamedFix(env) }));
  if (empty.length > 0) findings.push(finding("settings", { status: "warn", saidAtStart: true, expectedAtInit: true, summary: `not set yet: ${empty.map((name) => SETTING_LABELS[name] ?? name).join(", ")}`, fix: setIt }));
  const ownLists = Object.entries(settings.repos ?? {}).filter(([, policy]) => policy.labels !== undefined).map(([repo]) => repo);
  for (const repo of [null, ...ownLists]) {
    const { problem } = labelsInForce(store, settings, repo);
    if (problem === null) continue;
    findings.push(finding("settings", {
      status: "warn",
      summary: `the labels ${repo === null ? "" : `of the repo ${repo} `}in the config file fail the rules, so tmb uses its default list: ${problem}`,
      fix: { say: `fix ${repo === null ? "labels" : `repos.${JSON.stringify(repo)}.labels`} in ${configFilePath(path.join(projectDir, PROJECT_DIR_NAME))}, or ask the user to` },
    }));
  }
  for (const { repo, unread } of unreadLists(store, settings)) {
    findings.push(finding("settings", {
      status: "warn",
      summary: `the ${unread.join(", ")} ${repo === null ? "" : `of the repo ${repo} `}follow the remote, which was not read yet, so tmb uses its default labels and no types or fields`,
      fix: { say: "check gh is signed in and the repo has a GitHub remote; the next poll with sync on reads it" },
    }));
  }
  if (findings.length === 0) findings.push(finding("settings", { status: "ok", summary: "every setting is set" }));
  return findings;
}

/** How long a gate decision may stay `pending` before doctor names it: longer than a host gives a hook (trustmybot/tmb#445). */
export const UNANSWERED_GATE_AFTER_MS = 10 * 60 * 1000;

/** The type of the event a gate decision was asked for, or its text when it is not an event object. */
function gateEventType(event: string): string {
  try {
    const parsed = JSON.parse(event) as unknown;
    if (parsed !== null && typeof parsed === "object" && typeof (parsed as { type?: unknown }).type === "string") return (parsed as { type: string }).type;
  } catch {
    // Not JSON: the text is the event's name.
  }
  return event;
}

/** What unfinished work is read with: the time, the hosts' probe, the session whose start is asking and when it did, and whether slow runs are named. */
export type UnfinishedOptions = { now?: Date; hosts?: ActivitySource; startingSession?: string | null; startedAt?: string | null; slowRuns?: boolean; showRecordTitles?: boolean };

/**
 * Runs past their role's usual time, host sessions and check runs with a start and no end, open code
 * tasks no run is on, and gate decisions asked more than ten minutes before `now` and never answered:
 * what may be stuck. A run under its role's threshold is running normally, and a session its host shows
 * active is in use, so neither is here. A docs task has no run, as the planner writes it itself
 * (trustmybot/tmb#460). `startingSession`, the record's id of a session whose start is asking, is left
 * out, and so is each session started since `startedAt`: they have just started, so they are not stuck.
 */
export function unfinishedWork(store: Store, { now = new Date(), hosts, startingSession = null, startedAt = null, slowRuns = true, showRecordTitles = false }: UnfinishedOptions = {}): string[] {
  const withRuns = store.tasksWithRuns();
  const lines = [
    ...stalledRuns(store, now, hosts)
      .filter((stalled) => slowRuns || stalled.judgment !== "slow")
      .map((stalled) => {
        const line = stalledRunLine(stalled);
        if (!showRecordTitles) return line;
        const { id, role, taskId, featureId } = stalled.run;
        const feature = featureId === null ? null : store.getFeature(featureId);
        const recordedTask = taskId === null ? "" : `, task ${taskId}`;
        const work = taskId === null
          ? (feature === null ? "" : ` for feature branch ${feature.name}`)
          : ` for "${taskTitle(store, taskId)}"`;
        return line.replace(`run ${id} (${role}${recordedTask})`, () => `${role} run${work}`);
      }),
    ...store
      .unendedSessions()
      .filter((session) => session.id !== startingSession && !(startedAt !== null && session.startedAt >= startedAt) && !sessionActive(session, now, hosts))
      .map((session) => `${showRecordTitles ? `${session.role} session on ${session.host}` : `session ${session.hostSessionId} (${session.role}, ${session.host})`} started ${session.startedAt} and has no end`),
    ...store.unendedCheckRuns().map((check) => `check run ${showRecordTitles ? `for "${taskTitle(store, check.taskId)}"` : `${check.id} (task ${check.taskId})`} started ${check.startedAt} and has no end`),
    ...store
      .listTasks("in_progress")
      .filter((task) => task.kind !== "docs" && !withRuns.has(task.id))
      .map((task) => `task ${showRecordTitles ? JSON.stringify(displayTitle(task.title, "untitled task")) : `${task.id} "${task.title}"`} is in progress and no agent run is on it`),
    ...store
      .unansweredGateDecisions(new Date(now.getTime() - UNANSWERED_GATE_AFTER_MS).toISOString())
      .map((guard) => `gate decision ${showRecordTitles ? "" : `${guard.id} `}for ${displayTitle(gateEventType(guard.event), "an unknown event")} has been pending since ${guard.createdAt} and was never answered`),
  ];
  return lines;
}

export function unfinishedCheck(env: DoctorEnv, projectDir: string, store: Store, options: Omit<UnfinishedOptions, "now" | "hosts"> = {}): Finding {
  const lines = unfinishedWork(store, { ...options, now: env.now(), showRecordTitles: options.showRecordTitles ?? env.showRecordTitles, hosts: { projectDir, probe: activityProbeOf(env.adapters) } });
  if (lines.length === 0) {
    return finding("unfinished work", { status: "ok", summary: "every open run is within its role's usual time, every session has an end or is active, and every open code task has a run" });
  }
  return finding("unfinished work", {
    status: "warn",
    summary: `${lines.length} run${lines.length === 1 ? ", session or task has" : "s, sessions or tasks have"} a start and no end: still running, or stuck`,
    details: lines,
    fix: { say: "shown only: the planner decides whether to leave, resume or drop each; slow, quiet and unknown are judgments, as a long build can be quiet too" },
  });
}

/**
 * What changed under each task in progress, in review, approved or failed since its newest run, the same
 * lines the session start gives, all of them (trustmybot/tmb#69). Reads only: it changes no task.
 */
export function openTasksCheck(projectDir: string, store: Store, showRecordTitles = false): Finding {
  const found = taskDrift(store, projectDir);
  if (found.length === 0) return finding("open tasks", { status: "ok", summary: "nothing changed under any unfinished task since its newest run" });
  const act = found.some((drift) => drift.changes.some((change) => change.act));
  return finding("open tasks", {
    status: act ? "warn" : "ok",
    summary: `${found.length} unfinished task${found.length === 1 ? "" : "s"} changed since ${found.length === 1 ? "its" : "their"} newest run`,
    details: showRecordTitles
      ? found.map(({ task, changes }) => `task "${displayTitle(task.title, "untitled task")}" (${task.state}): ${changes.map(({ what, suggestion }) => `${what} (${suggestion})`).join("; ")}`)
      : taskDriftLines(found, found.length).map((line) => line.replace(/^- /, "")),
    fix: { say: "shown only: the planner decides whether to continue each, reopen it or abandon it with task_abandon" },
  });
}

export function checkoutChecks(env: DoctorEnv, projectDir: string, store: Store): Finding[] {
  const byRepo = new Map<string | null, Task[]>();
  // A migrated task's branch and worktree, and those in a repo tmb does no work in, are not tmb's to remove.
  for (const task of tasksToCleanUp(store, [...store.listTasks("done"), ...store.listTasks("abandoned")])) byRepo.set(task.repo, [...(byRepo.get(task.repo) ?? []), task]);
  const findings: Finding[] = [];
  for (const [repo, tasks] of byRepo) {
    const repoDir = repoDirOf(projectDir, repo);
    for (const kept of keptCheckouts(repoDir, tasks)) {
      const what = [kept.listed ? `the worktree ${kept.worktree}` : null, kept.branch === null ? null : `the branch ${kept.branch}`].filter((part) => part !== null).join(" and ");
      const name = env.showRecordTitles ? JSON.stringify(displayTitle(kept.task.title, "untitled task")) : kept.task.id;
      const summary = `task ${name} is ${kept.task.state} and ${what} ${kept.listed && kept.branch !== null ? "are" : "is"} still on disk`;
      const folder = path.basename(kept.worktree);
      const blocker = taskCheckoutBlocker(store, kept.task, repoDir, kept.worktree, kept.branch);
      if (blocker !== null) {
        findings.push(finding("done tasks", {
          status: "warn",
          summary: `${summary}: ${blocker.reason}`,
          fix: { say: blocker.settle },
        }));
        continue;
      }
      findings.push(finding("done tasks", {
        status: "warn",
        summary,
        fix: {
          say: `remove ${kept.listed && kept.branch !== null ? "them" : "it"} with \`${env.program.name} doctor --fix\`; tmb keeps a worktree with work nobody committed`,
          ask: `Remove ${what} of ${kept.task.state} task ${name}?`,
          about: folder,
          aboutWhole: `${folder}:${kept.task.id}`,
          label: `${kept.listed ? "Worktree" : "Branch of worktree"} ${folder}`,
          detail: `Remove ${what} of the ${kept.task.state} task ${JSON.stringify(displayTitle(kept.task.title, "untitled task"))}; one with work nobody committed is kept`,
          where: kept.listed ? kept.worktree : repoDir,
          touches: [kept.task.id, kept.task.state, kept.listed ? kept.worktree : "", kept.branch ?? ""],
          apply: () => {
            // The checks' store is closed by the time a fix runs, and removeTaskCheckout reads the record to leave alone what tmb did not make.
            const opened = openProjectStore(projectDir, { create: false });
            if (!opened.ok) return { kept: `Kept: the record could not be opened: ${cleanMessageOf(opened.error)}.` };
            let cleanup: ReturnType<typeof removeTaskCheckout>;
            try {
              cleanup = removeTaskCheckout(opened.store, kept.task, repoDir, kept.worktree, kept.branch);
            } finally {
              opened.store.close();
            }
            const why = cleanup.leftAlone ?? (cleanup.problems.length === 0 ? null : cleanup.problems.join("; "));
            const said = [why === null ? `Removed ${what}.` : `Kept: ${why}.`, ...cleanup.dropped].join(" ");
            return why === null ? said : { kept: said };
          },
        },
      }));
    }
  }
  if (findings.length === 0) findings.push(finding("done tasks", { status: "ok", summary: "no done or abandoned task left a worktree or a branch on disk" }));
  return findings;
}

/** Each review worktree feature_brief handed over for a branch that ended since, a panel reviewer's own included, still on disk; doctor --fix removes each after a yes. */
export function reviewWorktreeChecks(env: DoctorEnv, projectDir: string, store: Store): Finding[] {
  const findings = endedReviewWorktrees(store, projectDir).map(({ feature, worktree }) => {
    const remove = reviewWorktreeRemoval(store, projectDir, feature, worktree);
    return finding("review worktrees", {
      status: "warn",
      summary: `the feature branch ${feature.name} is ${feature.state} and its review worktree ${worktree} is still on disk`,
      fix: {
        say: `remove it with \`${env.program.name} doctor --fix\`; the next session start removes it too`,
        ask: `Remove the review worktree ${worktree} of ${feature.state} feature branch ${feature.name}?`,
        about: path.basename(worktree),
        aboutWhole: worktree,
        label: `Review worktree ${path.basename(worktree)}`,
        detail: `Remove the review worktree of the ${feature.state} feature branch ${feature.name}`,
        where: worktree,
        touches: [worktree, feature.name, feature.state],
        apply: () => {
          const problem = remove();
          return problem === null ? `Removed the review worktree ${worktree}.` : { kept: `Kept: ${problem}.` };
        },
      },
    });
  });
  return findings.length > 0 ? findings : [finding("review worktrees", { status: "ok", summary: "no ended feature branch left its review worktree on disk" })];
}

const LOOKUP_UPDATES = "the next lookup of the code graph brings it up to date";

/** How a repo's graph is fixed: never by a lookup or a build when it is left to a newer reader. `newerReplaced`: the next lookup rebuilds a newer reader's graph, as an older code-graph was chosen by name or took the place of a newer one. */
function graphFix(program: string, projectDir: string, repo: string | null, gaps: LayerGaps, actionable: string | null, unparsed: boolean, newerReplaced: boolean): string {
  if (gaps.newer) return `this ${program} is older than the graph's writer: \`${program} update\`, or restart the session`;
  // A note's cause lies outside the graph, such as packages not installed: a build alone keeps it.
  const fixes = [...(newerReplaced ? [LOOKUP_UPDATES] : []), ...joinGaps(gaps.counted).map((gap) => gapState(projectDir, repo, gap, false).fix), ...(actionable === null ? [] : [`act on the note, then ${reindexStep()}`])];
  // A lookup reuses a file's parse while its content is the same, so it alone never parses an unparsed file again.
  if (unparsed) fixes.push(`fix the files not parsed and commit, and the next lookup parses them again, or choose Rebuild from scratch on the Code Graph page (\`${program} dashboard\`)`);
  return fixes.length === 0 ? LOOKUP_UPDATES : [...new Set(fixes)].join("; ");
}

const sizeOf = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} kB`);

/** A graph an earlier tmb kept under .tmb/: tmb never deletes one. One all carried over is information, with the command that does. */
function oldGraphFinding(env: DoctorEnv, projectDir: string, settings: Settings, graph: OldGraph): Finding {
  const name = `${path.relative(projectDir, graph.file)} (${sizeOf(graph.bytes)})`;
  const target = graphDbPath(projectDir, graph.repo);
  if (graph.orphan) {
    const why =
      graph.repo !== null && settings.repos?.[graph.repo]?.exempt === true
        ? `is of the exempt repo ${graph.repo}: tmb reads no graph for it, so no lookup copies it`
        : "belongs to no repo of this project any more, so no lookup copies it";
    const summary = `an old code graph, ${name}, ${why}; ${graph.lacks?.length === 0 ? "it declares nothing, and " : ""}it stays`;
    const details = graph.problem === null ? graph.lacks?.map(({ what }) => what) : [`it ${graph.problem}`];
    return finding("code graph", { status: "warn", summary, ...(details === undefined ? {} : { details }) });
  }
  const stays = `an old code graph, ${name}, stays:`;
  if (graph.problem !== null) return finding("code graph", { status: "warn", summary: `${stays} it ${graph.problem}` });
  if (graph.upgradeDue) {
    return finding("code graph", { status: "warn", summary: `${stays} it is of an older schema, and was copied into ${target} before`, fix: { say: "the next lookup of the code graph upgrades it and compares it again" } });
  }
  if (graph.lacks === null) {
    return finding("code graph", { status: "warn", summary: `${stays} what it declares is not copied into ${target} yet`, fix: { say: `the ${lacksBaseGraph(projectDir, graph.repo) ? "first build" : "next lookup"} of the code graph copies it` } });
  }
  if (graph.lacks.length > 0) {
    const named = graph.lacks.filter(({ key }) => !key.startsWith("miss:"));
    const misses = graph.lacks.length - named.length;
    const details = named.map(({ what, reads, differs }) => `${what} (${differs ? "different" : "missing"}): ${reads.replaceAll("\n", "\n        ")}`);
    if (misses > 0) details.push(`${misses} recorded ${misses === 1 ? "miss" : "misses"} (missing): ${misses === 1 ? "it goes" : "they go"} with the file`);
    return finding("code graph", {
      status: "warn",
      summary: `${stays} ${target} does not hold all it declares`,
      details,
      fix: { say: `write what you want to keep in ${target} with the code_graph_*_set tools, then delete ${path.relative(projectDir, graph.file)} by hand; that drops the rest named here` },
    });
  }
  const files = ["", "-wal", "-shm"].map((suffix) => shellWord(`${graph.file}${suffix}`)).join(" ");
  return finding("code graph", {
    status: "ok",
    summary: `an old code graph, ${name}, is all carried over into ${target}; only a session on an older ${env.program.name} still reads it`,
    details: [`once no session on an older ${env.program.name} is open, delete it with: rm -f -- ${files}`],
  });
}

export function graphChecks(env: DoctorEnv, projectDir: string, settings: Settings): Finding[] {
  // No lookup reads an exempt repo, or a folder that is no repo, so neither gets a copy.
  return [...currentGraphChecks(env, projectDir, settings), ...oldGraphs(projectDir, settings.repos === null ? null : workingRepos(settings.repos)).map((graph) => oldGraphFinding(env, projectDir, settings, graph))];
}

/** A repo with no graph: being built by the background process, or what builds it and why its last build failed. */
function missingGraphFinding(projectDir: string, { name, dir, base }: { name: string | null; dir: string; base: string }, label: string): Finding {
  if (isBuilding(projectDir, name)) return finding("code graph", { status: "ok", summary: `${label} is being built for the first time, which can take minutes` });
  const failed = firstBuildFailed(projectDir, name);
  const build = startsFirstBuild(projectDir);
  return finding("code graph", {
    status: "warn",
    summary: `${label} is not indexed yet${failed === "" ? "" : `. ${failed.slice(0, -1)}`}`,
    fix: { say: baseCommit(dir, base) === null ? `once ${base} has a commit, ${build}` : build },
  });
}

function currentGraphChecks(env: DoctorEnv, projectDir: string, settings: Settings): Finding[] {
  // No lookup can build a graph of a folder that is no repo: init run again names its repos and builds theirs.
  const unnamed = unnamedRepos(projectDir, settings.repos);
  if (unnamed.length > 0) return [finding("code graph", { status: "warn", summary: unnamedSummary("no code graph can be built here", unnamed), details: unnamed, fix: unnamedFix(env) })];
  const repos: { name: string | null; dir: string; base: string | null }[] =
    settings.repos === null
      ? [{ name: null, dir: projectDir, base: settings.base_branch ?? detectBaseBranch(projectDir) }]
      : workingRepos(settings.repos).map((name) => ({ name, dir: repoDirOf(projectDir, name), base: settings.repos![name]!.base_branch ?? null }));
  return repos.flatMap(({ name, dir, base }) => {
    const label = name === null ? "the code graph" : `the code graph of ${name}`;
    if (base === null) return finding("code graph", { status: "ok", summary: `${label}: no base branch to build from` });
    // The refusal carries its own fix. One graph that cannot be used leaves the other repos' lines as they are.
    const unusable = (problem: { message: string }, status: "warn" | "fail" = "fail"): Finding => finding("code graph", { status, summary: withoutKeys(problem.message) });
    const problem = graphProblem(projectDir, name);
    // A newer tmb's graph is nothing broken: it warns.
    if (problem !== null) return unusable(problem, NEWER_GRAPH.test(problem.reason) ? "warn" : "fail");
    const file = graphDbPath(projectDir, name);
    if (!existsSync(file)) return missingGraphFinding(projectDir, { name, dir, base }, label);
    let db: Database | undefined;
    try {
      db = new Database(file, { readonly: true });
      // Doctor never migrates a graph, and a file of another schema may lack a column the layer query
      // names, so its version is checked before any layer is read.
      const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
      if (version < GRAPH_SCHEMA_VERSION) return finding("code graph", { status: "warn", summary: `${label}: built by an older indexer`, fix: { say: LOOKUP_UPDATES } });
      const layer = db.query("SELECT commit_sha, extractor, files, strategy, actionable_note FROM layers WHERE layer = ?").get(BASE_LAYER) as { commit_sha: string; extractor: number; files: number; strategy: string; actionable_note: string | null } | null;
      if (layer === null) return missingGraphFinding(projectDir, { name, dir, base }, label);
      const head = baseCommit(dir, base);
      // A minified bundle and a file over the size limit are skipped by design; a re-index cannot parse them.
      const unparsed = (
        db.query("SELECT path FROM files WHERE layer = ? AND parse_error IS NOT NULL AND parse_error NOT IN (?, ?) ORDER BY path").all(BASE_LAYER, MINIFIED, TOO_LARGE) as { path: string }[]
      ).map((row) => row.path);
      const problems: string[] = [];
      if (head !== null && head !== layer.commit_sha) problems.push(`behind ${base}: indexed at ${layer.commit_sha.slice(0, 12)}, ${base} is at ${head.slice(0, 12)}`);
      if (layer.extractor < EXTRACTOR_VERSION) problems.push("built by an older indexer");
      const newerReplaced = layer.extractor > EXTRACTOR_VERSION && !isLeftToNewerReader(layer);
      if (newerReplaced) problems.push(`built by a newer code-graph than the one ${runsChosenCodeGraph() ? "chosen by name" : "in use"}`);
      // The languages built without their tool, and, as doctor may start processes, what is found now.
      // code-graph's functions read only a database it opened; the schema is current here, so this one migrates nothing.
      const graph = openGraphDbReadOnly(projectDir, name);
      let gaps: LayerGaps;
      let actionable: string | null;
      try {
        const tools = toolRows(baseLanguages(graph), { ...machinePlaces(), searchPath: env.path, stateDir: env.stateDir }, dir);
        gaps = layerGaps(graph, BASE_LAYER, tools);
        // The other parts of the layer's note the user can act on, quoted as written (layers.actionable_note);
        // a part that only informs, such as a language with no language tool, is no problem.
        actionable = otherNote(graph, BASE_LAYER, layer.actionable_note);
      } finally {
        graph.close();
      }
      for (const gap of joinGaps(gaps.counted)) {
        const { said } = gapState(projectDir, name, gap, gaps.newer);
        problems.push(said === "" ? gapText(gap) : `${gapText(gap)}. ${said.slice(0, -1)}`);
      }
      if (actionable !== null) problems.push(`its language tools note "${actionable}"`);
      if (unparsed.length > 0) problems.push(`${unparsed.length} file${unparsed.length === 1 ? "" : "s"} not parsed`);
      // A language with little of the code is listed, and is no problem.
      const information =
        gaps.small.length === 0
          ? []
          : [finding("code graph", { status: "ok", summary: `${label}: for information, under ${TOOL_WARNING_SHARE * 100}% of the code each: ${joinGaps(gaps.small).map(gapText).join("; ")}` })];
      if (problems.length === 0) return [finding("code graph", { status: "ok", summary: `${label} is current with ${base}: ${layer.files} files` }), ...information];
      return [
        finding("code graph", {
          status: "warn",
          summary: `${label}: ${problems.join("; ")}`,
          details: [...new Set(gaps.counted.map((gap) => gap.note).filter((note) => note !== "")), ...unparsed.slice(0, 20)],
          fix: { say: graphFix(env.program.name, projectDir, name, gaps, actionable, unparsed.length > 0, newerReplaced) },
        }),
        ...information,
      ];
    } catch (error) {
      return unusable(graphUnusable(projectDir, name, error));
    } finally {
      db?.close();
    }
  });
}

/** How a failed poll of the remote is fixed, by the reason it kept; most need nothing but time. */
function syncFix(error: string): Finding["fix"] {
  if (error.startsWith("no_client")) return { say: "install GitHub's CLI from https://cli.github.com, then `gh auth login`" };
  if (error.startsWith("no_sign_in")) return { say: "`gh auth login`" };
  return { say: "shown only: the next session start, or the planner's next read of the issues, tries again" };
}

/** How a failed session listener is fixed, by the reason listener.ts kept in its row; it starts again only at a session start, and one still `running` follows its stream again only as it subscribes afresh. */
function listenerFix(error: string, running: boolean): Finding["fix"] {
  // listener.ts keeps no reason code: a missing gh reads "<pull request url>: gh is not installed",
  // so that text, or a no_client reason, is the no_client-like one.
  if (error.startsWith("no_client") || error.includes("gh is not installed")) return syncFix("no_client");
  return { say: running ? "shown only: the listener tries the stream again when it subscribes afresh, after 24 hours, or when a new one starts" : "shown only: the next session start tries again" };
}

/** The poll's rows: every sync_state row but the session listener's, whose times and error are the listener's own. */
const pollRows = (rows: readonly SyncRow[]): SyncRow[] => rows.filter((row) => row.list !== LISTENER_ROW);

/**
 * When the remote was last read whole into the record, from its sync_state rows: the newest `synced_at`, or null when never.
 * The session listener's row is left out: its `synced_at` is when the listener started, not a read.
 */
export function lastSynced(rows: readonly SyncRow[]): string | null {
  return pollRows(rows).map((row) => row.syncedAt).filter((at): at is string => at !== null).sort().at(-1) ?? null;
}

/**
 * Whether each repo's remote is brought into the record (trustmybot/tmb#70). A poll that cannot
 * run is never an error: the record is used as it is, and this says why.
 */
export function remoteSyncCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding[] {
  const OFF = "sync is off: the remote's changes are not brought in";
  if (!reposByValue(settings, syncerRuns).has(true)) return [finding("remote sync", { status: "ok", summary: OFF })];
  const synced = settingsSynced(projectDir, settings);
  const noEffectOf = syncNoEffect(projectDir, settings);
  const repos = settings.repos === null ? [{ label: "the project", name: null, inForce: settings }] : workingRepos(settings.repos).map((name) => ({ label: name, name, inForce: synced(name) }));
  const now = env.now().toISOString();
  return repos.flatMap(({ label, name, inForce }) => {
    if (!syncerRuns(inForce)) return [finding("remote sync", { status: "ok", summary: `${label}: ${OFF}` })];
    const { issueRemote, remote } = listsSource(projectDir, settings, name);
    if (remote === null) return [finding("remote sync", { status: "ok", summary: `${label}: ${issueRemote === null ? "origin" : `issue_remote ${issueRemote}`} names no GitHub repository, so the record is all there is` })];
    const all = store.mirror.syncRows(remote);
    const rows = pollRows(all);
    const listenerRow = all.find((row) => row.list === LISTENER_ROW);
    const listenerError = listenerRow?.lastError ?? null;
    const running = listenerRuns(listenerRow, env.now());
    // A listener is optional and polling carries on without it, so its failure is ok, only named.
    const listener =
      listenerError === null
        ? []
        : [finding("session listener", { status: "ok", summary: `${label}: ${running ? `an event stream of the session listener of ${remote} stopped (${listenerError}); the listener still reads comments, and the issues and pull requests` : `the session listener of ${remote} stopped (${listenerError}); the issues and pull requests`} still come in by polling`, fix: listenerFix(listenerError, running) })];
    // A list turned off is not read again, so its last error says nothing now; the teams of the account have a check of their own, and the search for reviews and the names of the failed tests a finding each: the read ran without them.
    const off: string[] = [TEAMS_ROW, REVIEWED_ROW, FAILURES_ROW, ...LISTS.filter((list) => !listsSynced(inForce, LISTS).includes(list))];
    const error = rows.find((row) => row.lastError !== null && !off.includes(row.list))?.lastError ?? null;
    const synced = lastSynced(rows);
    const wait = rows.map((row) => row.waitUntil).filter((at): at is string => at !== null && at > now).sort().at(-1) ?? null;
    // With no list polled, no row ever says synced.
    const polled = listsSynced(inForce, LISTS).length > 0;
    const last = synced !== null ? `last synced ${synced}` : polled ? "never synced" : "no list is polled";
    const poll = (() => {
      if (error !== null) return finding("remote sync", { status: "warn", summary: `${label}: the last read of ${remote} did not run (${error}); the record is used as it is, ${last}`, fix: syncFix(error) });
      if (wait !== null) return finding("remote sync", { status: "ok", summary: `${label}: ${remote} asked tmb to wait until ${wait}; ${last}` });
      if (synced === null && !polled) return finding("remote sync", { status: "ok", summary: `${label}: ${remote}: the sync setting polls no list` });
      if (synced === null) return finding("remote sync", { status: "ok", summary: `${label}: ${remote} is not synced yet; the next session start brings it in` });
      return finding("remote sync", { status: "ok", summary: `${label}: ${remote} ${last}` });
    })();
    // What the remote only asked to wait for is asked again by itself.
    const refusedOn = (list: string): string | null => rows.find((row) => row.list === list && row.waitUntil === null)?.lastError ?? null;
    const search = refusedOn(REVIEWED_ROW);
    const reviews = search === null ? [] : [finding("remote sync", { status: "warn", summary: `${label}: the search of ${remote} for the pull requests the account reviewed was refused (${search}); the rest of the sync goes on`, fix: { say: "check the logins in the account setting: a search refused for a login GitHub does not know is made again once account changes, or at the weekly whole read, and any other at the next poll" } })];
    // The names are read only while pull requests are.
    const unread = listsSynced(inForce, LISTS).includes("pull_requests") ? refusedOn(FAILURES_ROW) : null;
    const names = unread === null ? [] : [finding("remote sync", { status: "warn", summary: `${label}: only the names of the failed tests of ${remote} could not be read (${unread}); the rest of the sync goes on`, fix: saysUpdateGh(unread) ? { say: "update gh: https://cli.github.com" } : syncFix(unread) })];
    const without = settings.repos === null ? null : noEffectOf(label);
    // The workspace's sync not applying to one repo is no mistake to mend, so only a repo's own is a warning.
    const noEffect = without === null ? [] : [finding("remote sync", { status: without.own ? "warn" : "ok", summary: without.line, ...(without.own ? { fix: { say: `ask the planner to set what is read in the sync of the repo ${without.decider}, or to take it out of the repo ${label}'s; direction and push there still count` } } : {}) })];
    return [poll, ...reviews, ...names, ...noEffect, ...listener];
  });
}
