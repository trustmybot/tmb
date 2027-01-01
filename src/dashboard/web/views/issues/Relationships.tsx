import { useState } from 'react';
import { XIcon } from '@primer/octicons-react';
import { useApi, useIssueLinkWrite, type IssueDetail, type IssueLinkKind, type LinkedIssue, type Row } from '../../api/index.ts';
import { ENTITY_LINK, FIELD, hrefFor, matchesSearch, repoRead, useUnsavedWork } from '../../shared/index.ts';
import { Button, ChoiceMenu, HoverHighlight, ProgressBar } from '../../ui/index.ts';
import { IssueStatusCircle } from './IssueStatusCircle.tsx';
import { Group, None, Section } from './Section.tsx';
import { WriteError } from './WriteError.tsx';

const MATCHES_SHOWN = 8;

type Relation = IssueLinkKind | 'sub_issue' | 'blocks';

/** `held` is the kind of the link the other issue holds to this one, for a relation written from that end. */
const RELATIONS: { value: Relation; name: string; held?: IssueLinkKind }[] = [
  { value: 'parent', name: 'Parent' },
  { value: 'sub_issue', name: 'Sub-issue', held: 'parent' },
  { value: 'blocked_by', name: 'Blocked by' },
  { value: 'blocks', name: 'Blocks', held: 'blocked_by' },
  { value: 'duplicate_of', name: 'Duplicate of' },
];

const STAGES = [
  { value: 'implementation', name: 'Implementation', hint: 'Its work cannot start' },
  { value: 'validation', name: 'Validation', hint: 'It cannot be accepted' },
  { value: 'integration', name: 'Integration', hint: 'It cannot be merged' },
];

/** An issue's circle before its title, centred on the title's first line. */
export const LeadingCircle = ({ issue }: { issue: Row }) => (
  <span className="flex h-[1lh] shrink-0 items-center">
    <IssueStatusCircle issue={issue} />
  </span>
);

function LinkRow({ link, relation, onRemove }: { link: LinkedIssue; relation: string; onRemove?: () => void }) {
  return (
    <li className="flex items-start gap-2">
      <LeadingCircle issue={link} />
      <span className="min-w-0 flex-1">
        <a href={hrefFor('issue', link.id)} className={`${ENTITY_LINK} break-words text-fg`}>
          {link.title}
        </a>
        {link.stage && <span className="block text-fg-muted">blocks {link.stage}</span>}
      </span>
      {onRemove && (
        <button
          type="button"
          data-hover-highlight-host=""
          aria-label={`Remove ${relation.toLowerCase()} ${link.title}`}
          className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-chip text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-(--tmb-teal)"
          onClick={onRemove}
        >
          <XIcon size={12} aria-hidden="true" />
          <HoverHighlight />
        </button>
      )}
    </li>
  );
}

function SubIssues({ issues, onRemove }: { issues: LinkedIssue[]; onRemove: (link: LinkedIssue) => void }) {
  const closed = issues.filter((i) => i.state === 'closed').length;
  return (
    <Group title="Sub-issues" aside={<span>{`${closed} of ${issues.length} closed`}</span>}>
      <ProgressBar value={closed} max={issues.length} label="Sub-issues closed" fill="tmb-tone-ok bg-(--tone)" className="mb-2 h-2!" />
      <ul className="space-y-1.5">
        {issues.map((i) => <LinkRow key={i.id} link={i} relation="Sub-issue" onRemove={() => onRemove(i)} />)}
      </ul>
    </Group>
  );
}

function AddLink({ issue, repo, onDone }: { issue: Row; repo: string | null; onDone: () => void }) {
  const [kind, setKind] = useState<Relation>('parent');
  const [stage, setStage] = useState('');
  const [search, setSearch] = useState('');
  useUnsavedWork(kind !== 'parent' || stage !== '' || search !== '');
  const issues = useApi<Row[]>(repoRead('issues', repo));
  const write = useIssueLinkWrite(String(issue['id']));
  const needle = search.trim().toLowerCase();
  const matches = needle === '' ? [] : (issues.data ?? []).filter((i) => i['id'] !== issue['id'] && matchesSearch(needle, [i['title']]));
  const blocking = kind === 'blocked_by' || kind === 'blocks';
  const add = (other: Row) => {
    const held = RELATIONS.find((r) => r.value === kind)?.held;
    const [holder, target] = held === undefined ? [issue, other] : [other, issue];
    const link = { kind: held ?? (kind as IssueLinkKind), target: String(target['id']), ...(blocking && stage !== '' ? { stage } : {}) };
    write.mutate({ holder, link: [link] }, { onSuccess: onDone });
  };
  return (
    <div className="mb-3 space-y-2">
      <WriteError error={write.error ?? issues.error} />
      <ChoiceMenu label="Relationship" options={RELATIONS} chosen={[kind]} onChange={([picked]) => setKind(picked as Relation)} />
      {blocking && <ChoiceMenu label="Blocked stage" none="No stage recorded" options={STAGES} chosen={stage === '' ? [] : [stage]} onChange={([picked]) => setStage(picked ?? '')} />}
      <input className={FIELD} type="search" aria-label="Search issues by title" placeholder="Search issues by title" autoFocus value={search} onChange={(e) => setSearch(e.target.value)} />
      {needle !== '' && issues.data && (
        <>
          <p role="status" className="text-fg-muted">
            {matches.length === 0 ? 'No issue has that in its title' : matches.length > MATCHES_SHOWN ? `The first ${MATCHES_SHOWN} of ${matches.length} issues; type more to narrow them` : 'Pick an issue to link it'}
          </p>
          <div data-hover-highlight-host="rows">
            <ul aria-label="Issues found" className="space-y-1">
              {matches.slice(0, MATCHES_SHOWN).map((i) => (
                <li key={String(i['id'])}>
                  <button
                    type="button"
                    data-hover-highlight-row=""
                    disabled={write.isPending}
                    className="flex w-full cursor-pointer items-start gap-2 rounded-inner px-2 py-1.5 text-left text-fg focus-visible:outline-2 focus-visible:outline-(--tmb-teal) disabled:cursor-not-allowed disabled:opacity-50"
                    onClick={() => add(i)}
                  >
                    <LeadingCircle issue={i} />
                    <span className="min-w-0 flex-1 break-words">{String(i['title'])}</span>
                  </button>
                </li>
              ))}
            </ul>
            <HoverHighlight />
          </div>
        </>
      )}
      {issues.isLoading && <p className="text-fg-muted">Loading…</p>}
    </div>
  );
}

/** The issues this one is linked to. A sub-issue and an issue it blocks hold the link themselves, so adding or removing one here changes that issue. */
export function Relationships({ issue, repo, relationships: { links, linked } }: { issue: Row; repo: string | null; relationships: IssueDetail['relationships'] }) {
  const [adding, setAdding] = useState<boolean>();
  const unlink = useIssueLinkWrite(String(issue['id']));
  const remove = (link: LinkedIssue) => unlink.mutate({ holder: issue, unlink: [{ kind: link.kind, target: link.id }] });
  const removeHeld = (link: LinkedIssue) => unlink.mutate({ holder: link, unlink: [{ kind: link.kind, target: String(issue['id']) }] });
  const own = (kind: IssueLinkKind, title: string) => {
    const rows = links.filter((l) => l.kind === kind);
    return rows.length > 0 && (
      <Group title={title}>
        <ul className="space-y-1.5">
          {rows.map((l) => <LinkRow key={l.id} link={l} relation={title} onRemove={() => remove(l)} />)}
        </ul>
      </Group>
    );
  };
  const others = (kind: IssueLinkKind, title: string, relation?: string) => {
    const rows = linked.filter((l) => l.kind === kind);
    return rows.length > 0 && (
      <Group title={title}>
        <ul className="space-y-1.5">
          {rows.map((l) => <LinkRow key={l.id} link={l} relation={relation ?? title} onRemove={relation === undefined ? undefined : () => removeHeld(l)} />)}
        </ul>
      </Group>
    );
  };
  const subIssues = linked.filter((l) => l.kind === 'parent');
  return (
    <Section
      title="Relationships"
      aside={
        adding ? (
          <Button size="small" variant="invisible" aria-label="Cancel adding a relationship" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        ) : (
          <Button size="small" variant="invisible" aria-label="Add a relationship" autoFocus={adding === false} onClick={() => setAdding(true)}>
            Add
          </Button>
        )
      }
    >
      {adding && <AddLink issue={issue} repo={repo} onDone={() => setAdding(false)} />}
      <WriteError error={unlink.error} />
      {own('parent', 'Parent')}
      {subIssues.length > 0 && <SubIssues issues={subIssues} onRemove={removeHeld} />}
      {own('blocked_by', 'Blocked by')}
      {others('blocked_by', 'Blocks', 'Blocked issue')}
      {own('duplicate_of', 'Duplicate of')}
      {others('duplicate_of', 'Duplicates')}
      {links.length + linked.length === 0 && <None />}
    </Section>
  );
}
