// What init shows on the screen: which hosts tmb is set up for, how the user starts each until its planner reads its
// prompt, whether something is left for the planner, that the feedback program is on, and where the log is. Everything else is in the log.
import { CONFLICT_LOG_SHOWN, type HostAdapter, type StartWay } from "../../../adapters/index.ts";
import type { HostRole } from "../../../engine/index.ts";
import { Paint } from "../../program/index.ts";
import { listed } from "./lines.ts";

/** A host set up in the project, with the role of its main agent, and the ways to start it when the host was asked for them. */
export type ReadyHost = { readonly adapter: HostAdapter; readonly role: HostRole; readonly ways?: readonly StartWay[] };

/** The planner's first message, and where to send it when a way says so. */
const greeting = (where?: string) => `Send \`@bro\`${where === undefined ? "" : `, ${where}`}.`;

type Line = { readonly text: string; readonly highlighted: boolean };

/** The numbered steps of each way to start a host, each way ending with the planner's greeting; another role starts as itself. */
function stepLines({ adapter, role, ways }: ReadyHost): Line[] {
  const plain = (text: string): Line => ({ text, highlighted: false });
  const lines = (ways ?? adapter.startWays ?? [{ name: null, steps: [`Run \`${adapter.command}\` in this folder.`] }]).flatMap(({ name, steps, highlightFirst, greetWhere }: StartWay) => [
    ...(name === null ? [] : [plain(`  ${name}:`)]),
    ...[...steps, ...(role === "planner" ? [greeting(greetWhere)] : [])].map((step, at) => ({ text: `  ${at + 1}. ${step}`, highlighted: at === 0 && highlightFirst === true })),
  ]);
  return role === "planner" ? lines : [...lines, plain(`  It starts as the ${role}.`)];
}

/** The steps to start a host, plain; a way with a name is under it. */
export function startLines(host: ReadyHost): string[] {
  return stepLines(host).map(({ text }) => text);
}

/** The first part of the screen: the hosts tmb is set up for, and how to start each. */
export function readyLines(hosts: readonly ReadyHost[], colour: boolean): string[] {
  const paint = new Paint(colour);
  const several = hosts.length > 1;
  const lines = [`tmb is set up for ${listed(hosts.map(({ adapter }) => adapter.name))}.`, "", `${paint.heading("Start here")}${several ? ": one of these is enough" : ""}`];
  for (const host of hosts) lines.push(...(several ? [paint.heading(host.adapter.name)] : []), ...stepLines(host).map((line) => paintLine(line, paint)));
  return lines;
}

/** What is in backticks is a command to run or text to send: it stands out on a terminal, and so does the whole of a highlighted line. */
function paintLine({ text, highlighted }: Line, paint: Paint): string {
  const parts = text.split(/`([^`]+)`/);
  return parts.map((part, at) => (at % 2 === 1 ? `\`${paint.command(part)}\`` : highlighted && part !== "" ? paint.heading(part) : part)).join("");
}

/** The one line on what is left, with no detail but the reason of an exit status that is not 0. */
export function leftLine(failing: boolean): string {
  const why = failing ? ` A tmb file the user edited was kept, so init ends with exit status 1: ${CONFLICT_LOG_SHOWN} names it.` : "";
  return `Some things are left; bro settles them with the user at the first session.${why}`;
}
