// Which login gh is signed in as. A poll reads it off the batched ask it sends anyway, so no request is
// made for it: tmb doctor and settings_get compare it with the `account` setting. Before a post it is asked for, as the
// post is known by it later.
import { keepBackfillAccount, type Store } from "../engine/index.ts";
import type { Repo } from "./github.ts";
import { type Refusal, refusalOf } from "./reader.ts";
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

/** The login `gh` is signed in as on the repo's host, null where the sign-in has no user, as an app's token has none; or why it could not be read. */
export async function askSignIn(repo: Repo, ask: Ask, now: Date): Promise<{ login: string | null } | { refusal: Refusal }> {
  const answer = await ask({ host: repo.host, path: "user" });
  const refusal = refusalOf(answer, repo, now);
  if (refusal !== null) return answer.sent && answer.status === 403 && refusal.waitUntil === null ? { login: null } : { refusal };
  let login: unknown = null;
  try {
    login = answer.sent ? (JSON.parse(answer.body) as { login?: unknown } | null)?.login : null;
  } catch {
    // Said below, as for an answer with no login.
  }
  return typeof login === "string" && login !== "" ? { login } : { refusal: { cannot: "failed", why: "the remote's answer named no signed-in account", waitUntil: null } };
}
