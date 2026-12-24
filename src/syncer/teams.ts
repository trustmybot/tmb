// The teams of a repo's owner that the project's account is in (trustmybot/tmb#1042), read with one GraphQL query for
// every login, as seldom as the repo's lists and by an ask of its own, so an error here costs the lists nothing. The
// engine keeps the last read. It writes nothing to the remote, and nothing here throws on a remote's answer.
import { accountTeams, keepTeams, loginsOf, type Settings, type Store, teamsReadDue, teamsReadFailed } from "../engine/index.ts";
import { GRAPHQL_PATH, type Repo } from "./github.ts";
import { graphqlBody, type Refusal, refusalOf } from "./reader.ts";
import type { Answer, Ask } from "./transport.ts";

/** The most teams one read takes of a login; one in more of them has the rest left out. */
const TEAMS_MAX = 100;

/** Each login's teams under an alias of its own, so one ask reads them all apart. */
const teamsQuery = (logins: readonly string[]): string => `query($owner: String!, ${logins.map((_, n) => `$login${n}: String!`).join(", ")}) {
  organization(login: $owner) {
    ${logins.map((_, n) => `login${n}: teams(first: ${TEAMS_MAX}, userLogins: [$login${n}]) { nodes { slug } }`).join("\n    ")}
  }
}`;

type TeamsAnswer = { ok: true; teams: Map<string, string[]> } | ({ ok: false } & Refusal);

const failed = (why: string): TeamsAnswer => ({ ok: false, cannot: "failed", why, waitUntil: null });

/** The slugs of the teams of the repo's owner that each login is in; none for an owner that is a person, which GitHub answers as an organization not found. */
export async function readTeams({ repo, ask, logins, now }: { repo: Repo; ask: Ask; logins: readonly string[]; now: Date }): Promise<TeamsAnswer> {
  try {
    const variables = { owner: repo.owner, ...Object.fromEntries(logins.map((login, n) => [`login${n}`, login])) };
    const answer = await ask({ host: repo.host, path: GRAPHQL_PATH, graphql: { query: teamsQuery(logins), variables } });
    const refusal = refusalOf(answer, repo, now);
    if (refusal !== null) return { ok: false, ...refusal };
    const { body, errors, said, limited } = graphqlBody(answer as Extract<Answer, { sent: true }>, now);
    if (limited !== null) return { ok: false, ...limited };
    if (errors.length > 0 && errors.every((error) => error?.type === "NOT_FOUND" && String(error.path) === "organization")) return { ok: true, teams: new Map(logins.map((login) => [login, []])) };
    const lists = logins.map((_, n) => body?.data?.organization?.[`login${n}`]?.nodes as unknown);
    if (errors.length > 0 || !lists.every((nodes): nodes is { slug: string }[] => Array.isArray(nodes) && nodes.every((node) => typeof node?.slug === "string"))) {
      return failed(said === "" ? "the remote's GraphQL answer held no teams" : said);
    }
    return { ok: true, teams: new Map(logins.map((login, n) => [login, lists[n]!.map(({ slug }) => slug)])) };
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
}

/** After a whole poll, reads the account's teams when they are due (teamsReadDue) and keeps them, or why they could not be read. Never fails the poll. */
export async function followTeams(store: Store, remote: string, repo: Repo, ask: Ask, now: Date, settings: Settings): Promise<void> {
  try {
    const logins = [...(loginsOf(settings.account) ?? [])];
    if (logins.length === 0 || !teamsReadDue(store, settings, remote, now)) return;
    const answer = await readTeams({ repo, ask, logins, now });
    if (answer.ok) keepTeams(store, remote, answer.teams, now);
    else teamsReadFailed(store, remote, logins, now, answer);
  } catch {
    // The record would not take it; the poll stands.
  }
}

/** Whether the account's teams on the remote hold one that is not among `before`: a team newly joined, a login newly in one, or the first read of them. */
export function teamJoined(store: Store, remote: string, settings: Settings, before: readonly string[]): boolean {
  return [...accountTeams(store, settings, remote)].some((slug) => !before.includes(slug));
}
