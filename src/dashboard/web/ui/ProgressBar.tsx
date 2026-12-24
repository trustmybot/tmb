// Forked from Primer React ProgressBar (github.com/primer/react, MIT), rebuilt as a tmb glass track without @primer/react.
export function ProgressBar({
  value,
  max,
  label,
  fill,
  className,
}: {
  value: number;
  max: number;
  label: string;
  fill: string;
  className?: string;
}) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      className={`flex h-4 overflow-hidden rounded-chip border border-(--tmb-line) bg-(--tmb-field) ${className ?? ''}`}
    >
      <span className={`h-full ${fill}`} style={{ width: `${pct}%` }} />
    </span>
  );
}
