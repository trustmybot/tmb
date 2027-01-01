// What git runs in place of a repo's own pre-push hook when the chain's git pushes (pushes.ts). It runs
// that hook as git would, with the same arguments, ref lines, environment, output and exit code, and
// notes the call in one line. It changes nothing a push does, so a push around the hook stays one.
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { accessSync, appendFileSync, constants, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { pushActorFrom } from "../../src/engine/gates/push-actor.ts";
import { sessionOfActor } from "../../src/engine/record/index.ts";
import type { ObserverConfig, PushNote } from "./pushes.ts";

const [configText, ...hookArgs] = process.argv.slice(2);
const config = JSON.parse(configText!) as ObserverConfig;
const refLines = readFileSync(0);

const env = { ...process.env };
// The one setting the chain's git added to find this program; the hook sees only what the pusher set.
const settings = (env.GIT_CONFIG_PARAMETERS ?? "").replace(`'core.hooksPath'='${config.hooksDir}'`, "").replace("  ", " ").trim();
if (settings === "") delete env.GIT_CONFIG_PARAMETERS;
else env.GIT_CONFIG_PARAMETERS = settings;

const git = (...args: string[]): string => spawnSync(config.git, ["rev-parse", ...args], { env, encoding: "utf8" }).stdout.trim();
const hook = path.resolve(git("--git-path", "hooks/pre-push"));
// Run as its own hook it would start itself without end.
if (path.dirname(hook) === config.hooksDir) throw new Error(`the chain's push observer found itself as the repo's pre-push hook ${hook}`);
// A linked worktree, a task's among them, belongs to the repo its common git folder is in. git may name it by another path than the world does.
const repo = path.relative(realpathSync(config.project), path.dirname(realpathSync(git("--path-format=absolute", "--git-common-dir"))));

const at = new Date().toISOString();
// git runs no hook that is missing or not executable, and lets the push go.
const exit = isExecutable(hook) ? (spawnSync(hook, hookArgs, { env, input: refLines, stdio: ["pipe", "inherit", "inherit"] }).status ?? 1) : 0;
const allowed = allowedSince(at);
const note: PushNote = {
  at,
  repo,
  refs: refLines.toString("utf8"),
  pusher: env[config.pusherVariable] ?? null,
  answer: exit !== 0 ? "deny" : allowed.some(({ own }) => own) ? "allow" : "none",
  recordedAs: allowed.map(({ role }) => role),
};
appendFileSync(config.notes, `${JSON.stringify(note)}\n`);
process.exit(exit);

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The pushers whose push the gate allowed since `start`, by role, null for the user; `own` when role and session are those of this push's
 * pusher, so that a hook that ended well without asking the gate takes no answer of another pusher. The record keeps one row per pusher,
 * which names neither the repo nor the refs: two pushes of one pusher at the same time cannot be told apart, nor can those of two agents
 * of one role whose sessions the record does not hold.
 */
function allowedSince(start: string): { role: string | null; own: boolean }[] {
  try {
    const db = new Database(config.record, { readonly: true });
    try {
      const pusher = pushActorFrom({ [config.pusherVariable]: env[config.pusherVariable] });
      const role = pusher.kind === "agent" ? pusher.role : null;
      // The gate names no session that the record does not hold.
      const session = (db.query("SELECT id FROM sessions WHERE id = ?").get(sessionOfActor(pusher)) as { id: string } | null)?.id ?? null;
      const rows = db.query("SELECT role, session_id AS session FROM allowed_gate_calls WHERE type = 'before-push' AND last_at >= ?").all(start) as { role: string | null; session: string | null }[];
      return rows.map((row) => ({ role: row.role, own: row.role === role && row.session === session }));
    } finally {
      db.close();
    }
  } catch {
    // No record, or none that can be read: nothing shows that the gate allowed the push, and the chain reports it.
    return [];
  }
}
