import { CheckCircleIcon, CircleIcon, PaperAirplaneIcon, SquareIcon, SyncIcon } from '@primer/octicons-react';
import { useRef } from 'react';
import { type MessageThread, type ThreadMessage, useNoticeEnd } from '../../api/index.ts';
import { SessionName } from '../../shared/index.ts';
import { Button, Flash, Markdown } from '../../ui/index.ts';
import { hearsWords, MessageTime, ThreadState, threadTitle } from './looks.tsx';
import type { Source } from './MessageDialog.tsx';
import { MessageFrame } from './MessageFrame.tsx';

const READER = 'flex items-start gap-2';
const READER_ICON = 'mt-0.5 shrink-0 text-fg-muted';

function WhoHasRead({ message: { read_by, unread_by }, isActive }: { message: ThreadMessage; isActive: boolean }) {
  if (read_by.length + unread_by.length === 0) {
    return <p className="text-sm text-fg-muted">{isActive ? 'No bro has it yet. Each one that opens while it is active gets it.' : 'No bro read it before it ended.'}</p>;
  }
  const inOrder = [...read_by].sort((a, b) => a.read_at.localeCompare(b.read_at));
  return (
    <ul role="list" aria-label="Who has read it" className="space-y-1.5 text-sm">
      {inOrder.map((session, index) => (
        <li key={`read-${index}`} className={READER}>
          <CheckCircleIcon size={16} aria-hidden="true" className={READER_ICON} />
          <span className="min-w-0 break-words">
            <SessionName session={session} />{' '}
            <span className="text-fg-muted">
              {'Read, '}
              <MessageTime at={session.read_at} />
            </span>
          </span>
        </li>
      ))}
      {unread_by.map((session, index) => (
        <li key={`unread-${index}`} className={READER}>
          <CircleIcon size={16} aria-hidden="true" className={READER_ICON} />
          <span className="min-w-0 break-words">
            <SessionName session={session} />{' '}
            <span className="text-fg-muted">{`Not read yet${hearsWords(session.hears_at)}`}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The user's own message to every conversation, with what they can do with it; no conversation answers one. */
export function UserMessage({ thread, message, onCompose }: { thread: MessageThread; message: ThreadMessage; onCompose: (from: Source) => void }) {
  const end = useNoticeEnd();
  const actions = useRef<HTMLDivElement>(null);
  const isActive = thread.state === 'active';
  const ended = message.events.find(({ kind }) => kind === 'lifted');
  const compose = () => onCompose({ id: thread.id, text: message.text, isToReplace: isActive });
  return (
    <article aria-label={threadTitle(thread)} className="space-y-4" data-user-message="">
      <MessageFrame sender={message.sender} to="@all" at={message.at}>
        <p className="text-xs text-fg-muted">
          <ThreadState thread={thread} />
          {ended !== undefined && (
            <>
              {', '}
              <MessageTime at={ended.at} />
            </>
          )}
        </p>
        <Markdown>{message.text}</Markdown>
      </MessageFrame>
      {/* Holds the focus once the button that ended the message is gone. */}
      <div ref={actions} role="group" aria-label="Actions" tabIndex={-1} className="flex flex-wrap gap-2 outline-none">
        {isActive ? (
          <>
            <Button leadingVisual={SyncIcon} onClick={compose}>Replace</Button>
            <Button leadingVisual={SquareIcon} disabled={end.isPending} onClick={() => end.mutate(thread.id, { onSuccess: () => actions.current?.focus() })}>End</Button>
          </>
        ) : (
          <Button leadingVisual={PaperAirplaneIcon} onClick={compose}>Send again</Button>
        )}
      </div>
      {end.error && <Flash variant="danger">{end.error.message}</Flash>}
      <section className="space-y-2 border-t border-(--tmb-line) pt-3">
        <h2 className="text-sm font-semibold text-fg">Who has read it</h2>
        <WhoHasRead message={message} isActive={isActive} />
      </section>
    </article>
  );
}
