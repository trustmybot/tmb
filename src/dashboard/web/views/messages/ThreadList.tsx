import type { ReactNode } from 'react';
import type { MessageThread, UserThread } from '../../api/index.ts';
import { queryHref } from '../../shared/index.ts';
import { HoverHighlight } from '../../ui/index.ts';
import { othersIn, readersWords, SessionList, ThreadParties, threadPath, ThreadState, threadTitle } from './looks.tsx';

const ITEM =
  'block rounded-inner border-l-4 px-3 py-2 text-fg no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';
const OPEN_ITEM = 'border-(--tmb-teal) bg-(--tmb-surface-hover)';
const OTHER_ITEM = 'border-transparent';

function ThreadItem({ thread, isOpen, children }: { thread: MessageThread; isOpen: boolean; children: ReactNode }) {
  return (
    <li>
      <a data-hover-highlight-row="" href={queryHref({}, threadPath(thread.id))} aria-current={isOpen ? 'true' : undefined} className={`${ITEM} ${isOpen ? OPEN_ITEM : OTHER_ITEM}`}>
        <span className={`line-clamp-2 text-sm break-words ${isOpen ? 'font-semibold' : 'font-medium'}`}>{threadTitle(thread)}</span>
        <span className="mt-0.5 block text-xs text-fg-muted">
          <ThreadState thread={thread} />
        </span>
        <span className="mt-0.5 block text-xs break-words text-fg-muted">{children}</span>
      </a>
    </li>
  );
}

const LIST = 'space-y-1';

/** The threads between conversations, the open one marked by a bar, a bolder title and aria-current. */
export const ThreadList = ({ threads, openId }: { threads: readonly MessageThread[]; openId: string | undefined }) => (
  <ul role="list" aria-label="Threads" data-hover-highlight-host="rows" className={LIST}>
    <HoverHighlight />
    {threads.map((thread) => {
      const others = othersIn(thread);
      return (
        <ThreadItem key={thread.id} thread={thread} isOpen={thread.id === openId}>
          <ThreadParties thread={thread} />
          {others.length > 0 && (
            <>
              {', with '}
              <SessionList sessions={others} />
            </>
          )}
        </ThreadItem>
      );
    })}
  </ul>
);

/** The user's messages to every conversation, marked as the threads are, each with how many have read it. */
export const UserMessageList = ({ threads, openId }: { threads: readonly UserThread[]; openId: string | undefined }) => (
  <ul role="list" aria-label="Your messages" data-hover-highlight-host="rows" className={LIST}>
    <HoverHighlight />
    {threads.map((thread) => (
      <ThreadItem key={thread.id} thread={thread} isOpen={thread.id === openId}>
        {readersWords(thread)}
      </ThreadItem>
    ))}
  </ul>
);
