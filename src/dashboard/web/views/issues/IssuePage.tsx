import { useCallback, useRef, useState } from 'react';
import type { IssueDetail, IssueWrite } from '../../api/index.ts';
import { AuthorLine, authorOf, Badge, TaskPullRequest, TraceLink } from '../../shared/index.ts';
import { Button, RelativeTime } from '../../ui/index.ts';
import { TasksSection } from '../tasks/index.ts';
import { Comments, DESCRIPTION } from './Comments.tsx';
import { Composer } from './Composer.tsx';
import { ConflictDialog } from './ConflictDialog.tsx';
import { type Asked, askedBy } from './conflicts.ts';
import { IssueEditor } from './IssueEditor.tsx';
import { MirroredFrom, openedAt } from './remote.tsx';
import { useRemoteEdits } from './RemoteEdits.tsx';
import { Sidebar } from './Sidebar.tsx';
import { TicksToConfirm } from './TicksToConfirm.tsx';
import { WaitingChanges } from './WaitingChanges.tsx';

/** An opened form, with an id of its own, so that a late answer reaches only the form whose save it settles. */
interface OpenForm {
  id: symbol;
  /** An answer that sends the form's save again is on its way. */
  isAnswering: boolean;
}

export function IssuePage({ id, detail }: { id: string; detail: IssueDetail }) {
  const [form, setForm] = useState<OpenForm | null>(null);
  const [asked, setAsked] = useState<(Asked & { formId?: symbol }) | null>(null);
  const page = useRef<HTMLDivElement>(null);
  // A conflict met while another is being answered stays on the issue as one to choose.
  const onRefused = useCallback((error: Error, write?: IssueWrite, formId?: symbol) => {
    const refused = askedBy(error, write);
    setAsked((open) => open ?? (refused && { ...refused, formId }));
  }, []);
  const closeDialog = useCallback(() => setAsked(null), []);
  const setAskedForm = (next: OpenForm | null) => setForm((open) => (open && open.id === asked?.formId ? next : open));
  const closeAskedForm = () => setAskedForm(null);
  const holdAskedForm = (isAnswering: boolean) => asked?.formId && setAskedForm({ id: asked.formId, isAnswering });
  // These may come after the dialog was closed, when another one may be open.
  const endAnswered = () => {
    setAsked((open) => (open === asked ? null : open));
    // Until then the form was the only place that held the refused save.
    if (asked?.unwritten) closeAskedForm();
  };
  const endKept = () => {
    closeAskedForm();
    setAsked((open) => (open && open === asked ? { ...open, unwritten: undefined } : open));
  };
  const { markOn, dialog } = useRemoteEdits(id, detail.remote_edits, () => page.current?.querySelector<HTMLElement>('[data-edit-issue]') ?? null);
  const { issue, comments, decision_in_force: inForce } = detail;
  const author = authorOf(issue);
  const open = issue['state'] === 'open';
  const pullRequestOf = new Map(detail.task_groups.flatMap((group) => group.tasks.map((task) => [task.id, group.pull_request] as const)));
  const tasks = detail.task_groups.flatMap((group) => group.tasks).sort((a, b) => (a.id < b.id ? -1 : 1));
  return (
    <div ref={page} className="space-y-6">
      {asked && (
        <ConflictDialog
          id={id}
          detail={detail}
          asked={asked}
          onClose={closeDialog}
          onSending={holdAskedForm}
          onAnswered={endAnswered}
          onKept={endKept}
          returnFocus={(dismissed) => (dismissed && !asked.unwritten && page.current?.querySelector<HTMLElement>('[data-waiting-change] button')) || (page.current?.querySelector<HTMLElement>('[data-edit-issue], [data-edit-body]') ?? null)}
        />
      )}
      {dialog}
      {form ? (
        <IssueEditor id={id} detail={detail} isAnswering={form.isAnswering} onRefused={(error, write) => onRefused(error, write, form.id)} onDone={() => setForm((open) => (open?.id === form.id ? null : open))} />
      ) : (
        <div className="space-y-2 border-b border-(--borderColor-default) pb-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h2 className="min-w-0 text-2xl leading-tight break-words text-fg md:text-[32px]">{String(issue['title'])}</h2>
            {markOn(id, 'title')}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
            <Badge value={issue['status'] || (open ? 'open' : 'closed')} size="medium">{issue['status'] ? undefined : open ? 'Open' : 'Closed'}</Badge>
            {issue['locked'] === 1 && <Badge value="locked" size="medium">{issue['lock_reason'] ? `Locked: ${String(issue['lock_reason'])}` : 'Locked'}</Badge>}
            <span>
              opened <RelativeTime value={openedAt(issue)} /> by {author === null ? '—' : <AuthorLine author={author} inText />}
            </span>
            <MirroredFrom row={issue} />
            <TraceLink kind="issue" id={id} />
            <Button size="small" className="ml-auto" data-edit-issue="" onClick={() => setForm({ id: Symbol(), isAnswering: false })}>Edit</Button>
          </div>
        </div>
      )}
      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_256px]">
        <div className="min-w-0 space-y-8">
          <WaitingChanges id={id} detail={detail} onChoose={setAsked} />
          <Comments
            key={id}
            issue={issue}
            comments={comments}
            inForce={inForce}
            below={(entryId) =>
              entryId === DESCRIPTION ? (
                <>
                  {markOn(id)}
                  <TicksToConfirm id={id} ticks={detail.ticks_to_confirm} />
                </>
              ) : (
                markOn(entryId)
              )
            }
          >
            <Composer id={id} open={open} issue={issue} kept={detail.pending.find((change) => change.field === 'state')} onRefused={onRefused} />
          </Comments>
          <TasksSection tasks={tasks} usage={detail.tasks_usage} workOf={(task) => <TaskPullRequest pullRequest={pullRequestOf.get(task.id) ?? null} />} none="No task is recorded for this issue yet." />
        </div>
        <Sidebar key={id} detail={detail} onRefused={onRefused} />
      </div>
    </div>
  );
}
