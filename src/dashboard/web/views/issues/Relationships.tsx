import { useState } from 'react';
import { XIcon } from '@primer/octicons-react';
import { useApi, useIssueWrite, type IssueDetail, type IssueLinkKind, type LinkedIssue, type Row } from '../../api/index.ts';
import { Badge, ENTITY_LINK, FIELD, hrefFor, matchesSearch, repoRead } from '../../shared/index.ts';
import { Button, ChoiceMenu, ProgressBar } from '../../ui/index.ts';
import { Group, None, Section } from './Section.tsx';
import { WriteError } from './WriteError.tsx';

const MATCHES_SHOWN = 8;

const LINK_KINDS: { value: IssueLinkKind; name: string }[] = [
  { value: 'parent', name: 'Parent' },
  { value: 'blocked_by', name: 'Blocked by' },
  { value: 'duplicate_of', name: 'Duplicate of' },
];

const STAGES = [
  { value: 'implementation', name: 'Implementation', hint: 'Its work cannot start' },
  { value: 'validation', name: 'Validation', hint: 'It cannot be accepted' },
  { value: 'integration', name: 'Integration', hint: 'It cannot be merged' },
];

function LinkRow({ link, relation, onRemove }: { link: LinkedIssue; relation: string; onRemove?: () => void }) {
  return (
    <li className="flex items-start gap-2">
      <span className="min-w-0 flex-1">
        <a href={hrefFor('issue', link.id)} className={`${ENTITY_LINK} break-words text-fg`}>
          {link.title}
        </a>
        {link.stage && <span className="block text-fg-muted">blocks {link.stage}</span>}
      </span>
      <Badge value={link.state} />
      {onRemove && (
        <button
          type="button"
          aria-label={`Remove ${relation.toLowerCase()} ${link.title}`}
          className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-chip text-fg-muted hover:bg-(--tmb-surface-hover) hover:text-fg focus-visible:outline-2 focus-visible:outline-(--tmb-teal)"
          onClick={onRemove}
        >
          <XIcon size={12} aria-hidden="true" />
        </button>
      )}
    </li>
  );
}

function SubIssues({ issues }: { issues: LinkedIssue[] }) {
  const closed = issues.filter((i) => i.state === 'closed').length;
  return (
    <Group title="Sub-issues" aside={<span>{`${closed} of ${issues.length} closed`}</span>}>
      <ProgressBar value={closed} max={issues.length} label="Sub-issues closed" fill="tmb-tone-ok bg-(--tone)" className="mb-2 h-2!" />
      <ul className="space-y-1.5">
        {issues.map((i) => <LinkRow key={i.id} link={i} relation="Sub-issue" />)}
      </ul>
    </Group>
  );
}

function AddLink({ issue, repo, onDone }: { issue: Row; repo: string | null; onDone: () => void }) {
  const [kind, setKind] = useState<IssueLinkKind>('parent');
  const [stage, setStage] = useState('');
  const [search, setSearch] = useState('');
  const issues = useApi<Row[]>(repoRead('issues', repo));
  const write = useIssueWrite(String(issue['id']), 'edit');
  const needle = search.trim().toLowerCase();
  const matches = needle === '' ? [] : (issues.data ?? []).filter((i) => i['id'] !== issue['id'] && matchesSearch(needle, [i['title']]));
  const add = (target: unknown) =>
    write.mutate({ updated_at: issue['updated_at'], link: [{ kind, target, ...(kind === 'blocked_by' && stage !== '' ? { stage } : {}) }] }, { onSuccess: onDone });
  return (
    <div className="mb-3 space-y-2">
      <WriteError error={write.error ?? issues.error} />
      <ChoiceMenu label="Relationship" options={LINK_KINDS} chosen={[kind]} onChange={([picked]) => setKind(picked as IssueLinkKind)} />
      {kind === 'blocked_by' && <ChoiceMenu label="Blocked stage" none="No stage recorded" options={STAGES} chosen={stage === '' ? [] : [stage]} onChange={([picked]) => setStage(picked ?? '')} />}
      <input className={FIELD} type="search" aria-label="Search issues by title" placeholder="Search issues by title" autoFocus value={search} onChange={(e) => setSearch(e.target.value)} />
      {needle !== '' && issues.data && (
        <>
          <p role="status" className="text-fg-muted">
            {matches.length === 0 ? 'No issue has that in its title' : matches.length > MATCHES_SHOWN ? `The first ${MATCHES_SHOWN} of ${matches.length} issues; type more to narrow them` : 'Pick an issue to link it'}
          </p>
          <ul aria-label="Issues found" className="space-y-1">
            {matches.slice(0, MATCHES_SHOWN).map((i) => (
              <li key={String(i['id'])}>
                <button
                  type="button"
                  disabled={write.isPending}
                  className="flex w-full cursor-pointer items-start gap-2 rounded-inner px-2 py-1.5 text-left text-fg hover:bg-(--tmb-surface-hover) focus-visible:outline-2 focus-visible:outline-(--tmb-teal) disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => add(i['id'])}
                >
                  <span className="min-w-0 flex-1 break-words">{String(i['title'])}</span>
                  <Badge value={i['state']} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {issues.isLoading && <p className="text-fg-muted">Loading…</p>}
    </div>
  );
}

/** The issues this one is linked to. Its own links can be added and removed here; the ones other issues hold to it are changed on those issues. */
export function Relationships({ issue, repo, relationships: { links, linked } }: { issue: Row; repo: string | null; relationships: IssueDetail['relationships'] }) {
  const [adding, setAdding] = useState<boolean>();
  const unlink = useIssueWrite(String(issue['id']), 'edit');
  const remove = (link: LinkedIssue) => unlink.mutate({ updated_at: issue['updated_at'], unlink: [{ kind: link.kind, target: link.id }] });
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
  const others = (kind: IssueLinkKind, title: string) => {
    const rows = linked.filter((l) => l.kind === kind);
    return rows.length > 0 && (
      <Group title={title}>
        <ul className="space-y-1.5">
          {rows.map((l) => <LinkRow key={l.id} link={l} relation={title} />)}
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
      {subIssues.length > 0 && <SubIssues issues={subIssues} />}
      {own('blocked_by', 'Blocked by')}
      {others('blocked_by', 'Blocks')}
      {own('duplicate_of', 'Duplicate of')}
      {others('duplicate_of', 'Duplicates')}
      {links.length + linked.length === 0 && <None />}
    </Section>
  );
}
