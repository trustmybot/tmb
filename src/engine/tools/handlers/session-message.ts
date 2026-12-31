// The messages between planner sessions (docs/architecture/COMMUNICATION.md): one `session_message` tool sends, claims, answers, hands over,
// ends and lists them. session/message-acts.ts holds who may do each; this file checks the input and names each refusal.
import { type Actor, PLANNER_ROLE, sessionOfActor, type Store } from "../../record/index.ts";
import { type ActAnswer, botobWakeEvidence, dispatchBotobWakes, type ListAnswer, messageActs, type Named, reconcileBotobWakes, signsOf, type ThreadAnswer, wakeFor, withBotobDispatch } from "../../session/index.ts";
import type { OperationContext } from "./common.ts";
import { HandlerError } from "../errors.ts";
import { type InputSchema, ISSUE_REF, NOT_BLANK, RECORD_ID, validateInput } from "../input.ts";
import { resolveIssueRef } from "./operations.ts";

export const SESSION_MESSAGE_TOOL = "session_message";

const SESSION_MESSAGE_ACTIONS = ["list", "notice", "request", "claim", "answer", "hand_over", "end"] as const;
type SessionMessageAction = (typeof SESSION_MESSAGE_ACTIONS)[number];

export const sessionMessageSchema: InputSchema = {
  type: "object",
  properties: {
    action: { type: "string", description: "What to do.", enum: SESSION_MESSAGE_ACTIONS },
    text: { type: "string", description: "What to say; for end, why.", pattern: NOT_BLANK },
    to: { type: "string", description: "A session's address or shown name; a request with none goes to all.", pattern: NOT_BLANK },
    message: { type: "string", description: "The message's id.", pattern: RECORD_ID },
    change: { type: "string", description: "For claim and hand_over: an outside change's id, from its line.", pattern: RECORD_ID },
    issue_id: { type: "string", description: "The issue a request is about.", pattern: ISSUE_REF },
    thread: { type: "string", description: "For list: show this message's thread.", pattern: RECORD_ID },
  },
  required: ["action"],
  additionalProperties: false,
};

type Field = "text" | "to" | "message" | "change" | "issue_id" | "thread";
type SessionMessageInput = { action: SessionMessageAction } & Partial<Record<Field, string>>;

/** The fields each action needs, and those it may take. Claim and hand_over also need one of message and change. */
const FIELDS: Readonly<Record<SessionMessageAction, { needs: readonly Field[]; takes: readonly Field[] }>> = {
  list: { needs: [], takes: ["thread"] },
  notice: { needs: ["text"], takes: [] },
  request: { needs: ["text"], takes: ["to", "issue_id"] },
  claim: { needs: [], takes: ["message", "change"] },
  answer: { needs: ["message", "text"], takes: [] },
  hand_over: { needs: ["to"], takes: ["message", "change"] },
  end: { needs: ["message"], takes: ["text"] },
};

/** What the tool answers: the message an act leaves, or what a list finds. */
export type SessionMessageResult = ActAnswer | ListAnswer | ThreadAnswer;

/** What is known of a session_message call before it runs: whether the host shows that a subagent made it, and the role it names, undefined for none. */
export type SessionMessageCall = { readonly isFromSubagent: boolean; readonly role: unknown };

/**
 * Why the call is refused before it runs; null when it goes on. A subagent shares the main session's id, so its call would
 * act as that session's planner. One that names another role goes on to the permission check, which answers it.
 */
export function subagentMessageRefusal({ isFromSubagent, role }: SessionMessageCall): string | null {
  const isAsPlanner = role === undefined || role === PLANNER_ROLE;
  if (!isFromSubagent || !isAsPlanner) return null;
  return `only a planner's own session uses ${SESSION_MESSAGE_TOOL}, and a subagent made this call: a subagent reports to the agent that started it`;
}

export function sessionMessage(store: Store, actor: Actor, input: unknown, context: OperationContext): SessionMessageResult {
  const request = validateInput<SessionMessageInput>(SESSION_MESSAGE_TOOL, sessionMessageSchema, input);
  requireFields(request);
  const signs = signsOf(context.projectDir, context);
  const acts = messageActs(store, actor, signs, context.sessionNames);
  const from = sessionOfActor(actor);
  const botobService = actor.kind === "agent" && from !== null && !context.unattended && context.localSession === undefined
    && store.getSession(from)?.host === actor.host ? context.botobService : undefined;
  // Once the act is in the record, so the woken session's hook finds the message.
  const waking = (answer: ActAnswer): ActAnswer => {
    wakeFor(store, context.projectDir, answer.id, sessionOfActor(actor), signs, context.sessionWakers);
    return answer;
  };
  const requesting = (issueId: string | undefined): ActAnswer => {
    const { projectDir } = context;
    const answer = withBotobDispatch(request.to === undefined ? undefined : botobService, (provider) => {
      const sent = acts.request(text, request.to, issueId, provider === undefined ? undefined : { projectDir, provider });
      return provider === undefined || sent.botob_delivery === undefined ? sent
        : { ...sent, botob_delivery: dispatchBotobWakes(store, sent.id, projectDir, signs, provider) };
    });
    return answer.botob_delivery === undefined ? waking(answer) : answer;
  };
  const { action, text = "", to = "", message = "", issue_id, thread } = request;
  switch (action) {
    case "list": {
      if (thread === undefined) return acts.list();
      const answer = acts.thread(thread);
      if (botobService === undefined || from === null) return answer;
      const messageIds = new Set(answer.messages.filter(message => message.botob_delivery?.length).map(({ id }) => id));
      if (messageIds.size === 0) return answer;
      reconcileBotobWakes(store, context.projectDir, signs, botobService, { sessionId: from, messageIds });
      return { ...answer, messages: answer.messages.map(message => messageIds.has(message.id)
        ? { ...message, botob_delivery: botobWakeEvidence(store, message.id) } : message) };
    }
    case "notice":
      return acts.notice(text);
    case "request":
      return requesting(issue_id === undefined ? undefined : issueNamed(store, issue_id));
    case "claim":
      return acts.claim(namedIn(request));
    case "answer":
      return waking(acts.answer(message, text));
    case "hand_over":
      return waking(acts.handOver(namedIn(request), to));
    case "end":
      return waking(acts.end(message, request.text));
  }
}

function requireFields(request: SessionMessageInput): void {
  const { action } = request;
  const { needs, takes } = FIELDS[action];
  const taken = [...needs, ...takes];
  const extra = Object.keys(request).filter((key) => key !== "action" && !taken.includes(key as Field));
  if (extra.length > 0) throw new HandlerError("invalid_input", `session_message ${action} does not take ${extra.join(", ")}; it takes ${taken.join(", ")}`);
  const missing = needs.filter((field) => request[field] === undefined);
  if (missing.length > 0) throw new HandlerError("invalid_input", `session_message ${action} needs ${missing.join(" and ")}`);
}

/** The request or the change a claim or a handover names. */
function namedIn({ action, message, change }: SessionMessageInput): Named {
  if ((message === undefined) === (change === undefined)) throw new HandlerError("invalid_input", `session_message ${action} needs message, a request's id, or change, an outside change's id, and not both`);
  return message === undefined ? { change: change!.toUpperCase() } : { message };
}

function issueNamed(store: Store, named: string): string {
  const id = resolveIssueRef(store, named);
  if (store.getIssue(id) === null) throw new HandlerError("not_found", `no issue ${id} in the record; issue_list lists the issues`);
  return id;
}
