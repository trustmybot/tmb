// The tool server as a host's agent reaches it. The chain reads the code graph and tries the
// planner's own steps through it, the entry point bro uses, with no model.
import { askToolServer, type ToolAnswer } from "../lib/tool-server.ts";
import { PROGRAM, type World } from "./world.ts";

export type { ToolAnswer };

/**
 * Starts one tool server in the project, calls each tool in turn and stops it. `env` adds to
 * the chain's environment, such as TMB_UNATTENDED for a run no one is there to answer.
 */
export async function callTools(world: World, calls: { name: string; args: Record<string, unknown> }[], env: Record<string, string> = {}): Promise<ToolAnswer[]> {
  const answers = await askToolServer(PROGRAM, world.project, world.env(env), calls);
  calls.forEach((call, index) => world.printed.push({ run: `tool ${call.name}`, text: answers[index]!.text }));
  return answers;
}
