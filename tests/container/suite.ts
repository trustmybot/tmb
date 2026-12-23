// Runs tmb's whole `bun test` suite in one Linux container, under Docker or Podman:
//
//   bun tests/container/suite.ts [--report <path>]
//
// Builds the image from tests/container/Dockerfile, with the Linux dependencies installed in it,
// and runs the suite in a container with the checkout mounted read-only. The container copies the
// checkout to its own /work without node_modules and .git, checks the install with
// `bun install --frozen-lockfile`, and runs `bun test` with a JUnit report. The report lands at
// <path> in the checkout (.tmb-pr-tests.xml by default); nothing else in the checkout changes.
// The exit code is `bun test`'s, or 2 when the run cannot start: no engine, or one that does not
// answer, or the image does not build. The suite never runs on the host instead. TMB_CONTAINER_ENGINE picks docker or podman;
// the first found is used otherwise.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { containerEngineAnswers, findContainerEngine } from "../lib/container-engine.ts";
import { REPO_ROOT } from "../lib/paths.ts";

export const IMAGE = "tmb-container-suite";
export const DEFAULT_REPORT = ".tmb-pr-tests.xml";
/** The exit code when the run cannot start. */
export const CANNOT_RUN = 2;
/** The report's name in the container's output folder, mounted at /out. */
const REPORT_IN_OUT = "report.xml";

export const USAGE = `Runs tmb's whole \`bun test\` suite in one Linux container, under Docker or Podman.

  bun tests/container/suite.ts [--report <path>]

  --report <path>  where the JUnit XML report lands, relative to the checkout (default ${DEFAULT_REPORT})
  --help           print this

Exits with bun test's exit code, or ${CANNOT_RUN} when the run cannot start: Docker or Podman is not
running, the image does not build, or the report path is refused.`;

/**
 * The message for an engine that is missing or does not answer, or null when it answers. The run
 * then exits CANNOT_RUN, writes no report and runs nothing on the host.
 */
export function engineProblem(engine: string | undefined, answers: boolean): string | null {
  const start = "Start Docker or Podman and run it again; on a Mac, start it with `colima start`.";
  if (engine === undefined) return `The Linux container run needs Docker or Podman running, and neither is on the PATH. ${start}`;
  if (!answers) return `The Linux container run needs Docker or Podman running, and ${engine} does not answer (\`${engine} info\` failed). ${start}`;
  return null;
}

/** The report's path on the host, or an error when it is not a path inside the checkout. */
export function reportPath(root: string, report: string): { path: string } | { error: string } {
  const resolved = path.resolve(root, report);
  const relative = path.relative(root, resolved);
  if (path.isAbsolute(report) || relative === "" || relative.startsWith("..")) {
    return { error: `--report must be a file path inside the checkout, relative to it; got ${report}` };
  }
  return { path: resolved };
}

/**
 * Why the report may not be written at `resolved`, or null when it may: the file is tracked by git
 * (a run would overwrite it), or its real path, after resolving links, is outside the checkout.
 */
export function reportRefusal(root: string, resolved: string): string | null {
  const real = (target: string): string => {
    // A report that does not exist yet is judged by its nearest existing folder.
    let existing = target;
    while (!existsSync(existing)) existing = path.dirname(existing);
    return path.join(realpathSync(existing), path.relative(existing, target));
  };
  const realRoot = realpathSync(root);
  const realReport = real(resolved);
  const inside = path.relative(realRoot, realReport);
  if (inside === "" || inside.startsWith("..") || path.isAbsolute(inside)) {
    return `--report resolves to ${realReport}, outside the checkout ${realRoot}; name a file path inside the checkout`;
  }
  for (const candidate of new Set([path.relative(root, resolved), inside])) {
    const tracked = spawnSync("git", ["-C", root, "ls-files", "--error-unmatch", "--", candidate], { stdio: "ignore" });
    if (tracked.status === 0) return `--report ${candidate} is tracked by git, and the run would overwrite it; name an untracked file`;
    // git answers 1 for a path it does not track; anything else (no git, no repo) leaves it unknown, so the path is refused.
    if (tracked.status !== 1) return `--report ${candidate}: cannot tell whether git tracks it (\`git ls-files\` ${tracked.error?.message ?? `exited ${tracked.status}`}); run from a git checkout with git on the PATH`;
  }
  return null;
}

/** The shell script the container runs: copy, check the install, run the suite. */
export function containerScript(): string {
  return [
    "set -e",
    // A checkout outside the folders the engine's VM shares (Colima shares only the home folder) mounts empty.
    `[ -f /src/package.json ] || { echo "/src has no package.json: the checkout is empty or not shared with the container (Colima and Podman machines share only the home folder); run from a checkout inside it" >&2; exit ${CANNOT_RUN}; }`,
    // The copy names the checkout's entries, not ".": /work belongs to root in the image, so its
    // own mode cannot be set.
    "cd /src && ls -A | tar --exclude=node_modules --exclude=.git --warning=no-file-changed -cf - -T - | tar -C /work -xf -",
    "cd /work",
    "bun install --frozen-lockfile",
    // Tests that read the repo through git see one commit of the copied checkout, as on CI.
    "git init -q -b main && git add -A && git -c user.name=tmb -c user.email=tmb@example.com commit -q -m checkout",
    "set +e",
    `bun test --reporter=junit --reporter-outfile=/out/${REPORT_IN_OUT}`,
  ].join("\n");
}

/** The arguments `<engine> run` gets: the checkout read-only at /src, the output folder at /out. */
export function suiteRunArgs(options: { engine: string; root: string; out: string; uid: number; gid: number }): string[] {
  return [
    "run",
    "--rm",
    "--user",
    `${options.uid}:${options.gid}`,
    ...(options.engine.endsWith("podman") ? ["--userns=keep-id"] : []),
    "--env",
    "HOME=/tmp",
    // The container's /tmp is every user's: the tests' temporary folders go under this one (tests/lib/private-tmp.ts).
    "--env",
    "XDG_CACHE_HOME=/out/cache",
    // /work belongs to root in the image and the suite runs as the caller's uid, so git calls it
    // dubious; the setting rides in git's environment, so it holds whatever HOME a test sets.
    "--env",
    "GIT_CONFIG_COUNT=1",
    "--env",
    "GIT_CONFIG_KEY_0=safe.directory",
    "--env",
    "GIT_CONFIG_VALUE_0=/work",
    "--volume",
    `${options.root}:/src:ro`,
    "--volume",
    `${options.out}:/out`,
    IMAGE,
    "sh",
    "-c",
    containerScript(),
  ];
}

function main(): number {
  const { values } = parseArgs({
    options: { report: { type: "string", default: DEFAULT_REPORT }, help: { type: "boolean", default: false } },
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const report = reportPath(REPO_ROOT, values.report);
  if ("error" in report) {
    console.error(report.error);
    return CANNOT_RUN;
  }
  const refusal = reportRefusal(REPO_ROOT, report.path);
  if (refusal !== null) {
    console.error(refusal);
    return CANNOT_RUN;
  }
  // A run that writes no report leaves none, so an old one cannot pass for this run's.
  rmSync(report.path, { force: true });
  const engine = findContainerEngine(process.env.TMB_CONTAINER_ENGINE);
  const problem = engineProblem(engine, engine !== undefined && containerEngineAnswers(engine));
  if (problem !== null || engine === undefined) {
    console.error(problem);
    return CANNOT_RUN;
  }

  // Colima and a Podman machine share only the home folder with their Linux VM.
  const cache = path.join(homedir(), ".cache", "tmb-container");
  const context = path.join(cache, "image");
  mkdirSync(context, { recursive: true });
  for (const file of ["package.json", "bun.lock"]) copyFileSync(path.join(REPO_ROOT, file), path.join(context, file));
  const build = ["build", "--tag", IMAGE, "--file", path.join(import.meta.dir, "Dockerfile"), context];
  console.log(`$ ${engine} ${build.join(" ")}`);
  // A failed build is no failing test: it exits CANNOT_RUN, not the build's own code.
  if (spawnSync(engine, build, { stdio: "inherit" }).status !== 0) {
    console.error(`The image build failed (\`${engine} build\`); nothing ran.`);
    return CANNOT_RUN;
  }

  const out = mkdtempSync(path.join(cache, "run-"));
  try {
    const args = suiteRunArgs({ engine, root: REPO_ROOT, out, uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000 });
    console.log(`$ ${engine} ${args.join(" ")}`);
    const result = spawnSync(engine, args, { stdio: "inherit" });
    const written = path.join(out, REPORT_IN_OUT);
    if (existsSync(written)) {
      mkdirSync(path.dirname(report.path), { recursive: true });
      copyFileSync(written, report.path);
      console.log(`The JUnit report: ${report.path}`);
    } else {
      console.error("The container wrote no report.");
    }
    return result.status ?? 1;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (import.meta.main) process.exit(main());
