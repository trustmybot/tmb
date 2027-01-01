// `tmb dashboard`: serve the record as a local web page.
import path from "node:path";
import { parseArgs } from "node:util";
import { activityProbeOf, HOST_ADAPTERS, sessionWakersOf, subscriptionVendorsOf } from "../../adapters/index.ts";
import { DEFAULT_PORT, startDashboard } from "../../dashboard/index.ts";
import { projectRootOf } from "../../engine/index.ts";
import { remoteIssueWriter, syncTrigger } from "../../syncer/index.ts";
import { listed, managedBotobProvider, noArguments, ParsedCommand, type Runtime, UsageError } from "../program/index.ts";
import { DASHBOARD_TAKE_OVER_FORMAT, type DashboardStays, serveFollowing, TAKE_OVER_FLAG, TAKES_OVER_FLAG, takesOverAnswer } from "../updates/index.ts";
import { connectionsOf } from "./connections.ts";
import { BUILD_FLAG, buildGraphs, type GraphBuildOptions } from "./graph-build.ts";

/** The highest port a dashboard may serve on. */
const MAX_PORT = 65535;

type DashboardOptions =
  | { readonly build: GraphBuildOptions }
  /** The hidden probe `--takes-over <format>`: say whether this build takes a running dashboard over; open nothing. */
  | { readonly build?: undefined; readonly takesOver: string }
  | { readonly build?: undefined; readonly takesOver?: undefined; readonly port: number; readonly project: string | undefined; /** Started in place of an older build's dashboard. */ readonly tookOver: boolean };

/** What starts a dashboard of `program` again on `port`. */
export const dashboardCommand = (program: string, port: number) => `${program} dashboard${port === DEFAULT_PORT ? "" : ` --port ${port}`}`;

export class DashboardCommand extends ParsedCommand<DashboardOptions> {
  readonly name = "dashboard";
  readonly summary = "Open the dashboard";
  readonly listing = listed("Program");

  /** `followTimes` are how often a running dashboard looks for an installed build, and how long it waits for one that is not ready; serveFollowing's own unless given. */
  constructor(
    private readonly runtime: Runtime,
    private readonly followTimes: { readonly lookMs?: number; readonly readyMs?: number } = {},
  ) {
    super();
  }

  usage(): string {
    return `  tmb dashboard [--port <n>] [--project <dir>]
                            Serve the record as a local web page, on port ${DEFAULT_PORT}
                            unless named; 0 picks a free one`;
  }

  protected parse(args: readonly string[]): DashboardOptions {
    if (args[0] === BUILD_FLAG) return { build: parseBuild(args.slice(1)) };
    const { values, positionals } = parseArgs({
      args: [...args],
      options: { port: { type: "string" }, project: { type: "string" }, [TAKES_OVER_FLAG]: { type: "string" }, [TAKE_OVER_FLAG]: { type: "boolean" } },
      allowPositionals: true,
      strict: true,
    });
    noArguments(this.name, positionals);
    if (values[TAKES_OVER_FLAG] !== undefined) return { takesOver: values[TAKES_OVER_FLAG] };
    const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) throw new Error(`--port must be a whole number from 0 to ${MAX_PORT}, got ${values.port}`);
    return { port, project: values.project, tookOver: values[TAKE_OVER_FLAG] === true };
  }

  protected async execute(options: DashboardOptions): Promise<number> {
    if (options.build !== undefined) return buildGraphs(this.runtime, options.build);
    if (options.takesOver !== undefined) {
      this.runtime.out(takesOverAnswer(options.takesOver, this.runtime.version, DASHBOARD_TAKE_OVER_FORMAT));
      return 0;
    }
    const { port, project, tookOver } = options;
    const projectDir = projectRootOf(project ?? this.runtime.cwd());
    // The Human's change to a mirrored issue is written to its remote first, through the syncer.
    // A page's reads bring the remote's changes in first, at most once a floor, as the planner's reads do.
    const updater = this.runtime.updater();
    const connections = connectionsOf(updater);
    const botobService = managedBotobProvider({
      projectDir, stateDir: updater.options.stateDir, env: this.runtime.env,
      installedDev: this.runtime.compiled && updater.program.channel === "dev",
    });
    const { version } = this.runtime;
    const { name } = updater.program;
    const olderBuild = (stays: DashboardStays | null, onPort: number) => stays && { ...stays, command: dashboardCommand(name, onPort) };
    await serveFollowing({
      ...this.followTimes,
      file: updater.options.target, stateDir: updater.options.stateDir, version, projectDir, pid: this.runtime.ports.pid, env: this.runtime.env, port,
      start: (onPort, stays) => {
        // Port 0 asks for a free one, so the command names the port that is served.
        const served = startDashboard({ projectDir, port: onPort, subscriptionVendors: subscriptionVendorsOf(HOST_ADAPTERS), remoteIssues: remoteIssueWriter(projectDir), activity: activityProbeOf(HOST_ADAPTERS), connections: () => connections(projectDir), sessionWakers: sessionWakersOf(HOST_ADAPTERS), onRecordRead: syncTrigger(), botobService, serving: () => ({ build: version, stays: olderBuild(stays(), served.port) }) });
        return served;
      },
      onServing: (url) => this.runtime.out(tookOver ? `tmb dashboard moved to ${name} ${version}: ${url}` : `tmb dashboard for ${projectDir}: ${url}\nPress Ctrl+C to stop.`),
      untilStopped: () => this.runtime.untilStopped(),
      onStays: ({ installed, reason }, onPort) => this.runtime.out(`This dashboard stays on ${name} ${version}${installed === null ? "" : `, while ${installed} is installed`}: ${reason}. To change to the installed build, press Ctrl+C and run \`${dashboardCommand(name, onPort)}\` again.`),
      onNoEntry: (problem) => this.runtime.err(`${name} doctor cannot name this dashboard: ${problem}`),
    });
    return 0;
  }
}

function parseBuild(args: readonly string[]): GraphBuildOptions {
  const { values, positionals } = parseArgs({ args: [...args], options: { repo: { type: "string" }, rebuild: { type: "boolean" }, behind: { type: "boolean" } }, allowPositionals: true, strict: true });
  if (positionals.length > 0) throw new UsageError(`dashboard ${BUILD_FLAG} takes no arguments, got ${positionals.join(" ")}`);
  return { rebuild: values.rebuild === true, repo: values.repo, behind: values.behind === true };
}
