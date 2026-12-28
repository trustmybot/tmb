// The logo of the company that made a model, whoever served it: a service that serves other makers' models has none here.
import { QuestionIcon } from '@primer/octicons-react';
import type { RanOn } from '../api/index.ts';
import { AVATAR_SIZE, type AvatarSize, AvatarTile, chipName } from './Avatar.tsx';
import { type Logo, LogoDrawing, logoIn, LOGOS } from './logos.tsx';

const { claude, openai, gemini } = LOGOS;
const MAKER_LOGOS: Readonly<Record<string, Logo>> = { Anthropic: claude, OpenAI: openai, Google: gemini };

/** The chip of a run: the logo of its model's maker, or a question mark that says why there is none, marked when the run was billed by the API or ran on a local model. */
export function MakerLogo({ ranOn, size }: { ranOn: RanOn | null; size: AvatarSize }) {
  const maker = ranOn?.maker ?? null;
  const logo = logoIn(MAKER_LOGOS, maker);
  const billedAs = ranOn?.billed_as;
  const name = maker === null ? 'Model not recorded' : logo === undefined ? 'Logo not available' : maker;
  const { icon } = AVATAR_SIZE[size];
  return (
    <AvatarTile {...chipName(name, billedAs)} data-maker-logo={logo === undefined ? '' : maker} size={size} billedAs={billedAs}>
      {logo === undefined ? <QuestionIcon size={icon} aria-hidden="true" /> : <LogoDrawing logo={logo} size={icon} />}
    </AvatarTile>
  );
}
