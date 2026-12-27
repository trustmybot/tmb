// Forked from Primer's clipboard-copy button (github.com/primer/view_components ClipboardCopy, MIT), rebuilt on tmb's invisible button without Primer.
import { CheckIcon, CopyIcon } from '@primer/octicons-react';
import { useEffect, useState } from 'react';
import { buttonClass } from './Button.tsx';

const COPIED_MS = 2000;

/** Copies a text, and says for a moment that it did; `copy` answers false where the browser gives no clipboard or refuses it. */
function useCopied(): { copied: boolean; copy: (value: string) => Promise<boolean> } {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = async (value: string) => {
    const isCopied = navigator.clipboard === undefined ? false : await navigator.clipboard.writeText(value).then(() => true, () => false);
    setCopied(isCopied);
    return isCopied;
  };
  return { copied, copy };
}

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
