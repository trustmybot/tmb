import { CommentDiscussionIcon, PersonIcon, StackIcon, VerifiedIcon } from '@primer/octicons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type MessageSession, type MessageThread, type MessageThreadDetail, type MessageThreads, useApi, useApiPages } from '../../api/index.ts';
import { BackButton, fieldParams, FilterBar, FilteredEmpty, type FilterField, hostWords, Loading, type TableSort, useListParams, useListQuery } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { KIND_NAME, stateName } from './looks.tsx';
import { Thread } from './Thread.tsx';
import { ThreadList } from './ThreadList.tsx';

const HOST_PREFIX = 'host:';
/** The value the read takes for a session: its address, or its host while it has none. */
const sessionValue = ({ address, host }: MessageSession) => address ?? `${HOST_PREFIX}${host}`;

const STATES = ['submitted', 'working', 'completed', 'canceled', 'rejected', 'failed', 'active', 'lifted'] as const satisfies readonly MessageThread['state'][];

export const MESSAGE_FILTERS: readonly FilterField[] = [
  { key: 'session', label: 'Session', icon: PersonIcon, values: ({ sessions, to }) => [...(sessions as MessageSession[]), ...(to === null ? [] : [to as MessageSession])].map(sessionValue), name: (value) => (value.startsWith(HOST_PREFIX) ? hostWords(value.slice(HOST_PREFIX.length)) : value) },
  { key: 'kind', label: 'Kind', icon: StackIcon, values: ({ kind }) => [String(kind)], name: (value) => KIND_NAME[value as MessageThread['kind']] ?? value, order: Object.keys(KIND_NAME) },
  { key: 'state', label: 'State', icon: VerifiedIcon, values: ({ state }) => [String(state)], name: (value) => ((STATES as readonly string[]).includes(value) ? stateName(value as MessageThread['state']) : value), order: STATES },
];

const NEWEST_FIRST: TableSort = { key: 'changed_at', desc: true };

const NoMessages = () => (
  <p className="flex items-center gap-2 text-sm text-fg-muted" data-no-messages="">
    <CommentDiscussionIcon size={16} aria-hidden="true" className="shrink-0" />
    No messages yet. Messages are the notices, requests and answers that sessions send each other.
  </p>
);

/** The thread the page opens when the address names none: the newest one as `list` first showed it, so that a newer message does not swap the thread being read. */
function useOpenThread(id: string | undefined, list: string, newest: string | undefined): string | undefined {
  const [opened, setOpened] = useState<{ list: string; id: string } | null>(null);
  if (id !== undefined) {
    if (opened !== null) setOpened(null);
    return id;
  }
  if (opened?.list === list) return opened.id;
  if (newest !== undefined) setOpened({ list, id: newest });
  return newest;
}

function OpenThread({ id }: { id: string }) {
  return <Loading q={useApi<MessageThreadDetail>(`messages/${encodeURIComponent(id)}`)}>{(detail) => <Thread detail={detail} />}</Loading>;
}

export function MessagesView({ id }: { id: string | undefined }) {
  const params = useListParams();
  const query = useListQuery(MESSAGE_FILTERS, NEWEST_FIRST);
  const asked = new URLSearchParams([...fieldParams(MESSAGE_FILTERS, query.choice), ...(query.needle ? [['q', query.needle] as [string, string]] : [])]).toString();
  const path = asked === '' ? 'messages' : `messages?${asked}`;
  const list = useApiPages<MessageThreads>(path, { enabled: true });
  const pages = list.data?.pages;
  // A thread that changes between two reads moves up, so the next page can hold one already shown.
  const threads = useMemo(() => [...new Map((pages ?? []).flatMap((page) => page.rows).map((thread) => [thread.id, thread])).values()], [pages]);
  const openId = useOpenThread(id, path, list.isPlaceholderData ? undefined : threads[0]?.id);
  const pane = useRef<HTMLDivElement>(null);
  const shownId = useRef(id);
  useEffect(() => {
    if (shownId.current === id) return;
    shownId.current = id;
    if (id !== undefined && pane.current && pane.current.getBoundingClientRect().top < 0) pane.current.scrollIntoView({ block: 'start' });
  }, [id]);
  return (
    <Loading q={list}>
      {({ pages: read }) => {
        const { total, offered } = read.at(-1)!;
        if (total === 0) return <NoMessages />;
        return (
          <div className="tmb-card grid grid-cols-[minmax(0,1fr)] md:grid-cols-[19rem_minmax(0,1fr)]" data-messages="">
            <section
              aria-label="Threads"
              data-tour="message-threads"
              className={`${id === undefined ? 'flex' : 'hidden md:flex'} z-10 flex-col gap-3 p-3 md:sticky md:top-0 md:max-h-[calc(100dvh-var(--tmb-dock-clearance))] md:self-start`}
            >
              <FilterBar list={query} rows={offered} searchLabel="Search messages" searchPlaceholder="Search the text of messages" />
              <div className="min-h-0 md:overflow-y-auto">
                {threads.length === 0 ? <FilteredEmpty list={query} noun="messages" /> : <ThreadList threads={threads} openId={openId} />}
                {list.hasNextPage && (
                  <div className="mt-3 flex justify-center">
                    <Button data-show-more="" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage || list.isPlaceholderData}>
                      Show more
                    </Button>
                  </div>
                )}
              </div>
            </section>
            <div ref={pane} className={`${id === undefined ? 'hidden md:block' : ''} min-w-0 scroll-mt-4 border-(--tmb-line) p-4 md:border-l`} data-tour="open-thread">
              <div className="mb-4 md:hidden">
                <BackButton page="messages" params={Object.fromEntries(params)} />
              </div>
              {openId !== undefined && <OpenThread key={openId} id={openId} />}
            </div>
          </div>
        );
      }}
    </Loading>
  );
}
