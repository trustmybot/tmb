// The repos and the fake host of a workspace test: the engine's (unit/engine/workspace) and init's.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { HostAdapter } from "../../src/adapters/index.ts";
import { openProjectStore, TMB_EVENT_TYPES } from "../../src/engine/index.ts";
import { git } from "./git.ts";
import { madeOnce } from "./made-once.ts";
import { commitFiles, OWN_IDENTITY } from "./project.ts";

const workspaceRepoFiles = (name: string) => ({ "README.md": `${name}\n`, "main.ts": `export function hello${name.replace(/\W/g, "")}() {}\n` });

/** A repo in the workspace on `base`, with a bare origin that holds it and names it as its default. */
export function makeWorkspaceRepo(scratch: string, workspace: string, name: string, base: string, files: Record<string, string> = workspaceRepoFiles(name)): string {
  const dir = path.join(workspace, name);
  const origin = path.join(scratch, `${name.replace(/\//g, "-")}-origin.git`);
  const made = madeOnce(JSON.stringify(["workspace repo", name, base, files]), (folder) => {
    const repo = path.join(folder, "repo");
    const bare = path.join(folder, "origin.git");
    mkdirSync(repo);
    git(repo, "init", "-q", "-b", base);
    for (const [key, value] of Object.entries(OWN_IDENTITY)) git(repo, "config", key, value);
    commitFiles(repo, files, `first in ${name}`);
    git(folder, "init", "-q", "--bare", "-b", base, bare);
    git(repo, "remote", "add", "origin", bare);
    git(repo, "push", "-q", "origin", base);
    git(repo, "remote", "set-head", "origin", base);
    return { bare };
  });
  cpSync(path.join(made.folder, "repo"), dir, { recursive: true });
  cpSync(path.join(made.folder, "origin.git"), origin, { recursive: true });
  // The remote's URL is the one absolute path the repo holds; it names this copy's origin.
  const config = path.join(dir, ".git", "config");
  writeFileSync(config, readFileSync(config, "utf8").replace(made.value.bare, origin));
  return dir;
}

/** A host adapter whose setup only creates the record, as every real one does first. */
export const HOST: HostAdapter = {
  id: "a",
  name: "Host A",
  command: "host-a",
  restartHost: "restart Host A",
  reloadTools: "A new session",
  limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
  detect: () => ({ installed: true }),
  setup(projectDir) {
    const opened = openProjectStore(projectDir, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    return ["wired a"];
  },
  remove: () => [],
  roleCommand: (role, startLine) => ({ argv: ["host-a", role.name, startLine] }),
  runReader: () => { throw new Error("this host runs no role in this test"); },
  answerHook: () => "",
};
