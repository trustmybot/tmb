/** The word for an entry's kind. */
export const EntryKind = ({ children }: { children: string }) => (
  <span data-entry-kind className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-fg-muted">
    {children}
  </span>
);
