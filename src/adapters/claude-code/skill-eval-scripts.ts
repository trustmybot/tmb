// The bash scripts a skill_eval run is made of: one builds the copy of the project every case shares, once per
// run; a case's scaffold copies that one into the case's own folder and sets tmb up there; and the run itself
// evaluates each case in both arms, then deletes the shared copy.
import { readFileSync } from "node:fs";
import path from "node:path";
import { configFileContents, configFilePath, DEFAULT_HOST_ROLE, PROJECT_DIR_NAME, type RepoPolicies, workingRepos } from "../../engine/index.ts";
import { FILES, HOST_ID, SKILL_EVAL } from "./host.ts";

/** The project settings a case's scaffold writes into its copy's config file. */
type ProjectSettings = { baseBranch: string; checks: readonly string[] };

/** A workspace's settings a case's scaffold writes: no base branch of its own, its repos as recorded instead. */
type WorkspaceSettings = { checks: readonly string[] | null; repos: RepoPolicies };

export type EvalSettings = ProjectSettings | WorkspaceSettings;

/** The largest file copied from a workspace root that git does not track: 1 MB. */
const MAX_ROOT_FILE_BYTES = 1024 * 1024;

/**
 * Names under a workspace root that are never copied, wherever they are: git's own, installed
 * dependencies, tmb's records, and env files that hold secrets.
 */
const NEVER_COPIED = [".git", "node_modules", PROJECT_DIR_NAME, ".env", ".env.*"] as const;

/** Paths in a .claude folder never copied at any depth, also inside a folder HOST_FOLDER_ENTRIES copies: the user's local settings, hooks and worktrees. */
const NEVER_COPIED_CLAUDE = [path.basename(FILES.settings), "hooks", "worktrees"] as const;

/** What a project gives each host in a folder of the same name. */
const COMMON_ENTRIES = [path.basename(FILES.skillsDir), path.basename(FILES.agentsDir), "commands", "rules", "output-styles"] as const;

/**
 * All that is copied of a host's own folder, at any depth of a workspace root: what a project gives the host.
 * Anything else there is state a host or a tool keeps, such as caches, sessions, databases and logs.
 */
const HOST_FOLDER_ENTRIES: Readonly<Record<string, readonly string[]>> = {
  ".claude": [...COMMON_ENTRIES, "settings.json", "CLAUDE.md"],
  ".codex": [...COMMON_ENTRIES, "prompts", "config.toml", "AGENTS.md", "AGENTS.override.md"],
  ".agents": [...COMMON_ENTRIES, "workflows", "settings.json", "AGENTS.md"],
  ".gemini": [...COMMON_ENTRIES, "settings.json", "GEMINI.md"],
};

/** The line that ends the config file's text in a scaffold script. */
const CONFIG_END = "TMB_CONFIG_END";

/** The line that ends the sanitized .mcp.json's text in a copy script. */
const MCP_JSON_END = "TMB_MCP_JSON_END";

/** git's arguments for the commit of a tree the copy extracted, so tmb init finds a repo with its base branch. */
const COPY_COMMIT = "-c user.name=tmb -c user.email=tmb@localhost commit -q --allow-empty -m 'tmb skill eval scaffold'";

function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

const shellWords = (words: readonly string[]): string => words.map(shellQuote).join(" ");

/** A path as a `find -path` pattern that matches it alone: its glob characters escaped. */
function literalFindPath(file: string): string {
  return file.replace(/[*?[\]\\]/g, "\\$&");
}

/** The `find` test for what is never copied from the root of a workspace with these repos, on paths that start with `./`. */
function neverCopiedTest(repos: RepoPolicies): string {
  const itselfAndBelow = (pattern: string) => [pattern, `${pattern}/*`].map((one) => `-path ${shellQuote(one)}`);
  const hostState = Object.entries(HOST_FOLDER_ENTRIES).map(([folder, entries]) => {
    const kept = entries.flatMap((entry) => itselfAndBelow(`*/${folder}/${entry}`)).map((test) => `! ${test}`);
    return `\\( -path ${shellQuote(`*/${folder}/*`)} ${kept.join(" ")} \\)`;
  });
  const tests = [
    // Repo names are matched as literal paths, never as globs.
    ...[FILES.mcpJson, ...Object.keys(repos)].flatMap((name) => itselfAndBelow(literalFindPath(`./${name}`))),
    ...NEVER_COPIED.flatMap((name) => itselfAndBelow(`*/${name}`)),
    ...NEVER_COPIED_CLAUDE.flatMap((name) => itselfAndBelow(`*/.claude/${name}`)),
    ...hostState,
  ];
  return `\\( ${tests.join(" -o ")} \\)`;
}

/** Prints, of the files it is given, those git would call text, each ended by a NUL byte: links and empty files too, which grep matches nothing in. */
const TEXT_FILES = [
  "filled=()",
  'for file in "$@"; do if [ -L "$file" ] || [ ! -s "$file" ]; then printf \'%s\\0\' "$file"; else filled+=("$file"); fi; done',
  // grep exits 1 when every file is binary.
  '[ ${#filled[@]} -eq 0 ] || LC_ALL=C grep -lI --null -e "" "${filled[@]}" || [ $? -eq 1 ]',
].join("\n");

/**
 * The root's .mcp.json with every server entry's env and headers removed, so no token reaches the
 * copy; null when it is missing or not valid JSON, so the copy goes without it.
 */
function mcpJsonWithoutSecrets(projectDir: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path.join(projectDir, FILES.mcpJson), "utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const file = parsed as Record<string, unknown>;
  const servers = file.mcpServers;
  if (typeof servers === "object" && servers !== null && !Array.isArray(servers)) {
    const kept: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(servers)) {
      if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
        const { env: _env, headers: _headers, ...rest } = entry as Record<string, unknown>;
        kept[name] = rest;
      } else {
        kept[name] = entry;
      }
    }
    file.mcpServers = kept;
  }
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The lines that copy a repo's base-branch tree into `folder`, as a fresh repo with that tree committed. */
function repoLines(repoDir: string, baseBranch: string, folder: string): string[] {
  const to = shellQuote(folder);
  const base = shellQuote(baseBranch);
  return [
    `mkdir -p ${to}`,
    `git -C ${shellQuote(repoDir)} archive --format=tar ${base} | tar -xf - -C ${to}`,
    `git -C ${to} init -q -b ${base}`,
    `git -C ${to} add -A`,
    `git -C ${to} ${COPY_COMMIT}`,
  ];
}

/** The lines that copy a workspace root's own files: those git tracks there, as they are on disk, or, where it tracks none, the text files up to MAX_ROOT_FILE_BYTES. */
function rootLines(projectDir: string, repos: RepoPolicies): string[] {
  const root = shellQuote(projectDir);
  const list = shellQuote(path.join("..", SKILL_EVAL.copyList));
  const never = neverCopiedTest(repos);
  // -prune keeps find off the content of a tracked folder, which is a submodule.
  const trackedFiles = `[ $# -eq 0 ] || find "$@" -prune ! -type d ! ${never} -print0`;
  const mcpJson = mcpJsonWithoutSecrets(projectDir);
  return [
    "mcp_json=yes",
    `if [ -n "$(git -C ${root} ls-files 2>/dev/null | head -n 1)" ]; then`,
    `  git -C ${root} ls-files --error-unmatch -- ${FILES.mcpJson} >/dev/null 2>&1 || mcp_json=no`,
    "  # A tracked file deleted on disk is left out.",
    `  (cd ${root} && git ls-files -z | while IFS= read -r -d '' file; do if [ -e "./$file" ] || [ -L "./$file" ]; then printf './%s\\0' "$file"; fi; done | xargs -0 bash -c ${shellQuote(trackedFiles)} bash) > ${list}`,
    "else",
    `  (cd ${root} && find . ${never} -prune -o \\( -type l -o -type f -size -${MAX_ROOT_FILE_BYTES + 1}c \\) -print0 | xargs -0 bash -c ${shellQuote(TEXT_FILES)} bash) > ${list}`,
    "fi",
    `if [ -s ${list} ]; then (cd ${root} && tar --null --no-recursion -T - -cf -) < ${list} | tar -xf -; fi`,
    ...(mcpJson === null ? [] : [`if [ "$mcp_json" = yes ]; then cat > ${shellQuote(`./${FILES.mcpJson}`)} <<'${MCP_JSON_END}'`, `${mcpJson}${MCP_JSON_END}`, "fi"]),
  ];
}

/**
 * The script that builds, in the folder it runs in, the copy every case of a run shares: a project's
 * base-branch tree, or a workspace root's own files and each managed repo's base-branch tree, every tree
 * committed in a fresh repo.
 */
export function copyScript(projectDir: string, settings: EvalSettings): string {
  const lines = ["#!/usr/bin/env bash", "# Written by tmb skill_eval: builds the copy of the project that every case of the run copies from.", "set -eu", "set -o pipefail"];
  if ("repos" in settings) {
    lines.push(...rootLines(projectDir, settings.repos));
    // The ./ prefix keeps a name starting with - from being read as an option.
    for (const name of workingRepos(settings.repos)) lines.push(...repoLines(path.join(projectDir, ...name.split("/")), settings.repos[name]!.base_branch!, `./${name}`));
  } else {
    lines.push(...repoLines(projectDir, settings.baseBranch, "."));
  }
  return `${lines.join("\n")}\n`;
}

/** The copy's whole config file, written by the engine's own writer: the host and its role as init records them, and the project's settings. */
function configText(settings: EvalSettings): string {
  const hostRoles = { [HOST_ID]: DEFAULT_HOST_ROLE };
  if (!("repos" in settings)) return configFileContents({ host_roles: hostRoles, base_branch: settings.baseBranch, checks: [...settings.checks] });
  return configFileContents({ host_roles: hostRoles, ...(settings.checks !== null && settings.checks.length > 0 ? { checks: [...settings.checks] } : {}), repos: settings.repos });
}

/**
 * The script each case's scaffold runs in the case's own folder: the run's shared copy, tmb init, the
 * project's settings, then the case's own scaffold. The files are cloned where the file system can, so
 * they take no space until the case changes them, and never linked, so the shared copy stays as it is.
 */
export function scaffoldScript(copyDir: string, tmbCommand: readonly string[], settings: EvalSettings, ownScript: string | null): string {
  const lines = [
    "#!/usr/bin/env bash",
    "# Written by tmb skill_eval: copies the run's shared copy of the project here and sets tmb up in it with the project's settings, then runs the case's own scaffold.",
    "set -eu",
    'here="$(cd "$(dirname "$0")" && pwd)"',
    `copy=${shellQuote(`${copyDir}/.`)}`,
    'case "$(uname)" in Darwin) clone=-c ;; Linux) clone=--reflink=auto ;; *) clone= ;; esac',
    '{ [ -n "$clone" ] && cp -RPp "$clone" "$copy" . 2>/dev/null; } || cp -RPpf "$copy" .',
    // A throwaway Claude Code config: the user's own must not keep an entry for a folder that goes away.
    'claude_config="$(mktemp -d "${TMPDIR:-/tmp}/tmb-claude.XXXXXX")"',
    `trap 'rm -rf "$claude_config"' EXIT`,
    `CLAUDE_CONFIG_DIR="$claude_config" ${shellWords(tmbCommand)} init --host ${shellQuote(HOST_ID)}`,
    `mkdir -p ${shellQuote(PROJECT_DIR_NAME)}`,
    `cat > ${shellQuote(configFilePath(PROJECT_DIR_NAME))} <<'${CONFIG_END}'`,
    `${configText(settings)}${CONFIG_END}`,
  ];
  if (ownScript !== null) lines.push(path.isAbsolute(ownScript) ? `bash ${shellQuote(ownScript)}` : `bash "$here"/${shellQuote(ownScript)}`);
  return `${lines.join("\n")}\n`;
}

/** One case's evaluation in one arm: the folder of its files, from the run's folder, and the command. */
export type CaseCommand = { folder: string; command: readonly string[] };

/**
 * The script of a whole run, started in the run's folder: builds the shared copy, then evaluates the arms
 * beside each other, each one case at a time, keeping every command's output and exit status in its folder.
 * However it ends, it deletes the shared copy and only then writes the file that says the run ended.
 */
export function runScript(arms: readonly (readonly CaseCommand[])[]): string {
  const { copyDir, copyList, copyScript: script, copyLog, copyExit, endedFile, caseFiles } = SKILL_EVAL;
  const lines = [
    "#!/usr/bin/env bash",
    "# Written by tmb skill_eval: builds the run's shared copy of the project, evaluates each case with and without the skill, then deletes the copy.",
    "set -u",
    `trap 'rm -rf ${copyDir} ${copyList}; echo ended > ${endedFile}' EXIT`,
    // Stopped by a signal, it stops the evaluations too: they are in its process group.
    `trap 'trap "" TERM; kill -TERM 0; wait; exit 1' HUP INT TERM`,
    `{ mkdir -m 700 ${copyDir} && (cd ${copyDir} && exec bash ../${script}); } > ${copyLog} 2>&1`,
    "status=$?",
    `echo "$status" > ${copyExit}`,
    '[ "$status" -eq 0 ] || exit 1',
    "evaluate() {",
    '  local folder="$1"',
    "  shift",
    '  mkdir -p "$folder"',
    `  "$@" > "$folder/${caseFiles.stdout}" 2> "$folder/${caseFiles.stderr}" < /dev/null`,
    `  echo $? > "$folder/${caseFiles.exit}"`,
    "}",
  ];
  for (const cases of arms) lines.push("(", ...cases.map(({ folder, command }) => `  evaluate ${shellQuote(folder)} ${shellWords(command)}`), ") &");
  lines.push("wait");
  return `${lines.join("\n")}\n`;
}
