// The logo of the app a session runs in.
import type { ReactNode } from 'react';
import { AVATAR_SIZE, AvatarTile, type AvatarSize, chipName, isMarked } from './Avatar.tsx';
import type { BilledAs } from '../api/index.ts';
import { hostWords } from './hosts.ts';
import { type Logo, LogoDrawing, logoIn, LOGOS } from './logos.tsx';

const APP_LOGOS: Readonly<Record<string, Logo>> = { 'claude-code': LOGOS.claude, codex: LOGOS.openai, antigravity: LOGOS.antigravity };

export const hasAppLogo = (host: string | null): boolean => logoIn(APP_LOGOS, host) !== undefined;

/** The app's name, then the conversation's when the mark stands for both. */
export const appAndConversation = (app: string, conversation?: string): string => (conversation === undefined ? app : `${app}: ${conversation}`);

type AppLogoProps = {
  host: string | null;
  size?: 'text' | AvatarSize;
  isNamedBeside?: boolean;
  /** The conversation's name, for a chip with no words beside it that say it. */
  conversation?: string;
  /** Marks the chip of a session billed by the API or on a local model, which its words then always say; a bare logo has no mark. */
  billedAs?: BilledAs;
};

/**
 * The app's logo, bare at the size of the text around it or on the glass chip of an Avatar's size; the app's name in words for a host with no
 * logo. The logo says the app's name to a screen reader and on hover, unless `isNamedBeside`: the words beside it say it already.
 * In a list's planner, the words over the whole cell stand in for the logo's and say the same.
 */
export function AppLogo({ host, size = 'text', isNamedBeside = false, conversation, billedAs }: AppLogoProps) {
  const logo = logoIn(APP_LOGOS, host);
  const name = hostWords(host);
  if (logo === undefined) return isNamedBeside ? null : <span>{name}</span>;
  if (size === 'text') {
    return (
      <span {...(isNamedBeside ? { 'aria-hidden': true } : chipName(name))} data-app-logo={host} className="mr-[0.3em] inline-block align-[-0.125em]">
        <LogoDrawing logo={logo} size="1em" />
      </span>
    );
  }
  return (
    <AvatarTile {...(isNamedBeside && !isMarked(billedAs) ? { 'aria-hidden': true } : chipName(appAndConversation(name, conversation), billedAs))} data-app-logo={host} size={size} billedAs={billedAs}>
      <LogoDrawing logo={logo} size={AVATAR_SIZE[size].icon} />
    </AvatarTile>
  );
}

/** The app where it stands alone, as in a table's cell or a fact: its logo on the chip, then its name. */
export const AppName = ({ host }: { host: string }) => (
  <span className="inline-flex items-center gap-1.5 align-middle whitespace-nowrap">
    <AppLogo host={host} size="small" isNamedBeside />
    <span>{hostWords(host)}</span>
  </span>
);

/** Text its app's bare logo stands before; an app with no logo is in words, set apart by a dot. */
export const AfterApp = ({ host, isNamedBeside = false, children }: { host: string | null; isNamedBeside?: boolean; children: ReactNode }) => (
  <>
    <AppLogo host={host} isNamedBeside={isNamedBeside} />
    {!hasAppLogo(host) && !isNamedBeside && ' · '}
    {children}
  </>
);
