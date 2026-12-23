// The repos and the fake host of a workspace test: the engine's (unit/engine/workspace) and init's.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../src/adapters/index.ts";
import { openProjectStore, TMB_EVENT_TYPES } from "../../src/engine/index.ts";
import { git } from "./git.ts";

/** A repo in the workspace on `base`, with a bare origin that holds it and names it as its default. */
export function makeWorkspaceRepo(scratch: string, workspace: string, name: string, base: string): string {
  const dir = path.join(workspace, name);
  const origin = path.join(scratch, `${name.replace(/\//g, "-")}-origin.git`);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", base);
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(path.join(dir, "README.md"), `${name}\n`);
  writeFileSync(path.join(dir, "main.ts"), `export function hello${name.replace(/\W/g, "")}() {}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", `first in ${name}`);
  git(scratch, "init", "-q", "--bare", "-b", base, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", base);
  git(dir, "remote", "set-head", "origin", base);
  return dir;
}

/** A host adapter whose setup only creates the record, as every real one does first. */
export const HOST: HostAdapter = {
  id: "a",
  name: "Host A",
  command: "host-a",
  reconnectToolServer: "restart Host A",
  limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
  detect: () => ({ installed: true }),
  setup(projectDir) {
    const opened = openProjectStore(projectDir, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    return ["wired a"];
  },
  remove: () => [],
  answerHook: () => "",
};
