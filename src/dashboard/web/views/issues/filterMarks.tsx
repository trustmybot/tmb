// What the Issues page's rows draw for a value of each filter, for its menu to show beside the value's name.
import { MilestoneIcon } from '@primer/octicons-react';
import type { Row } from '../../api/index.ts';
import { AuthorChip, Avatar, BillingIcon, type FilterField, namedAuthor, NO_VALUE } from '../../shared/index.ts';
import { PriorityCircle, StatusShape } from './IssueStatusCircle.tsx';
import { isSyncStatus, SyncShape } from './remote.tsx';
import { TypeShape } from './TypeIcon.tsx';

type MarkOf = NonNullable<FilterField['mark']>;

/** The mark of a value a row holds, and none for the choice of rows that hold no value. */
const heldBy =
  (mark: MarkOf): MarkOf =>
  (value) =>
    value === NO_VALUE ? null : mark(value);

/** A status the circle has no shape of its own for follows its category, which only a row that holds it tells. */
export const statusMark =
  (rows: readonly Row[]): MarkOf =>
  (value) =>
    value === NO_VALUE ? <PriorityCircle /> : <StatusShape issue={rows.find((row) => row['status'] === value) ?? { state: 'open', status: value }} />;

export const priorityMark: MarkOf = (value) => <PriorityCircle priority={value} />;
export const typeMark = heldBy((type) => <TypeShape type={type} />);
export const milestoneMark = heldBy(() => <MilestoneIcon size={14} aria-hidden="true" />);
export const assigneeMark = heldBy((login) => <Avatar author={login} size="small" />);
export const authorMark = heldBy((author) => <AuthorChip author={namedAuthor(author)} />);
export const syncMark: MarkOf = (status) => (isSyncStatus(status) ? <SyncShape status={status} /> : null);

/** The billings a chip leaves unmarked; every name but these and Local is an API's. */
const UNMARKED_BILLINGS: ReadonlySet<string> = new Set(['Subscription', 'Not recorded']);
export const billingMark: MarkOf = (billing) => (UNMARKED_BILLINGS.has(billing) ? null : <BillingIcon billedAs={billing === 'Local' ? 'local' : 'api'} />);
