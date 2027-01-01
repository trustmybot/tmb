// The one line a planner's session start says of doctor (trustmybot/tmb#160), and the count it comes from:
// the quick checks are run after a start, by `tmb init`, by `tmb update` or by `tmb doctor`, never by the start that says the line.
import { Database } from "bun:sqlite";
import { type CreatedRoles, createdRoles, openProjectStore, projectDbPath, projectRootOf, readSettings, SCHEMA_VERSION, type StartChecksState, Store, unnamedRepos } from "../../../engine/index.ts";
import { failedBotobUpdateFinding } from "./botob-checks.ts";
import { refusedCodeGraphFinding, refusedCodeGraphLine } from "./code-graph-command-check.ts";
import { UNFINISHED_CHECK } from "./project.ts";
import { configKeysLine } from "./retired-keys-check.ts";
import { runChecks } from "./run-checks.ts";
import { unfinishedCheck } from "./state-checks.ts";
import { type DoctorEnv, type Finding, SLOW_CHECKS } from "./types.ts";
import { failingUpdatesLine } from "./update-checks.ts";

/** The sessions the count of a session start leaves out: the one that started, and those since `startedAt`. */
type JustStarted = { startingSession?: string | null; startedAt?: string | null };

/**
 * What the quick checks find that needs a look. GitHub is not asked: they use git alone
 * (trustmybot/tmb#257). Unfinished work leaves out the sessions that just started (trustmybot/tmb#644) and
 * the slow runs, which are alive.
 */
function quickFindings(env: DoctorEnv, justStarted: JustStarted): Finding[] {
  const { mergedPulls: _asked, ...quick } = env;
  const unfinished = fromRecord<Finding[]>(env, [], (store) => [unfinishedCheck(env, projectRootOf(env.cwd), store, { ...justStarted, slowRuns: false })]);
  // The check of the code-graph command is skipped here, as a start puts a missing one back; a refusal stays.
  // BoToB's check is skipped, as it runs the shared program; a failed install or update stays.
  return [...runChecks(quick, new Set([...SLOW_CHECKS, UNFINISHED_CHECK])), ...unfinished, ...refusedCodeGraphFinding(env), ...failedBotobUpdateFinding(env)].filter((finding) => finding.status !== "ok");
}

/**
 * Runs the quick checks, keeps how many things they found, and when, for the next session starts
 * to say, and returns them. A record at another shape than this tmb's keeps no count. Never throws.
 */
export function keepStartChecks(env: DoctorEnv, justStarted: JustStarted = {}): Finding[] {
  try {
    const keeps = fromRecord(env, false, () => true);
    const findings = quickFindings(env, justStarted);
    if (keeps) keepCount(env, findings.filter(({ saidAtStart }) => saidAtStart !== true).length);
    return findings;
  } catch {
    return [];
  }
}

function keepCount(env: DoctorEnv, things: number): void {
  try {
    const opened = openProjectStore(projectRootOf(env.cwd), { create: false });
    if (!opened.ok) return;
    try {
      opened.store.startChecks.setState({ found: { at: env.now().toISOString(), things } });
    } finally {
      opened.store.close();
    }
  } catch {
    // The count is an extra: the last one stays, with its own time.
  }
}

/**
 * The line a planner's session start shows: at most one, "N things need a look", so its context
 * stays small, from the last run of the quick checks, with its time; the start runs none itself. A push
 * gate that is off, old and unknown keys of the config file, updates that failed for a day, and a newer code-graph this tmb refused, are cheap to
 * read, so they are read now and said in words first. Null when there is nothing to say. Never throws.
 */
export function sessionStartLine(env: DoctorEnv): string | null {
  try {
    const { unnamed, found } = fromRecord(env, { unnamed: 0, found: null as StartChecksState["found"] }, (store) => ({
      unnamed: unnamedRepos(projectRootOf(env.cwd), readSettings(store).repos).length,
      found: store.startChecks.state().found,
    }));
    const said = [
      // The gate being off is said in words, not only counted: the Human may think the project is guarded (trustmybot/tmb#258).
      unnamed > 0 ? `the push gate is off: the record names none of the ${unnamed === 1 ? "repo" : `${unnamed} repos`} in this folder` : null,
      configKeysLine(projectRootOf(env.cwd), env.program.name, fromRecord<CreatedRoles>(env, null, createdRoles)),
      failingUpdatesLine(env),
      refusedCodeGraphLine(env),
      found === null || found.things === 0 ? null : `${found.things === 1 ? "1 thing needs" : `${found.things} things need`} a look: \`${env.program.name} doctor\` (checked ${found.at})`,
    ].filter((part) => part !== null);
    return said.length === 0 ? null : said.join("; ");
  } catch {
    return null;
  }
}

/** What `read` makes of the project's record, read only; `none` when the record cannot be read at this shape. */
function fromRecord<T>(env: DoctorEnv, none: T, read: (store: Store) => T): T {
  const projectDir = projectRootOf(env.cwd);
  let db: Database;
  try {
    db = new Database(projectDbPath(projectDir), { readonly: true });
  } catch {
    return none;
  }
  try {
    const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version !== SCHEMA_VERSION) return none;
    return read(new Store(db));
  } catch {
    return none;
  } finally {
    db.close();
  }
}
