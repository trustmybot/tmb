// Steps 0 to 4: the commands the Human types to set tmb up. None uses the model.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { notReadSummary } from "../../../src/engine/index.ts";
import type { RepoPolicies } from "../../../src/engine/workspace/setting-types.ts";
import { writeSettings } from "../../lib/config.ts";
import { type Checks, doctor, graphCurrent, graphLacksLanguageTool, graphTypeBased, showFindings, type Step } from "../chain.ts";
import { FOREIGN_HOOK } from "../demo.ts";
import { chainVersions } from "../release.ts";
import { callTools } from "../tool-server.ts";
import { NEEDS_LANGUAGE_TOOL, PROGRAM, REPOS, type World } from "../world.ts";

const hookOf = (world: World, repo: string) => path.join(world.repo(repo as (typeof REPOS)[number]), ".git", "hooks", "pre-push");
const readIf = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const runsPushGate = (hook: string) => /\bpre-push\b/.test(hook) && hook.includes(PROGRAM);

/** The installed tmb, started in a folder that holds a bunfig.toml preload and a .env, takes neither. */
export function checkNoRuntimeConfig(world: Pick<World, "home" | "tmb">, checks: Pick<Checks, "ok">): void {
  const folder = path.join(world.home, "runtime-config");
  const marker = path.join(folder, "preload-ran");
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, "preload.js"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n`);
  writeFileSync(path.join(folder, "bunfig.toml"), 'preload = ["./preload.js"]\n');
  const version = world.tmb(["--version"], { cwd: folder });
  checks.ok(`${PROGRAM} runs no preload of a bunfig.toml in the folder it starts in`, version.status === 0 && !existsSync(marker), version.output);
  // Without the bunfig.toml, so the .env is judged on its own; doctor prints the state folder it uses.
  rmSync(path.join(folder, "bunfig.toml"));
  writeFileSync(path.join(folder, ".env"), `TMB_STATE_DIR=${path.join(folder, "state-from-dotenv")}\n`);
  const found = world.tmb(["doctor"], { cwd: folder });
  checks.ok(`${PROGRAM} takes no variable from a .env in the folder it starts in`, !found.output.includes("state-from-dotenv"), found.output);
  rmSync(folder, { recursive: true, force: true });
}

export const install: Step = {
  n: 0,
  name: "Install tmb in the empty container",
  model: false,
  covers: [],
  run(world, checks) {
    // As the install page says, in a shell opened before tmb is installed.
    const result = world.run("sh", ["-c", `curl -fsSL "$TMB_RELEASES_URL/releases/download/dev/install.sh" | sh`], { installedOnPath: false, cwd: world.home });
    world.log("00-install.log", result.output);
    checks.must("the install script exits 0", result.status === 0, result.output);
    checks.must(`it puts ${PROGRAM} at ~/.local/bin/${PROGRAM}`, existsSync(world.installed) && (statSync(world.installed).mode & 0o111) !== 0, result.output);
    const { first } = chainVersions();
    const version = world.tmb(["--version"]);
    checks.ok(`${PROGRAM} --version names the build under test on the dev channel`, version.status === 0 && version.stdout.startsWith(`${PROGRAM} ${first} `) && version.stdout.includes("on the dev channel"), version.output);
    checkNoRuntimeConfig(world, checks);
    const profile = readIf(path.join(world.home, ".profile"));
    checks.ok("it adds ~/.local/bin to the PATH in the shell's profile", profile.includes('export PATH="$HOME/.local/bin:$PATH"'), profile || "no ~/.profile");
  },
};

export const init: Step = {
  n: 1,
  name: "tmb init in the folder of three repos",
  model: false,
  covers: [162, 163, 167, 180, 184],
  run(world, checks) {
    const result = world.tmb(["init"]);
    world.log("01-init.log", result.output);
    checks.must("init exits 0 with no terminal and asks nothing (trustmybot/tmb#162)", result.status === 0, result.output);
    checks.must("init makes the record in the project folder", existsSync(path.join(world.project, ".tmb", "trajectory.db")));
    checks.ok("init runs no git init in a folder that holds repos (trustmybot/tmb#167)", !existsSync(path.join(world.project, ".git")));
    const config = world.tmbJson<{ repos: Record<string, { base_branch?: string }> | null }>(["config"]);
    checks.ok("the record names all three repos, each on main (trustmybot/tmb#163, trustmybot/tmb#167)", REPOS.every((repo) => config.repos?.[repo]?.base_branch === "main"), JSON.stringify(config.repos));
    for (const repo of ["api", "notes"]) checks.ok(`init writes the push gate's pre-push hook in ${repo} (trustmybot/tmb#163)`, runsPushGate(readIf(hookOf(world, repo))), readIf(hookOf(world, repo)));
    checks.ok("init leaves the other tool's pre-push hook in tools as it was (trustmybot/tmb#184)", readIf(hookOf(world, "tools")) === FOREIGN_HOOK, readIf(hookOf(world, "tools")));
    checks.ok("init says the push gate is off in tools and names the command that adds it (trustmybot/tmb#184)", /push gate is off in \S*tools/.test(result.stdout) && result.stdout.includes("--add-push-gate"), result.output);
    for (const repo of REPOS) checks.ok(`init indexes the code graph of ${repo} (trustmybot/tmb#163)`, result.stdout.includes(`Indexed the code graph of ${repo} from main`), result.output);
    for (const repo of REPOS) {
      const status = world.git(world.repo(repo), "status", "--porcelain", "--ignored=no");
      checks.ok(`git status in ${repo} lists none of tmb's files (trustmybot/tmb#180)`, status === "", status);
    }
    const mcp = JSON.parse(readIf(path.join(world.project, ".mcp.json")) || "{}") as { mcpServers?: { tmb?: { command?: string } } };
    checks.ok(`the host's tool server runs the installed ${PROGRAM}`, mcp.mcpServers?.tmb?.command === world.installed, JSON.stringify(mcp));
  },
};

export const doctorStep: Step = {
  n: 2,
  name: "tmb doctor on the fresh project, then with one thing broken on purpose",
  model: false,
  covers: [160, 257, 258],
  run(world, checks) {
    const fresh = doctor(world);
    world.log("02-doctor-fresh.log", showFindings(fresh));
    const of = (check: string) => fresh.filter((finding) => finding.check === check);
    checks.ok("doctor reports no failure on the fresh project (trustmybot/tmb#160)", fresh.every((finding) => finding.status !== "fail"), showFindings(fresh));
    checks.ok("the record is readable", of("record").some((finding) => finding.status === "ok"), showFindings(of("record")));
    checks.ok("the host files match", of("host files").some((finding) => finding.status === "ok" && /Claude Code/.test(finding.summary)), showFindings(of("host files")));
    checks.ok("doctor warns the push gate is off in tools, with the fix (trustmybot/tmb#184, trustmybot/tmb#258)", of("host files").some((finding) => finding.status === "warn" && /another tool's/.test(finding.summary) && /--add-push-gate/.test(finding.fix ?? "")), showFindings(of("host files")));
    for (const repo of REPOS) {
      if (NEEDS_LANGUAGE_TOOL.includes(repo)) {
        // init installed the tools of the languages it detected (the TypeScript compiler, pyright), so the graph is type-based and doctor has no language-tool note (trustmybot/tmb#728, tmb#816).
        checks.ok(`doctor finds the code graph of ${repo} current, with no language tool missing or failed: init installed its language tools`, graphTypeBased(fresh, repo) && !graphLacksLanguageTool(fresh, repo, PROGRAM), showFindings(of("code graph")));
      } else {
        checks.ok(`doctor finds the code graph of ${repo} current`, graphCurrent(fresh, repo), showFindings(of("code graph")));
      }
    }

    // Broken on purpose: the push hook in api goes missing, as when a repo is cloned again.
    const hook = hookOf(world, "api");
    rmSync(hook);
    const broken = doctor(world).filter((finding) => finding.check === "host files" && finding.status !== "ok");
    world.log("02-doctor-broken.log", showFindings(broken));
    const named = broken.find((finding) => (finding.details ?? []).some((detail) => /pre-push hook is missing/.test(detail) && detail.includes(world.repo("api"))));
    checks.ok("with api's push hook gone, doctor says the push gate is off in api and names the fix (trustmybot/tmb#257)", named !== undefined && /init/.test(named.fix ?? ""), showFindings(broken));
    // The Human follows doctor's fix.
    const again = world.tmb(["init"]);
    world.log("02-init-again.log", again.output);
    checks.ok("running init again, as doctor says, exits 0", again.status === 0, again.output);
    checks.ok("init again puts the push hook back in api", runsPushGate(readIf(hook)), readIf(hook));
    const mended = doctor(world).filter((finding) => finding.check === "host files" && finding.status !== "ok");
    checks.ok("doctor no longer says api's push hook is missing", !showFindings(mended).includes(`missing in ${world.repo("api")}`), showFindings(mended));
  },
};

export const repoSettings: Step = {
  n: 3,
  name: "The Human writes each repo's checks in .tmb/config.toml and adds the push gate to tools' hook",
  model: false,
  covers: [184],
  run(world, checks) {
    // Issue sync is off: the fake gh serves pull requests only, never the syncer, so a merge counts
    // once the fetched base branch holds it.
    const before = world.tmbJson<{ repos: RepoPolicies }>(["config"]).repos;
    writeSettings(world.project, {
      repos: {
        ...before,
        api: { ...before.api, checks: ["bun test"] },
        tools: { ...before.tools, checks: ["python3 -m unittest"] },
        notes: { ...before.notes },
      },
      issue_sync: "off",
    });
    const gate = world.tmb(["init", "--add-push-gate"]);
    world.log("03-repo-settings.log", `${readFileSync(path.join(world.project, ".tmb", "config.toml"), "utf8")}\n${gate.output}`);
    checks.must("init --add-push-gate exits 0", gate.status === 0, gate.output);
    const config = world.tmbJson<{ repos: Record<string, { checks?: string[] }> }>(["config"]);
    checks.ok("api's and tools' checks are the ones the Human gave", config.repos.api?.checks?.join() === "bun test" && config.repos.tools?.checks?.join() === "python3 -m unittest", JSON.stringify(config.repos));
    const toolsHook = readIf(hookOf(world, "tools"));
    checks.ok("--add-push-gate puts the push gate first in tools' hook and keeps the other tool's line (trustmybot/tmb#184)", runsPushGate(toolsHook.split("\n")[1] ?? "") && toolsHook.includes('echo "lint: ok"'), toolsHook);
    const settings = doctor(world).filter((finding) => finding.check === "settings");
    checks.ok("doctor warns about no setting", settings.every((finding) => finding.status === "ok"), showFindings(settings));
  },
};

type Expected = Record<string, { files: number; functions: number; notParsed: number; notRead: string }>;

export const index: Step = {
  n: 4,
  name: "the dashboard's build: every function, unread languages counted, the minified file not parsed, alias and re-export links",
  model: false,
  covers: [140, 147, 232, 233, 234],
  async run(world, checks) {
    const result = world.tmb(["dashboard", "--build-graph"]);
    world.log("04-index.log", result.output);
    checks.must("the build exits 0", result.status === 0, result.output);
    const expected = JSON.parse(readFileSync(path.join(import.meta.dir, "..", "demo-app", "expected.json"), "utf8")) as { index: Expected };
    const built = JSON.parse(result.stdout) as { repo: string; files: number; functions: number; notParsed: number; notRead: Parameters<typeof notReadSummary>[0] }[];
    for (const repo of REPOS) {
      const want = expected.index[repo]!;
      const stats = built.find((each) => each.repo === repo);
      const line = JSON.stringify(stats) ?? "";
      const files = stats?.files ?? -1;
      const functions = stats?.functions ?? -1;
      const notParsed = stats?.notParsed ?? -1;
      const notRead = stats === undefined ? "" : (/not read: ([^;.]+)/.exec(notReadSummary(stats.notRead))?.[1]?.trim() ?? "");
      checks.ok(`${repo}: ${want.files} files and ${want.functions} functions, unnamed ones included (trustmybot/tmb#140)`, files === want.files && functions === want.functions, line || result.output);
      checks.ok(`${repo}: ${want.notParsed} file(s) not parsed (trustmybot/tmb#232)`, notParsed === want.notParsed, line);
      checks.ok(`${repo}: languages tmb does not read are counted: ${want.notRead || "none"} (trustmybot/tmb#234)`, notRead === want.notRead, line);
    }
    const [handle, plan, addItem, bundle] = await callTools(world, [
      { name: "code_graph_symbol", args: { name: "handle", path: "src/server.ts", repo: "api" } },
      { name: "code_graph_symbol", args: { name: "planRelease", repo: "api" } },
      { name: "code_graph_symbol", args: { name: "add_item", path: "todo_cli.py", repo: "tools" } },
      { name: "code_graph_map", args: { path: "lib", repo: "api" } },
    ]);
    type Card = { symbol: { path: string }; callees: { name: string; resolution: string; target: { path: string } | null }[] };
    const callee = (answer: typeof handle, name: string) => ((answer?.json as { cards?: Card[] } | null)?.cards?.[0]?.callees ?? []).find((each) => each.name === name);
    const linked = (answer: typeof handle, name: string, file: string) => {
      const found = callee(answer, name);
      return found?.resolution === "exact" && found.target?.path === file;
    };
    checks.ok("a call through the path alias and the re-export links to the declaration in src/todo.ts (trustmybot/tmb#147, trustmybot/tmb#233)", linked(handle, "addTodo", "src/todo.ts") && linked(handle, "countOpen", "src/todo.ts"), handle?.text.slice(0, 1500));
    checks.ok("a call to the package inside the repo links to packages/format (trustmybot/tmb#147)", linked(handle, "formatTodo", "packages/format/src/index.ts"), handle?.text.slice(0, 1500));
    checks.ok("a Python call through the package's re-export links to todo_tools/store.py (trustmybot/tmb#233)", linked(addItem, "load", "todo_tools/store.py") && linked(addItem, "save", "todo_tools/store.py"), addItem?.text.slice(0, 1500));
    checks.ok("source in a folder named build is in the graph (trustmybot/tmb#234)", (plan?.json as { cards?: Card[] } | null)?.cards?.[0]?.symbol.path === "src/build/plan.ts", plan?.text.slice(0, 800));
    const graph = new Database(path.join(world.project, ".tmb", "graphs", "api.db"), { readonly: true });
    const marked = graph.query("SELECT path, parse_error FROM files WHERE parse_error IS NOT NULL").all() as { path: string; parse_error: string }[];
    graph.close();
    const shown = bundle?.ok === true && /lib\/todo-bundle\.js/.test(bundle.text);
    checks.ok("the minified file is kept as a file, found by path and marked \"minified; not parsed\" (trustmybot/tmb#232)", shown && marked.length === 1 && marked[0]!.path === "lib/todo-bundle.js" && /minified/.test(marked[0]!.parse_error), `${JSON.stringify(marked)}\n${bundle?.text.slice(0, 600)}`);

    // The Human's own lookups, typed in the project folder and in a repo's folder.
    const atRoot = world.tmb(["graph", "symbol", "handle", "--repo", "api"]);
    const inRepo = world.tmb(["graph", "symbol", "handle"], { cwd: world.repo("api") });
    const works = atRoot.status === 0 && inRepo.status === 0 && /src\/server\.ts/.test(atRoot.stdout + inRepo.stdout);
    checks.ok("tmb graph names a repo in a workspace, typed at its root or in the repo (trustmybot/tmb#262)", works, `${atRoot.output}${inRepo.output}`);
  },
};

export const SETUP_STEPS: Step[] = [install, init, doctorStep, repoSettings, index];
export type { Checks };
