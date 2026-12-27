// What init shows on the screen: which hosts tmb is set up for, how the user starts each until its planner reads its
// prompt, whether something is left for the planner, and where the log is. Everything else is in the log.
import { CONFLICT_LOG_SHOWN, type HostAdapter, type StartWay } from "../../../adapters/index.ts";
import type { HostRole } from "../../../engine/index.ts";
import { Paint } from "../../program/index.ts";
import { listed } from "./lines.ts";

/** A host set up in the project, with the role of its main agent. */
export type ReadyHost = { readonly adapter: HostAdapter; readonly role: HostRole };

const GREETING = "Send `@bro`.";

/** The host's ways to start, each ending with the planner's greeting; another role starts as itself. */
function waysOf({ adapter, role }: ReadyHost): StartWay[] {
  const ways = adapter.startWays ?? [{ name: null, steps: [`Run \`${adapter.command}\` in this folder.`] }];
  return ways.map(({ name, steps }) => ({ name, steps: role === "planner" ? [...steps, GREETING] : steps }));
}

/** The numbered steps of each way to start a host, plain; a way with a name is under it. */
export function startLines(host: ReadyHost): string[] {
  const lines = waysOf(host).flatMap(({ name, steps }) => [...(name === null ? [] : [`  ${name}:`]), ...steps.map((step, at) => `  ${at + 1}. ${step}`)]);
  return host.role === "planner" ? lines : [...lines, `  It starts as the ${host.role}.`];
}

/** The first part of the screen: the hosts tmb is set up for, and how to start each. */
export function readyLines(hosts: readonly ReadyHost[], colour: boolean): string[] {
  const paint = new Paint(colour);
  const several = hosts.length > 1;
  const lines = [`tmb is set up for ${listed(hosts.map(({ adapter }) => adapter.name))}.`, "", `${paint.heading("Start here")}${several ? ": one of these is enough" : ""}`];
  for (const host of hosts) lines.push(...(several ? [paint.heading(host.adapter.name)] : []), ...startLines(host).map((line) => paintCommands(line, paint)));
  return lines;
}

/** What is in backticks is a command to run or text to send: it stands out on a terminal. */
function paintCommands(line: string, paint: Paint): string {
  return line.replace(/`([^`]+)`/g, (_, command: string) => `\`${paint.command(command)}\``);
}

/** The one line on what is left, with no detail but the reason of an exit status that is not 0. */
export function leftLine(failing: boolean): string {
  const why = failing ? ` A tmb file the user edited was kept, so init ends with exit status 1: ${CONFLICT_LOG_SHOWN} names it.` : "";
  return `Some things are left; bro settles them with the user at the first session.${why}`;
}
