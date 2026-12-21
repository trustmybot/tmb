import { Label, LABEL_COLORS, type LabelVariant } from '../ui/index.ts';

export const STATUS_VARIANT: Record<string, LabelVariant> = {
  open: 'accent',
  in_progress: 'accent',
  running: 'accent',
  closed: 'secondary',
  done: 'secondary',
  passed: 'success',
  pushed: 'success',
  allow: 'success',
  failed: 'danger',
  deny: 'danger',
  not_run: 'severe',
  skipped: 'secondary',
  stopped: 'secondary',
  finished: 'success',
  pr_open: 'attention',
  merged: 'done',
  decision: 'done',
  note: 'secondary',
};

export const statusVariant = (status: string): LabelVariant => STATUS_VARIANT[status] ?? 'default';

export const STATUS_COLORS: Record<string, string> = Object.fromEntries(
  Object.entries(STATUS_VARIANT).map(([status, variant]) => [status, `tmb-tinted ${LABEL_COLORS[variant]}`]),
);

export function Badge({ value }: { value: unknown }) {
  const s = String(value ?? '—');
  return <Label variant={statusVariant(s)}>{s}</Label>;
}
