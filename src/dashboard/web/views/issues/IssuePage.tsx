import { useCallback, useRef, useState } from 'react';
import type { IssueDetail, IssueWrite } from '../../api/index.ts';
import { authorName, Badge } from '../../shared/index.ts';
import { Button, Label, RelativeTime } from '../../ui/index.ts';
import { Composer } from './Composer.tsx';
import { ConflictDialog } from './ConflictDialog.tsx';
import { type Asked, askedBy } from './conflicts.ts';
import { IssueEditor } from './IssueEditor.tsx';
import { LinkedPullRequests } from './LinkedPullRequests.tsx';
import { MirroredFrom, openedAt } from './remote.tsx';
import { Sidebar } from './Sidebar.tsx';
import { CommentCard, Timeline } from './Timeline.tsx';
import { WaitingChanges } from './WaitingChanges.tsx';

export function IssuePage({ id, detail }: { id: string; detail: IssueDetail }) {
  const [editing, setEditing] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const page = useRef<HTMLDivElement>(null);
  // A conflict met while another is being answered stays on the issue as one to choose.
  const onRefused = useCallback((error: Error, write?: IssueWrite) => setAsked((open) => open ?? askedBy(error, write)), []);
  const closeDialog = useCallback(() => setAsked(null), []);
  const endAnswered = () => {
    closeDialog();
    // Until then the form was the only place that held the refused save.
    if (asked?.unwritten) setEditing(false);
  };
  const { issue, comments, decision_in_force: inForce } = detail;
  const open = issue['state'] === 'open';
  const count = comments.length;
  return (
    <div ref={page} className="space-y-6">
      {asked && (
        <ConflictDialog
          id={id}
          detail={detail}
          asked={asked}
          onClose={closeDialog}
          onAnswered={endAnswered}
          returnFocus={(dismissed) => (dismissed && !asked.unwritten && page.current?.querySelector<HTMLElement>('[data-waiting-change] button')) || (page.current?.querySelector<HTMLElement>('[data-edit-issue], [data-edit-body]') ?? null)}
        />
      )}
      {editing ? (
        <IssueEditor id={id} detail={detail} onRefused={onRefused} onDone={() => setEditing(false)} />
      ) : (
        <div className="space-y-2 border-b border-(--borderColor-default) pb-4">
          <h2 className="text-2xl leading-tight break-words text-fg md:text-[32px]">{String(issue['title'])}</h2>
          <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            <Badge value={issue['status'] || (open ? 'open' : 'closed')} size="medium">{issue['status'] ? undefined : open ? 'Open' : 'Closed'}</Badge>
            {issue['locked'] === 1 && <Badge value="locked" size="medium">{issue['lock_reason'] ? `Locked: ${String(issue['lock_reason'])}` : 'Locked'}</Badge>}
            <span>
              opened <RelativeTime value={openedAt(issue)} /> by {authorName(String(issue['author'] ?? '—'))} · {count} {count === 1 ? 'entry' : 'entries'}
            </span>
            <MirroredFrom row={issue} />
            <Button size="small" className="ml-auto" data-edit-issue="" onClick={() => setEditing(true)}>Edit</Button>
          </div>
        </div>
      )}
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_256px]">
        <div className="min-w-0">
          <WaitingChanges id={id} detail={detail} onChoose={setAsked} />
          <CommentCard
            author={String(issue['author'] ?? '')}
            verb="opened"
            at={openedAt(issue)}
            badge={<Label variant="secondary">Author</Label>}
            body={String(issue['body'] ?? '')}
          />
          <LinkedPullRequests groups={detail.task_groups} />
          <Timeline comments={comments} inForce={inForce} />
          <Composer id={id} open={open} issue={issue} kept={detail.pending.find((change) => change.field === 'state')} onRefused={onRefused} />
        </div>
        <Sidebar key={id} detail={detail} onRefused={onRefused} />
      </div>
    </div>
  );
}
