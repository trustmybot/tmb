// One number filter's box, in the filter menus' look: a glass control naming the field and taking a
// whole number. A value it cannot use is refused in words and an icon beside it, never by colour alone.
import { AlertIcon } from '@primer/octicons-react';
import { useId } from 'react';
import { type NumberField, numberRefusal } from './facets.ts';

export interface NumberFilterProps {
  field: NumberField;
  text: string;
  onTextChange: (text: string) => void;
}

export function NumberFilter({ field, text, onTextChange }: NumberFilterProps) {
  const messageId = useId();
  const refusal = numberRefusal(text);
  const FieldIcon = field.icon;
  return (
    <div className="flex flex-wrap items-center gap-2" data-number-filter={field.key}>
      <label className="tmb-control flex h-(--tmb-ctl-h) shrink-0 items-center gap-2 px-3 text-[0.8125rem] text-fg transition-colors hover:border-(--tmb-line-strong) focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-(--tmb-teal)">
        <FieldIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
        <span className={`whitespace-nowrap ${text ? 'text-fg-muted' : ''}`}>{field.label} more than</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          aria-invalid={refusal !== null}
          aria-describedby={refusal ? messageId : undefined}
          onChange={(e) => onTextChange(e.target.value)}
          className="w-12 border-b border-(--tmb-line-strong) bg-transparent text-center font-semibold tabular-nums outline-none"
        />
      </label>
      {refusal && (
        <p id={messageId} role="alert" className="flex items-center gap-1.5 text-xs text-fg" data-number-refusal="">
          <AlertIcon size={14} aria-hidden="true" className="shrink-0 text-fg-muted" />
          {refusal}
        </p>
      )}
    </div>
  );
}
