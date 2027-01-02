// The conversations agy and the desktop app keep in the user's home folder, each with its transcript: a session's is named by
// the session's own id, and a subagent has a conversation of its own beside it.
import { existsSync } from "node:fs";
import path from "node:path";
import type { ModelUsage, RequestReading, SessionReading } from "../../engine/index.ts";
import { homeFolder, type HostEnv, isFileNameId, type ModelRequest, ownRequests, type StartedAgents, usageOf, withStartedAgents } from "../common/index.ts";
import { CONVERSATION_TRANSCRIPT, CONVERSATIONS } from "./host.ts";
import { conversationFolderOf, readTranscript, sessionReadingOf, type TranscriptReading } from "./transcript.ts";

const conversationFolders = (env: HostEnv): string[] => CONVERSATIONS.map((folder) => path.join(homeFolder(env), folder));

/** The kept transcript of the conversation `id`, agy's when the app has one too; undefined when neither has it or the id can name no folder. */
export function transcriptOf(id: string, env: HostEnv = process.env): string | undefined {
  if (!isFileNameId(id)) return undefined;
  return conversationFolders(env).map((folder) => path.join(folder, id, CONVERSATION_TRANSCRIPT)).find((file) => existsSync(file));
}

/** Whether a request is of the part of a transcript that is read. */
export type RequestFilter = (request: Pick<ModelRequest, "last">) => boolean;

type Conversation = { id: string } & Pick<TranscriptReading, "requests" | "started">;

/**
 * The requests of the run whose transcript is at `file` and was read as `reading`, with those of the agents started inside it, at any
 * depth: an agent's transcript names the conversation of each agent it started, which is kept in the folder beside its own. A start whose
 * result names no conversation may have failed, or may be of an agent whose requests are missing. What a transcript copied from its
 * starter's is left out. `starter` is the run's own, null when its transcript cannot be found; a main agent has none.
 * `isIn` picks the requests of one part of the run's time, its own and those of the agents it started.
 */
export function runRequestsOf(file: string | undefined, reading: TranscriptReading, starter?: Conversation | null, isIn: RequestFilter = () => true): RequestReading {
  const folder = file === undefined ? null : conversationFolderOf(file);
  const run: Conversation = { id: folder === null ? "" : path.basename(folder), requests: reading.requests, started: reading.started };
  const copied = starter === undefined ? new Set<string>() : starter === null ? null : copiedFrom(starter, run);
  const agents: { agentId: string; requests: TranscriptReading["requests"] }[] = [];
  const missing: StartedAgents["missing"][number][] = [];
  const seen = new Set<string | null>([run.id, ...(starter?.started ?? []).filter((id) => id !== null)]);
  const startsIn = (agent: Conversation, by: Conversation | null | undefined) => ownStarts(agent, by).map((agentId) => ({ agentId, by: agent }));
  const waiting = startsIn(run, starter);
  for (let start = waiting.shift(); start !== undefined; start = waiting.shift()) {
    const { agentId, by } = start;
    if (agentId !== null && seen.has(agentId)) continue;
    seen.add(agentId);
    const transcript = folder === null || agentId === null ? null : transcriptBeside(folder, agentId);
    if (transcript === null) {
      missing.push({ agentId, cause: "unreadable" });
      continue;
    }
    const agent = { ...readTranscript(transcript), id: agentId! };
    waiting.push(...startsIn(agent, by));
    agents.push({ agentId: agent.id, requests: ownRequests(agent.requests, copiedFrom(by, agent)).filter(isIn) });
  }
  return withStartedAgents(ownRequests(run.requests, copied).filter(isIn), { agents, missing }, copied);
}

/** The kept transcript of the conversation `id` in the folder beside `folder`, another conversation's; null when there is none. */
function transcriptBeside(folder: string, id: string): string | null {
  const transcript = isFileNameId(id) ? path.join(path.dirname(folder), id, CONVERSATION_TRANSCRIPT) : null;
  return transcript !== null && existsSync(transcript) ? transcript : null;
}

/**
 * What the subagent `id`, whose transcript is at `file` and was read as `reading`, used: its tokens and its run's requests, without those
 * its transcript copied from its starter's; with `isIn`, only what it picks. `root` is the session's main conversation.
 */
export function subagentRequestsOf(file: string | undefined, reading: TranscriptReading, id: string, root: string, isIn?: RequestFilter): RequestReading & { cost: ModelUsage[] | null } {
  const folder = file === undefined ? null : conversationFolderOf(file);
  const read = runRequestsOf(file, reading, folder === null ? null : starterOf(folder, id, root), isIn);
  return { ...read, cost: usageOf(read.requests!.filter(({ agentId }) => agentId === undefined)) };
}

/** The agents `agent` started itself: a copy of its starter's lines opens its transcript, and the last start there may be its own, whose result came later. */
function ownStarts(agent: Conversation, starter: Conversation | null | undefined): readonly (string | null)[] {
  const { id, started } = agent;
  if (starter == null || copiedFrom(starter, agent).size === 0) return started;
  const copied = starter.started;
  const first = started.findIndex((agent, i) => i >= copied.length || (agent !== copied[i] && !(agent === null && copied[i] === id)));
  return first === -1 ? [] : started.slice(first);
}

/** The conversation that started the agent `id`, whose folder is `folder`, looked for from `root` down; `root` when none names it, and null when its transcript cannot be found. */
function starterOf(folder: string, id: string, root: string): Conversation | null {
  let main: Conversation | null = null;
  const seen = new Set([id]);
  const waiting = [root];
  for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
    if (seen.has(next)) continue;
    seen.add(next);
    const transcript = transcriptBeside(folder, next);
    if (transcript === null) continue;
    const { requests, started } = readTranscript(transcript);
    const read = { id: next, requests, started };
    if (started.includes(id)) return read;
    if (next === root) main = read;
    waiting.push(...started.filter((agent) => agent !== null));
  }
  return main;
}

/** The ids of the agent's requests that are copies of its starter's: the same response, or, where the line names none, the same step at the same time with the same tokens. */
function copiedFrom(starter: Conversation, agent: Conversation): ReadonlySet<string> {
  const keyOf = ({ id, model, last, request }: ModelRequest, conversation: string): string =>
    id.startsWith(`${conversation}/`) && last !== null ? JSON.stringify([id.slice(conversation.length), model, last, request]) : id;
  const held = new Set(starter.requests.map((request) => keyOf(request, starter.id)));
  return new Set(agent.requests.filter((request) => held.has(keyOf(request, agent.id))).map(({ id }) => id));
}

/** What the kept transcript of the session `id`, which tmb started for a role, says of its run. */
export function runReadingOf(id: string): SessionReading {
  const file = transcriptOf(id);
  const reading = readTranscript(file);
  return { ...sessionReadingOf(reading), ...runRequestsOf(file, reading) };
}
