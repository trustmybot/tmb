// The filter by billing every list and Insights share: how the agent runs of a row were billed, by the names the record's reads give.
import { CreditCardIcon } from '@primer/octicons-react';
import { billingMark } from '../BillingMark.tsx';
import { type FilterField, listValues } from './facets.ts';

const billingsOf = listValues('billings');

/** A row can hold several, and any one chosen keeps it; one with no agent run has no billing, so no choice keeps it. */
export const BILLING_FIELD: FilterField = { key: 'billing', label: 'Billing', icon: CreditCardIcon, values: billingsOf, multi: 'any', mark: billingMark, appliesTo: (row) => billingsOf(row).length > 0 };
