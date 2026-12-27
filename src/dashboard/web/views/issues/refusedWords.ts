// Why an answer to an edit somebody else made on GitHub did nothing, said to the user.
import type { AnsweredRemoteEdit } from '../../api/index.ts';

/** The engine's reason as a sentence of its own. */
export const sentence = (why: string) => `${why.charAt(0).toUpperCase()}${why.slice(1)}${/[.!?]$/.test(why) ? '' : '.'}`;

const metByChange = (name: string) => `A change of your own to this ${name} waits on this same text, so nothing was done. Answer both at once with that change, on the issue's page.`;

/** The page's words for the engine's reasons that speak of the user, by the whole reason (`settle` in engine/tools/handlers/remote-edits.ts). */
const REFUSED_WORDS = new Map([
  ["it is over: GitHub shows the user's text again", 'It is over: GitHub shows your text again.'],
  ["the user's text is being put back on GitHub now, so nothing was done: answer once that is over", 'Your text is being put back on GitHub now, so nothing was done. Answer once that is over.'],
  ["a change of the user's own to its title waits on this same text: the user answers both at once with that change, on the dashboard or with tmb sync pending", metByChange('title')],
  ["a change of the user's own to its body waits on this same text: the user answers both at once with that change, on the dashboard or with tmb sync pending", metByChange('description')],
  ['the comment has no text on GitHub, and the record holds no comment without one, so nothing was done: the user can only keep their own', 'The comment has no text on GitHub, and tmb keeps no comment without one, so nothing was done. You can only keep your own.'],
]);

/** Why an answer to the text of `token` did nothing. */
export function refusedWords({ why, edit }: AnsweredRemoteEdit, token: string): string {
  if (edit === undefined || edit.token === token) return REFUSED_WORDS.get(why ?? '') ?? sentence(why ?? 'nothing was done');
  return `GitHub's text changed again, so nothing was done. The newer text is shown here${edit.state === 'checking' ? '' : ': choose again'}.`;
}
