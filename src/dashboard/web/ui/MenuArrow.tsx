import { ChevronDownIcon } from '@primer/octicons-react';

/** The arrow at the end of a button that opens a menu or a panel, turned while it is open. */
export const MenuArrow = ({ open, className = '' }: { open: boolean; className?: string }) => (
  <ChevronDownIcon size={14} data-menu-arrow="" aria-hidden="true" className={`shrink-0 text-fg-muted transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''} ${className}`} />
);
