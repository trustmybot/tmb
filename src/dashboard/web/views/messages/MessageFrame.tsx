import { PersonIcon } from '@primer/octicons-react';
import type { ReactNode } from 'react';
import type { MessageParty } from '../../api/index.ts';
import { lettersOf, MessageTime, modelAndName } from './looks.tsx';

/** A message under its writer: a tile, the name, whom it is to where that is said, and the time. */
export function MessageFrame({ sender, to, at, children }: { sender: MessageParty; to?: string; at: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span aria-hidden="true" className="tmb-tinted tmb-tone-neutral grid size-[30px] shrink-0 place-items-center rounded-inner text-xs font-medium text-fg">
        {sender.is_user ? <PersonIcon size={16} /> : lettersOf(sender)}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <p className="break-words">
          <strong className="font-semibold text-fg">{modelAndName(sender)}</strong>{' '}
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
