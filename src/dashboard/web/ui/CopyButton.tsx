// Forked from Primer's clipboard-copy button (github.com/primer/view_components ClipboardCopy, MIT), rebuilt on tmb's invisible button without Primer.
import { CheckIcon, CopyIcon } from '@primer/octicons-react';
import { buttonClass } from './Button.tsx';
import { useCopied } from './useCopied.ts';

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const { copied, copy } = useCopied();
  const Glyph = copied ? CheckIcon : CopyIcon;
  return (
    <button
      type="button"
      aria-label={copied ? 'Copied' : label}
      title={copied ? 'Copied' : label}
      onClick={(e) => {
        e.stopPropagation();
        void copy(value);
      }}
      className={`${buttonClass('invisible', 'small')} shrink-0 px-1`}
    >
      <Glyph size={16} className={copied ? 'tmb-tone-ok text-(--tone-text)' : 'text-fg-muted'} aria-hidden="true" />
    </button>
  );
}
