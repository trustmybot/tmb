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
// answer. The suite never runs on the host instead. TMB_CONTAINER_ENGINE picks docker or podman;
// the first found is used otherwise.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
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

Exits with bun test's exit code, or ${CANNOT_RUN} when Docker or Podman is not running.`;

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

/** The shell script the container runs: copy, check the install, run the suite. */
export function containerScript(): string {
  return [
    "set -e",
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

function must(command: string, args: string[]): void {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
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
  must(engine, ["build", "--tag", IMAGE, "--file", path.join(import.meta.dir, "Dockerfile"), context]);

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
