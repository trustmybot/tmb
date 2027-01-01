// The chain's own observation of the push gate. The record keeps no allowed push but the newest of each
// pusher, so the chain notes each one itself. git runs the gate from a repo's pre-push hook; the chain's
// git, first on its PATH, runs every `git push` with push-observer.ts in front of that hook.
//
// The observer stands before the hook and not before the program: the hooks, the host files and an update
// all name the program by the path of the running binary, so a wrapper there would be passed by, and
// tmb rewrites a hook file that is not as it wrote it. No other git command sees the observer, so tmb
// finds, writes and checks the hooks where they are. A push that runs no hook, by --no-verify or a
// core.hooksPath of its own, and one by another git than the chain's, leaves no note and is a hole.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parsePushRefs, type PushRef } from "../../src/engine/hooks/push-gate.ts";
import { PUSH_ACTOR_ENV, pushActorFrom } from "../../src/engine/gates/push-actor.ts";
import type { World } from "./world.ts";

/** What the observer needs to know of the world it runs in. */
export type ObserverConfig = { git: string; hooksDir: string; project: string; record: string; notes: string; pusherVariable: string };

/** One call of a repo's pre-push hook. */
export type PushNote = {
  at: string;
  /** The repo's folder in the project. */
  repo: string;
  /** The ref lines git gave on standard input. */
  refs: string;
  /** The pusher named in the environment, as the gate was told; null when none was, as for the user. */
  pusher: string | null;
  /** `none`: the hook let the push go, and the gate did not answer. */
  answer: "allow" | "deny" | "none";
  /** The role of each pusher whose push the gate allowed meanwhile, as it recorded them; null for the user. */
  recordedAs: (string | null)[];
};

/** The notes stay beside the bare remotes, so a saved state holds them with the changes they explain. */
const notesFile = (world: World): string => path.join(world.remotes, "pushes.jsonl");

const quoted = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`;

/** Puts the chain's git in its tool folder: the real one at `git`, with the observer in front of the pre-push hook of a push. */
export function installPushObserver(world: World, git: string): void {
  const hooksDir = path.join(world.bin, "push-hooks");
  mkdirSync(hooksDir, { recursive: true });
  const config: ObserverConfig = { git, hooksDir, project: world.project, record: path.join(world.project, ".tmb", "trajectory.db"), notes: notesFile(world), pusherVariable: PUSH_ACTOR_ENV };
  // bun would take a .env and a bunfig.toml from the repo the hook runs in.
  const noSettings = path.join(hooksDir, "bunfig.toml");
  writeFileSync(noSettings, "");
  const observer = [process.execPath, `--config=${noSettings}`, "--no-env-file", path.join(import.meta.dir, "push-observer.ts"), JSON.stringify(config)].map(quoted).join(" ");
  writeFileSync(path.join(hooksDir, "pre-push"), `#!/bin/sh\nexec ${observer} "$@"\n`, { mode: 0o755 });
  const program = path.join(world.bin, "git");
  // A work folder of an older chain holds a link here, and a write through it would replace the machine's git.
  rmSync(program, { force: true });
  writeFileSync(
    program,
    `#!/bin/sh
# git's own options come before its command; some take the next word as their value.
value=
for word in "$@"; do
  if [ -n "$value" ]; then value=; continue; fi
  case "$word" in
    -C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env|--attr-source) value=1 ;;
    -*) ;;
    push) exec ${quoted(git)} -c ${quoted(`core.hooksPath=${hooksDir}`)} "$@" ;;
    *) break ;;
  esac
done
exec ${quoted(git)} "$@"
`,
    { mode: 0o755 },
  );
}

/** Every push the observer noted, oldest first. */
export function pushNotes(world: World): PushNote[] {
  const file = notesFile(world);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as PushNote);
}

/** The refs of a noted push. */
export const refsOf = (note: PushNote): PushRef[] => parsePushRefs(note.refs) ?? [];

/** Whether the gate was told that an agent pushes, and recorded no push of the user's meanwhile. */
export const isAgentPush = (note: PushNote): boolean => pushActorFrom({ [PUSH_ACTOR_ENV]: note.pusher ?? undefined }).kind === "agent" && note.recordedAs.every((role) => role !== null);
