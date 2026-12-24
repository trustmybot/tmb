import { useEffect, useRef, useState } from 'react';
import { MilestoneIcon, PlusIcon } from '@primer/octicons-react';
import { isStale, type Milestone, type MilestoneChange, useMilestoneWrite } from '../../api/index.ts';
import { BackButton, ENTITY_LINK, goQuery, inRepo, Loading, pageHref, RemoteLink, useChosenRepo, useHashParam, useRepoRead } from '../../shared/index.ts';
import { Blankslate, Box, BoxRow, Button, Flash } from '../../ui/index.ts';
import { SegmentedControl } from '../code/index.ts';
import { WriteError } from '../issues/index.ts';
import { MilestoneDue } from './MilestoneDue.tsx';
import { EditMilestone, NewMilestone } from './MilestoneForm.tsx';
import { MilestoneProgress } from './MilestoneProgress.tsx';

const STATE_PARAM = 'state';
const STATES = [
  { value: 'open', name: 'Open' },
  { value: 'closed', name: 'Closed' },
] as const;

type StateChange = Exclude<MilestoneChange['action'], 'edit'>;
const DONE_WORDS: Readonly<Record<StateChange, string>> = { close: 'closed', reopen: 'reopened' };

export function MilestonesView() {
  const q = useRepoRead<Milestone[]>('milestones');
  // Undefined until the form was first open: focus comes back to the button once it closes, not on the page's first showing.
  const [creating, setCreating] = useState<boolean>();
  const [created, setCreated] = useState<string | null>(null);
  const showCreated = (title: string) => {
    setCreating(false);
    setCreated(title);
    goQuery({ [STATE_PARAM]: null });
  };
  return (
    <div className="space-y-4">
      <BackButton page="issues" />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div data-tour="milestones" className="space-y-1">
          <h2 className="text-xl font-normal text-fg">Milestones</h2>
          <p className="text-sm text-fg-muted">A milestone is a group of issues to finish together. To put an issue in one, edit the issue.</p>
        </div>
        {!creating && (
          <Button
            data-tour="new-milestone"
            variant="primary"
            leadingVisual={PlusIcon}
            className="min-h-(--tmb-ctl-h)"
            autoFocus={creating === false}
            onClick={() => {
              setCreated(null);
              setCreating(true);
            }}
          >
            New milestone
          </Button>
        )}
      </div>
      <p role="status" className="sr-only">
        {created !== null && `The milestone ${created} was created.`}
      </p>
      {creating && <NewMilestone onCreated={showCreated} onCancel={() => setCreating(false)} />}
      {q.data && <WriteError error={q.error} />}
      {/* A list once read stays through a failed refresh, so an edit under way in it is not lost. */}
      <Loading q={{ data: q.data, error: q.data ? null : q.error }}>{(milestones) => <MilestoneList milestones={milestones} />}</Loading>
    </div>
  );
}

function MilestoneList({ milestones }: { milestones: Milestone[] }) {
  const repo = useChosenRepo();
  const state = useHashParam(STATE_PARAM) === 'closed' ? 'closed' : 'open';
  const change = useMilestoneWrite();
  /** By milestone id: true while its form is open, false once it closed. */
  const [editing, setEditing] = useState<Readonly<Record<string, boolean>>>({});
  const countOf = (wanted: string) => milestones.filter((m) => m.state === wanted).length;
  // A milestone closed elsewhere while its form is open stays, so what was typed is not lost.
  const shown = milestones.filter((m) => m.state === state || editing[m.id]);
  const segments = STATES.map(({ value, name }) => ({ value, label: `${name} ${countOf(value)}` }));
  const changed = change.variables;
  const changedTitle = milestones.find((m) => m.id === changed?.id)?.title ?? 'The milestone';
  const changedWord = changed && changed.action !== 'edit' ? DONE_WORDS[changed.action] : '';
  const stale = isStale(change.error);
  return (
    <>
      <SegmentedControl
        label="Milestones by state"
        segments={segments}
        value={state}
        onChange={(next) => {
          setEditing({});
          change.reset();
          goQuery({ [STATE_PARAM]: next === 'open' ? null : next });
        }}
      />
      <div role="status">
        {stale && (
          <Flash variant="warning">
            {changedTitle} changed elsewhere, so it was not {changedWord}. This page now shows it as it is.
          </Flash>
        )}
        {change.isSuccess && <span className="sr-only">{changedTitle} was {changedWord}. Its issues are as they were.</span>}
      </div>
      <Box>
        {shown.length === 0 ? (
          <Blankslate icon={MilestoneIcon} heading={inRepo(state === 'open' ? 'No Open Milestones' : 'No Closed Milestones', repo)} />
        ) : (
          <ul>
            {shown.map((m) => (
              <li key={m.id} className="border-t border-(--tmb-line) first:border-t-0">
                <BoxRow data-milestone={m.id}>
                  {editing[m.id] ? (
                    <EditMilestone milestone={m} onDone={() => setEditing((held) => ({ ...held, [m.id]: false }))} />
                  ) : (
                    <MilestoneRow
                      milestone={m}
                      showRepo={repo === null}
                      wasEdited={editing[m.id] === false}
                      busy={change.isPending}
                      error={stale || changed?.id !== m.id ? null : change.error}
                      onEdit={() => setEditing((held) => ({ ...held, [m.id]: true }))}
                      onChange={(action) => change.mutate({ id: m.id, updated_at: m.updated_at, action })}
                    />
                  )}
                </BoxRow>
              </li>
            ))}
          </ul>
        )}
      </Box>
    </>
  );
}

interface MilestoneRowProps {
  milestone: Milestone;
  showRepo: boolean;
  wasEdited: boolean;
  busy: boolean;
  error: Error | null;
  onEdit: () => void;
  onChange: (action: StateChange) => void;
}

function MilestoneRow({ milestone, showRepo, wasEdited, busy, error, onEdit, onChange }: MilestoneRowProps) {
  const { title, state } = milestone;
  const [confirming, setConfirming] = useState<boolean>();
  return (
    <div className="space-y-3">
      <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <h3 className="text-base font-semibold wrap-anywhere text-fg">
            <a href={pageHref(`milestones/${encodeURIComponent(milestone.id)}`)} className={ENTITY_LINK}>
              {title}
            </a>
          </h3>
          {showRepo && milestone.repo !== null && <p className="text-xs text-fg-muted">{milestone.repo}</p>}
          <MilestoneDue milestone={milestone} />
          {milestone.description && <p className="line-clamp-3 text-sm wrap-anywhere whitespace-pre-line text-fg-muted">{milestone.description}</p>}
        </div>
        <div className="min-w-0 space-y-3">
          <MilestoneProgress milestone={milestone} />
          {milestone.mirrored ? (
            <p className="text-sm">
              <RemoteLink href={remotePage(milestone)}>Change it on GitHub</RemoteLink>
            </p>
          ) : (
            !confirming && (
              <div className="flex flex-wrap gap-2">
                <Button size="small" aria-label={`Edit ${title}`} autoFocus={wasEdited} disabled={busy} onClick={onEdit}>
                  Edit
                </Button>
                {state === 'open' ? (
                  <Button size="small" aria-label={`Close ${title}`} autoFocus={confirming === false} disabled={busy} onClick={() => setConfirming(true)}>
                    Close
                  </Button>
                ) : (
                  <Button size="small" aria-label={`Reopen ${title}`} disabled={busy} onClick={() => onChange('reopen')}>
                    Reopen
                  </Button>
                )}
              </div>
            )
          )}
        </div>
      </div>
      <WriteError error={error} />
      {confirming && state === 'open' && !milestone.mirrored && (
        <ConfirmClose
          milestone={milestone}
          busy={busy}
          onConfirm={() => {
            setConfirming(false);
            onChange('close');
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  );
}

/** The remote's list of milestones: the record does not hold a milestone's own address there. */
const remotePage = ({ remote, state }: Milestone) => (remote === null ? null : `https://${remote}/milestones${state === 'closed' ? '?state=closed' : ''}`);

function ConfirmClose({ milestone: { title, open_issues: open }, busy, onConfirm, onCancel }: { milestone: Milestone; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => region.current?.focus(), []);
  return (
    <div ref={region} tabIndex={-1} role="group" aria-label={`Confirm closing ${title}`} className="rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)">
      <Flash variant="warning">
        <div className="space-y-3">
          <p className="wrap-anywhere">
            Close {title}? Its issues stay as they are
            {open > 0 && `: ${open === 1 ? 'the 1 open issue stays open' : `the ${open} open issues stay open`}`}. You can reopen the milestone later.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={onConfirm}>
              Close milestone
            </Button>
            <Button disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
      </Flash>
    </div>
  );
}
