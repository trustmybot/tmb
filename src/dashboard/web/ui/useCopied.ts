import { useEffect, useState } from 'react';

const COPIED_MS = 2000;

/** Copies a text, and says for a moment that it did; `copy` answers false where the browser gives no clipboard or refuses it. */
export function useCopied(): { copied: boolean; copy: (value: string) => Promise<boolean> } {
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
