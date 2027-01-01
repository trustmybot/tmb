// The Comments container of an issue's page: its description, then its decisions, notes and mirrored comments, each folded to its first line.
import { PersonIcon } from '@primer/octicons-react';
import { type ReactNode, useState } from 'react';
import type { Actor, Row } from '../../api/index.ts';
import {
  applyFilters, type Author, AuthorChip, AuthorName, authorOf, authorText, Badge, entryHref, ENTRY_PARAM, EntryRow, exactCount, facetOptions, type FilterField, FilterMenu, isUserLogin, MARKER, namedAuthor, TraceLink, USER, useListParams,
} from '../../shared/index.ts';
import { firstLine, HoverHighlight, Label, type LabelVariant, Markdown, RelativeTime } from '../../ui/index.ts';
import { Section } from '../tasks/index.ts';
import { participantKey, participantsOf } from './participants.ts';
import { openedAt } from './remote.tsx';

/** The id of the description's entry, which is no comment of the record. */
export const DESCRIPTION = 'description';
/** The author filter on glass of its own, as high as the small button beside it; it rises over the entries while its menu is open. */
const FILTER_FRAME = 'tmb-control flex [--tmb-bar-button:calc(var(--control-small-size)-2px)] has-[[aria-expanded=true]]:z-10';
const SHORT_NOTE = 90;
const NO_DESCRIPTION = 'No description provided.';
const NO_TEXT = 'No text to show';

type Comment = { id: string; kind: ReactNode; author: Author; at: unknown; body: string; folds: boolean; isDecision: boolean };

const KIND_NAME: Readonly<Record<string, string>> = { note: 'Note', comment: 'Mirrored comment' };

function Kind({ of, inForce }: { of: Row; inForce: unknown }) {
  if (of['kind'] !== 'decision') return <Label variant="secondary">{KIND_NAME[String(of['kind'])] ?? String(of['kind'])}</Label>;
  const isNewest = of['id'] === inForce;
  const variant: LabelVariant = isNewest ? 'success' : 'secondary';
  return (
    <>
      <Label data-tour={isNewest ? undefined : 'earlier-decision'} variant={variant}>
        {isNewest ? 'Newest decision' : 'Earlier decision'}
      </Label>
      {of['link_status'] ? <Badge value={of['link_status']} /> : null}
    </>
  );
}

/** Whether a note's first line, as plain text, is all of it, so that there is nothing to open. */
export const isCompactNote = (row: Row): boolean => {
  const body = String(row['body'] ?? '').trim();
  return row['kind'] === 'note' && body.length < SHORT_NOTE && firstLine(body) === body;
};

const writerOf = (row: Row): Author => authorOf(row) ?? namedAuthor('');

function filterAuthorOf(row: Row): Author | null {
  const actor = row['created_by'] as Actor | null | undefined;
  if (actor?.kind !== 'tmb' || !actor.remote) return authorOf(row);
  return namedAuthor(isUserLogin(actor.remote) ? USER : `@${actor.remote}`);
}

const byTime = (a: Row, b: Row) => Date.parse(String(openedAt(a))) - Date.parse(String(openedAt(b))) || (String(a['id']) < String(b['id']) ? -1 : 1);

function CommentEntry({ comment: { id, kind, author, at, body, folds, isDecision }, issueId, rail, below }: { comment: Comment; issueId: string; rail: boolean; below: ReactNode }) {
  return (
    <EntryRow
      data-comment
      entryId={id}
      oneLine
      rail={rail}
      below={below}
      marker={<AuthorChip author={author} size={MARKER.avatar} />}
      summary={
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
          <span data-first-line className={`min-w-0 grow basis-1/2 ${folds ? 'truncate' : 'break-words'}`}>
            {firstLine(body) || (body.trim() === '' ? NO_DESCRIPTION : NO_TEXT)}
          </span>
          <span data-comment-facts className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-fg-muted">
            {kind}
            <span className="font-semibold text-fg"><AuthorName author={author} /></span>
            <a href={entryHref(`issues/${encodeURIComponent(issueId)}`, id)} title="Link to this entry" className="tmb-plain-link" onClick={(e) => e.stopPropagation()}>
              <RelativeTime value={at} />
            </a>
            {isDecision ? <TraceLink kind="decision" id={id} /> : null}
          </span>
        </span>
      }
    >
      {folds ? <Markdown>{body}</Markdown> : null}
    </EntryRow>
  );
}

/** `below` gives what stands under an entry, by its id; `children` stand after the entries: the box that adds one. */
export function Comments({ issue, comments, inForce, below, children }: { issue: Row; comments: readonly Row[]; inForce: unknown; below: (entryId: string) => ReactNode; children: ReactNode }) {
  const issueId = String(issue['id']);
  const params = useListParams();
  const permalink = params.has(ENTRY_PARAM) ? params.toString() : null;
  const [filter, setFilter] = useState<{ permalink: string | null; chosen: string[] }>({ permalink, chosen: [] });
  // Opening an entry link must be able to reveal a row the filter had hidden.
  if (filter.permalink !== permalink) setFilter({ permalink, chosen: [] });
  const authors = participantsOf(comments, filterAuthorOf);
  const authorField: FilterField = {
    key: 'author',
    label: 'Author',
    icon: PersonIcon,
    noneLabel: 'No author',
    values: (row) => {
      const author = filterAuthorOf(row);
      return author === null ? [] : [participantKey(author)];
    },
    name: (key) => {
      const author = authors.get(key);
      return author ? authorText(author) : 'Unavailable author';
    },
    mark: (key) => {
      const author = authors.get(key);
      return author ? <AuthorChip author={author} /> : null;
    },
  };
  const fields = [authorField];
  const choice = { author: filter.chosen };
  const visible = applyFilters(comments, fields, choice);
  const description = String(issue['body'] ?? '');
  const entries: Comment[] = [
    { id: DESCRIPTION, kind: <Label variant="secondary">Description</Label>, author: writerOf(issue), at: openedAt(issue), body: description, folds: description.trim() !== '', isDecision: false },
    ...visible.sort(byTime).map((row) => ({
      id: String(row['id']),
      kind: <Kind of={row} inForce={inForce} />,
      author: writerOf(row),
      at: openedAt(row),
      body: String(row['body'] ?? ''),
      folds: !isCompactNote(row),
      isDecision: row['kind'] === 'decision',
    })),
  ];
  return (
    <Section
      title="Comments"
      total={`${exactCount(entries.length)} ${entries.length === 1 ? 'entry' : 'entries'}`}
      filter={
        comments.length > 0 || filter.chosen.length > 0 ? (
          <div data-hover-highlight-host="rows" className={FILTER_FRAME}>
            <FilterMenu field={authorField} options={facetOptions(comments, fields, choice, authorField)} chosen={filter.chosen} onChange={(chosen) => setFilter({ permalink, chosen })} iconOnly />
            <HoverHighlight />
          </div>
        ) : null
      }
    >
      <ol>
        {entries.map((comment, i) => (
          <CommentEntry key={comment.id} comment={comment} issueId={issueId} rail={i < entries.length - 1} below={below(comment.id)} />
        ))}
      </ol>
      {children}
    </Section>
  );
}
