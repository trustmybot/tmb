// The conversations of a host whose own id for a main session is its permanent id for the conversation, which so has that one session.
import type { HostConversations } from "../../engine/index.ts";

const ofSession = (id: string) => ({ id, hostSessionIds: [id], currentHostSessionId: id });

export const ONE_SESSION_CONVERSATIONS: HostConversations = { ofSession, holding: (ids) => ids.map(ofSession), named: () => null };
