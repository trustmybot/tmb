import { CommentDiscussionIcon, PaperAirplaneIcon, PersonIcon, StackIcon, VerifiedIcon } from '@primer/octicons-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type MessageSession, type MessageThread, type MessageThreadDetail, type MessageThreads, useApi, useApiPages } from '../../api/index.ts';
import { BackButton, fieldParams, FilterBar, FilteredEmpty, type FilterField, hostWords, type ListField, type ListQuery, Loading, queryHref, type TableSort, useListParams, useListQuery, valueName } from '../../shared/index.ts';
import { Button } from '../../ui/index.ts';
import { addressWords, KIND_NAME, sessionName, stateName, threadPath } from './looks.tsx';
import { MessageDialog, type Source } from './MessageDialog.tsx';
import { Thread } from './Thread.tsx';
import { ThreadList, UserMessageList } from './ThreadList.tsx';
import { UserMessage } from './UserMessage.tsx';

const HOST_PREFIX = 'host:';
/** The value the read takes for a session: its address, or its host while it has none. */
const sessionValue = ({ address, host }: MessageSession) => address ?? `${HOST_PREFIX}${host}`;

type Offered = MessageThreads['offered'][number];
const sessionsIn = ({ sessions, to }: Pick<Offered, 'sessions' | 'to'>): MessageSession[] => [...sessions, ...(to === null ? [] : [to])];

const SESSION = 'session';
const STATES = ['submitted', 'working', 'completed', 'canceled', 'rejected', 'failed', 'active', 'lifted'] as const satisfies readonly MessageThread['state'][];

export const MESSAGE_FILTERS: readonly FilterField[] = [
  { key: SESSION, label: 'Session', icon: PersonIcon, values: (row) => sessionsIn(row as Offered).map(sessionValue), name: (value) => (value.startsWith(HOST_PREFIX) ? hostWords(value.slice(HOST_PREFIX.length)) : addressWords(value)) },
  { key: 'kind', label: 'Kind', icon: StackIcon, values: ({ kind }) => [String(kind)], name: (value) => KIND_NAME[value as MessageThread['kind']] ?? value, order: Object.keys(KIND_NAME) },
  { key: 'state', label: 'State', icon: VerifiedIcon, values: ({ state }) => [String(state)], name: (value) => ((STATES as readonly string[]).includes(value) ? stateName(value as MessageThread['state']) : value), order: STATES },
];

/** The list's query with each session the threads hold under its name, for the menu and the chips; a value they do not hold keeps the filter's own words. */
function withSessionNames(query: ListQuery, offered: readonly Offered[]): ListQuery {
  const names = new Map(offered.flatMap(sessionsIn).flatMap((session) => (session.address === null ? [] : [[session.address, sessionName(session)] as const])));
  const nameIn = (field: ListField): ListField => (field.key === SESSION ? { ...field, name: (value: string) => names.get(value) ?? valueName(field, value) } : field);
  const fields = query.fields.map(nameIn);
  return { ...query, fields, narrowing: fields };
}

const LIST_HEADING = 'threads-heading';
const USER_HEADING = 'user-messages-heading';
const SECTION_HEADING = 'mb-2 text-base font-semibold text-fg';
const NEWEST_FIRST: TableSort = { key: 'changed_at', desc: true };

const NoMessages = () => (
  <p className="flex items-center gap-2 text-sm text-fg-muted" data-no-messages="">
    <CommentDiscussionIcon size={16} aria-hidden="true" className="shrink-0" />
    No messages yet. Messages are the notices, requests and answers that sessions send each other, and what you send to all of them.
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

function OpenThread({ id, onCompose }: { id: string; onCompose: (from: Source) => void }) {
  return (
    <Loading q={useApi<MessageThreadDetail>(threadPath(id))}>
      {(detail) => (detail.thread.sender.is_user ? <UserMessage thread={detail.thread} message={detail.messages[0]!} onCompose={onCompose} /> : <Thread detail={detail} />)}
    </Loading>
  );
}

const MessageAll = ({ onPress }: { onPress: () => void }) => (
  <Button variant="primary" leadingVisual={PaperAirplaneIcon} className="self-start" data-tour="message-all" onClick={onPress}>
    Message all bros
  </Button>
);

const changedLast = (threads: readonly MessageThread[]): MessageThread | undefined => [...threads].sort((a, b) => b.changed_at.localeCompare(a.changed_at))[0];

export function MessagesView({ id }: { id: string | undefined }) {
  const params = useListParams();
  const query = useListQuery(MESSAGE_FILTERS, NEWEST_FIRST);
  const asked = new URLSearchParams([...fieldParams(MESSAGE_FILTERS, query.choice), ...(query.needle ? [['q', query.needle] as [string, string]] : [])]).toString();
  const path = asked === '' ? 'messages' : `messages?${asked}`;
  const list = useApiPages<MessageThreads>(path, { enabled: true });
  const pages = list.data?.pages;
  // A thread that changes between two reads moves up, so the next page can hold one already shown.
  const threads = useMemo(() => [...new Map((pages ?? []).flatMap((page) => page.rows).map((thread) => [thread.id, thread])).values()], [pages]);
  const openId = useOpenThread(id, path, list.isPlaceholderData ? undefined : changedLast([...(pages?.at(-1)?.from_user ?? []), ...threads.slice(0, 1)])?.id);
  const pane = useRef<HTMLDivElement>(null);
  const shownId = useRef(id);
  useEffect(() => {
    if (shownId.current === id) return;
    shownId.current = id;
    if (id !== undefined && pane.current && pane.current.getBoundingClientRect().top < 0) pane.current.scrollIntoView({ block: 'start' });
  }, [id]);
  const root = useRef<HTMLDivElement>(null);
  const focusNext = useRef<HTMLElement | null>(null);
  const [composing, setComposing] = useState<{ from: Source | null } | null>(null);
  const compose = (from: Source | null) => {
    focusNext.current = document.activeElement as HTMLElement | null;
    setComposing({ from });
  };
  const showSent = (sent: string) => {
    // What opened the dialog may go with the message it stood on.
    focusNext.current = root.current;
    setComposing(null);
    window.location.hash = queryHref({}, threadPath(sent));
  };
  return (
    <div ref={root} tabIndex={-1} className="outline-none">
      <Loading q={list}>
        {({ pages: read }) => {
          const { total, offered, from_user: fromUser } = read.at(-1)!;
          if (total === 0) {
            return (
              <div className="flex flex-col gap-3">
                <MessageAll onPress={() => compose(null)} />
                <NoMessages />
              </div>
            );
          }
          const named = withSessionNames(query, offered);
          return (
            <div className="tmb-card grid grid-cols-[minmax(0,1fr)] md:grid-cols-[19rem_minmax(0,1fr)]" data-messages="">
              <div
                data-scrollspy-skip=""
                data-message-lists=""
                className={`${id === undefined ? 'flex' : 'hidden md:flex'} z-10 flex-col gap-3 p-3 md:sticky md:top-0 md:max-h-[calc(100dvh-var(--tmb-dock-clearance))] md:self-start`}
              >
                <MessageAll onPress={() => compose(null)} />
                <FilterBar list={named} rows={offered} searchLabel="Search messages" searchPlaceholder="Search the text of messages" />
                <div className="min-h-0 space-y-4 md:overflow-y-auto">
                  {fromUser.length > 0 && (
                    <section aria-labelledby={USER_HEADING}>
                      <h2 id={USER_HEADING} className={SECTION_HEADING}>To all bros</h2>
                      <UserMessageList threads={fromUser} openId={openId} />
                    </section>
                  )}
                  <section aria-labelledby={LIST_HEADING} data-tour="message-threads">
                    <h2 id={LIST_HEADING} className={SECTION_HEADING}>Between sessions</h2>
                    {threads.length === 0 ? <FilteredEmpty list={named} noun={fromUser.length === 0 ? 'messages' : 'messages between sessions'} /> : <ThreadList threads={threads} openId={openId} />}
                    {list.hasNextPage && (
                      <div className="mt-3 flex justify-center">
                        <Button data-show-more="" onClick={() => void list.fetchNextPage()} disabled={list.isFetchingNextPage || list.isPlaceholderData}>
                          Show more
                        </Button>
                      </div>
                    )}
                  </section>
                </div>
              </div>
              <div ref={pane} className={`${id === undefined ? 'hidden md:block' : ''} min-w-0 scroll-mt-4 border-(--tmb-line) p-4 md:border-l`} data-tour="open-thread">
                <div className="mb-4 md:hidden">
                  <BackButton page="messages" params={Object.fromEntries(params)} />
                </div>
                {openId !== undefined && <OpenThread key={openId} id={openId} onCompose={compose} />}
              </div>
            </div>
          );
        }}
      </Loading>
      {composing !== null && <MessageDialog from={composing.from} onClose={() => setComposing(null)} onSent={showSent} returnFocus={() => focusNext.current} />}
    </div>
  );
}
