// `tmb dashboard`: serve the record as a local web page.
import path from "node:path";
import { parseArgs } from "node:util";
import { activityProbeOf, HOST_ADAPTERS, type HostAdapter } from "../../adapters/index.ts";
import { DEFAULT_PORT, startDashboard } from "../../dashboard/index.ts";
import { projectRootOf } from "../../engine/index.ts";
import { remoteIssueWriter, syncTrigger } from "../../syncer/index.ts";
import { listed, noArguments, ParsedCommand, type Runtime, UsageError } from "../program/index.ts";
import { buildGraphs, type GraphBuildOptions } from "./graph-build.ts";

/** The highest port a dashboard may serve on. */
const MAX_PORT = 65535;

/** The flag the dashboard starts a code graph build of its own with, in no help, as a front starts its engine. */
const BUILD_FLAG = "--build-graph";

type DashboardOptions = { readonly build: GraphBuildOptions } | { readonly build?: undefined; readonly port: number; readonly project: string | undefined };

/** The hosts whose tool server names its session (at its start or from its calls): only their sessions can be told live from a lease. */
export function namingHostsOf(adapters: readonly HostAdapter[] = HOST_ADAPTERS): string[] {
  return adapters.filter((adapter) => adapter.toolServerSessionId !== undefined || adapter.toolCallSessionId !== undefined).map((adapter) => adapter.id);
}

export class DashboardCommand extends ParsedCommand<DashboardOptions> {
  readonly name = "dashboard";
  readonly summary = "Open the dashboard";
  readonly listing = listed("Program");

  constructor(private readonly runtime: Runtime) {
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
      options: { port: { type: "string" }, project: { type: "string" } },
      allowPositionals: true,
      strict: true,
    });
    noArguments(this.name, positionals);
    const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) throw new Error(`--port must be a whole number from 0 to ${MAX_PORT}, got ${values.port}`);
    return { port, project: values.project };
  }

  protected async execute(options: DashboardOptions): Promise<number> {
    if (options.build !== undefined) return buildGraphs(this.runtime, options.build);
    const { port, project } = options;
    const projectDir = projectRootOf(project ?? this.runtime.cwd());
    // The Human's change to a mirrored issue is written to its remote first, through the syncer.
    // A page's reads bring the remote's changes in first, at most once a floor, as the planner's reads do.
    const updater = this.runtime.updater();
    const namingHosts = namingHostsOf(HOST_ADAPTERS);
    const connections = () => {
      const held = updater.connections(projectDir);
      return held && { sessions: held.sessions.map(({ host, id }) => ({ host, hostSessionId: id })), unnamed: held.unnamed, namingHosts };
    };
    const dashboard = startDashboard({ projectDir, port, remoteIssues: remoteIssueWriter(projectDir), activity: activityProbeOf(HOST_ADAPTERS), connections, onRecordRead: syncTrigger() });
    this.runtime.out(`tmb dashboard for ${projectDir}: ${dashboard.url}`);
    this.runtime.out("Press Ctrl+C to stop.");
    await this.runtime.untilStopped();
    await dashboard.stop();
    return 0;
  }
}

function parseBuild(args: readonly string[]): GraphBuildOptions {
  const { values, positionals } = parseArgs({ args: [...args], options: { repo: { type: "string" }, rebuild: { type: "boolean" } }, allowPositionals: true, strict: true });
  if (positionals.length > 0) throw new UsageError(`dashboard ${BUILD_FLAG} takes no arguments, got ${positionals.join(" ")}`);
  return { rebuild: values.rebuild === true, repo: values.repo };
}
