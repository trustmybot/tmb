import type { MessageThread } from '../../api/index.ts';
import { queryHref } from '../../shared/index.ts';
import { othersIn, sessionList, threadParties, ThreadState, threadTitle } from './looks.tsx';

const ITEM =
  'block rounded-inner border-l-4 px-3 py-2 text-fg no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--tmb-teal)';
const OPEN_ITEM = 'border-(--tmb-teal) bg-(--tmb-surface-hover)';
const OTHER_ITEM = 'border-transparent hover:bg-(--tmb-surface-hover)';

function ThreadItem({ thread, isOpen }: { thread: MessageThread; isOpen: boolean }) {
  const others = othersIn(thread);
  return (
    <a href={queryHref({}, `broadcast/${thread.id}`)} aria-current={isOpen ? 'true' : undefined} className={`${ITEM} ${isOpen ? OPEN_ITEM : OTHER_ITEM}`}>
      <span className={`line-clamp-2 text-sm break-words ${isOpen ? 'font-semibold' : 'font-medium'}`}>{threadTitle(thread)}</span>
      <span className="mt-0.5 block text-xs text-fg-muted">
        <ThreadState thread={thread} />
      </span>
      <span className="mt-0.5 block text-xs break-words text-fg-muted">
        {threadParties(thread)}
        {others.length > 0 && `, with ${sessionList(others)}`}
      </span>
    </a>
  );
}

/** The threads, the open one marked by a bar, a bolder title and aria-current. */
export const ThreadList = ({ threads, openId }: { threads: readonly MessageThread[]; openId: string | undefined }) => (
  <ul role="list" aria-label="Threads" className="space-y-1">
    {threads.map((thread) => (
      <li key={thread.id}>
        <ThreadItem thread={thread} isOpen={thread.id === openId} />
      </li>
    ))}
  </ul>
);
