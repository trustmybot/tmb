// Which login the sync signs in as, read off the batched ask a poll sends anyway, so no request is
// made for it. tmb doctor and settings_get compare it with the `account` setting.
import { keepBackfillAccount, type Store } from "../engine/index.ts";
import type { Answer, Ask } from "./transport.ts";

/** The login a GraphQL answer's `viewer` names; null when it names none. */
function viewerIn(answer: Answer): string | null {
  if (!answer.sent || answer.status !== 200) return null;
  try {
    const login = (JSON.parse(answer.body) as { data?: { viewer?: { login?: unknown } | null } | null } | null)?.data?.viewer?.login;
    return typeof login === "string" && login !== "" ? login : null;
  } catch {
    return null;
  }
}

/** `ask`, which also keeps for the remote the login each batched answer says it was signed in as. */
export function keepingSignIn(store: Store, remote: string, ask: Ask): Ask {
  return async (request) => {
    const answer = await ask(request);
    const login = request.graphql === undefined ? null : viewerIn(answer);
    if (login !== null) keepBackfillAccount(store, remote, login);
    return answer;
  };
}
