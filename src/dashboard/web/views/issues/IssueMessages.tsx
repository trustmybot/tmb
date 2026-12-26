import { type MessageThreads, useApi } from '../../api/index.ts';
import { ENTITY_LINK, pageHref } from '../../shared/index.ts';
import { ThreadState, threadTitle } from '../messages/index.ts';
import { Section } from './Section.tsx';

/** The threads between sessions about this issue; nothing while there is none. */
export function IssueMessages({ issueId }: { issueId: string }) {
  const { data } = useApi<MessageThreads>(`messages?issue=${encodeURIComponent(issueId)}`);
  if (data === undefined || data.rows.length === 0) return null;
  const { rows, matching } = data;
  return (
    <Section title="Messages">
      <ul className="space-y-2.5">
        {rows.map((thread) => (
          <li key={thread.id}>
            <a href={pageHref(`broadcast/${thread.id}`)} className={`${ENTITY_LINK} line-clamp-2 break-words text-fg`}>
              {threadTitle(thread)}
            </a>
            <span className="mt-0.5 block text-fg-muted">
              <ThreadState thread={thread} />
            </span>
          </li>
        ))}
      </ul>
      {matching > rows.length && <p className="mt-2 text-fg-muted">and {matching - rows.length} more</p>}
    </Section>
  );
}
