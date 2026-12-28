import { PersonIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { MessageParty } from '../../api/index.ts';
import { AppLogo, isAppInWords, sessionWords, YOU } from '../../shared/index.ts';
import { MessageTime } from './looks.tsx';

/** A message under its writer: the user's tile or the logo of the writer's app, the name, whom it is to where that is said, and the time. */
export function MessageFrame({ sender, to, at, children }: { sender: MessageParty; to?: string; at: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5">
      {sender.is_user ? (
        <span aria-hidden="true" className="tmb-tinted tmb-tone-neutral grid size-[30px] shrink-0 place-items-center rounded-inner text-fg">
          <PersonIcon size={16} />
        </span>
      ) : (
        <AppLogo host={sender.host} size="medium" isNamedBeside={isAppInWords(sender)} billedAs={sender.billed_as} />
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="break-words">
          <strong className="font-semibold text-fg">{sender.is_user ? YOU : sessionWords(sender)}</strong>{' '}
          <span className="text-xs text-fg-muted">
            {to !== undefined && `${to} · `}
            <MessageTime at={at} />
          </span>
        </p>
        {children}
      </div>
    </div>
  );
}
