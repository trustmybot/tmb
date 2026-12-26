import type { ReactNode } from 'react';
import { CommentIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { Markdown, Label, RelativeTime } from '../../ui/index.ts';
import { authorName, Avatar } from '../../shared/index.ts';
import { openedAt } from './remote.tsx';

const SHORT_NOTE = 90;

export const isCompactNote = (c: Row) => {
  const body = String(c['body'] ?? '');
  return c['kind'] === 'note' && body.length < SHORT_NOTE && !body.includes('\n');
};

export function CommentCard({ author, verb, at, badge, body }: { author: string; verb: string; at: unknown; badge: ReactNode; body: string }) {
  return (
    <article className="relative flex gap-4 pb-4" data-comment>
      <span className="hidden shrink-0 sm:block">
        <Avatar author={author} />
      </span>
      <div className="tmb-card min-w-0 flex-1 overflow-hidden">
        <header className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-(--tmb-line) px-4 py-2 text-sm text-fg-muted">
          <span className="flex sm:hidden">
            <Avatar author={author} size="small" />
          </span>
          <span className="font-semibold text-fg">{authorName(author)}</span>
          <span>
            {verb} <RelativeTime value={at} />
          </span>
          <span className="ml-auto flex items-center gap-2">
            {badge}
          </span>
        </header>
        {body.trim() ? <Markdown className="p-4">{body}</Markdown> : <p className="p-4 text-sm text-fg-muted italic">No description provided.</p>}
      </div>
    </article>
  );
}

function TimelineEvent({ c }: { c: Row }) {
  return (
    <div className="relative flex items-center gap-3 pb-4 text-sm text-fg-muted sm:pl-14">
      <span className="grid size-8 shrink-0 place-items-center tmb-control rounded-inner">
        <CommentIcon size={16} aria-hidden="true" />
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 break-words">
        <Avatar author={String(c['author'])} size="small" />
        <span className="font-semibold text-fg">{authorName(String(c['author']))}</span>
        <span>{String(c['body'])}</span>
        <RelativeTime value={c['created_at']} />
      </span>
    </div>
  );
}

export function Timeline({ comments, inForce = null }: { comments: Row[]; inForce?: unknown }) {
  if (comments.length === 0) return null;
  return (
    <div className="relative">
      <div aria-hidden="true" className="absolute inset-y-0 left-[15px] w-0.5 bg-(--tmb-line) sm:left-[71px]" />
      {comments.map((c) =>
        isCompactNote(c) ? (
          <TimelineEvent key={String(c['id'])} c={c} />
        ) : (
          <CommentCard
            key={String(c['id'])}
            author={String(c['author'])}
            verb={c['kind'] === 'decision' ? 'recorded a decision' : c['kind'] === 'comment' ? 'commented on the remote' : 'added a note'}
            at={openedAt(c)}
            badge={
              c['kind'] === 'decision' ? (
                <Label data-tour={c['id'] === inForce ? undefined : 'earlier-decision'} variant={c['id'] === inForce ? 'success' : 'secondary'}>{c['id'] === inForce ? 'Newest decision' : 'Earlier decision'}</Label>
              ) : (
                <Label variant="secondary">{c['kind'] === 'comment' ? 'mirrored comment' : 'note'}</Label>
              )
            }
            body={String(c['body'] ?? '')}
          />
        ),
      )}
    </div>
  );
}
