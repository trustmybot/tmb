// A dialog: a modal in the middle of the page, which stays behind a dimmed backdrop.
import { XIcon } from '@primer/octicons-react';
import { type ReactNode, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { HoverHighlight } from '../ui/index.ts';
import { useModalFocus } from './modalFocus.ts';
import { ICON_BUTTON } from './PageHelp.tsx';

interface DialogProps {
  /** The dialog's name, shown as its heading. */
  label: string;
  /** Asked to close by Escape, the close button or a click on the backdrop. */
  onClose: () => void;
  firstFocus?: () => HTMLElement | null;
  returnFocus?: () => HTMLElement | null;
  /** Stays in view under the content, which scrolls. */
  footer?: ReactNode;
  children: ReactNode;
}

/** Open for as long as it is drawn. */
export function Dialog({ label, onClose, firstFocus, returnFocus, footer, children }: DialogProps) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useModalFocus(panel, { active: true, onClose, firstFocus, returnFocus });
  return createPortal(
    <div data-dialog="" className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6">
      <div data-dialog-backdrop="" aria-hidden="true" className="absolute inset-0 bg-(--tmb-scrim) backdrop-blur-(--tmb-scrim-blur)" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        className="relative flex max-h-full w-full max-w-4xl flex-col rounded-card border border-(--tmb-line-strong) bg-(--tmb-popover) text-fg shadow-(--shadow-floating-small) outline-none"
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-(--tmb-line) px-4 py-3">
          <h2 id={id} className="text-xl font-normal text-fg">
            {label}
          </h2>
          <button type="button" data-hover-highlight-host="" className={ICON_BUTTON} aria-label={`Close ${label}`} title={`Close ${label}`} onClick={onClose}>
            <XIcon size={16} aria-hidden="true" />
            <HoverHighlight />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-(--tmb-line) px-4 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
