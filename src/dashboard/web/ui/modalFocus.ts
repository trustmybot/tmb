// How a modal dialog holds the focus: it takes it when it opens, keeps Tab inside, closes by Escape and gives the focus back.
import { type RefObject, useEffect, useEffectEvent } from 'react';

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalFocus {
  /** False once the dialog is on its way out: the page behind is in use again. */
  active: boolean;
  onClose: () => void;
  /** What takes the focus when it opens; the dialog itself when left out or null. */
  firstFocus?: () => HTMLElement | null;
  /** What takes the focus once it is gone; left out, what had it when the dialog opened. */
  returnFocus?: () => HTMLElement | null;
}

export function useModalFocus(panel: RefObject<HTMLElement | null>, { active, onClose, firstFocus, returnFocus }: ModalFocus): void {
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    const box = panel.current;
    if (box === null) return;
    if (e.key === 'Escape') {
      // A control inside the dialog takes its own Escape first, and marks it handled.
      if (e.defaultPrevented) return;
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== 'Tab') return;
    const stops = [...box.querySelectorAll<HTMLElement>(TABBABLE)].filter((stop) => stop.closest('[hidden]') === null);
    const from = document.activeElement;
    const wraps = stops.length === 0 || !box.contains(from) || (e.shiftKey ? from === stops[0] || from === box : from === stops.at(-1));
    if (!wraps) return;
    e.preventDefault();
    ((e.shiftKey ? stops.at(-1) : stops[0]) ?? box).focus();
  });
  const focusFirst = useEffectEvent(() => (firstFocus?.() ?? panel.current)?.focus({ preventScroll: true }));
  const focusAfter = useEffectEvent((opener: Element | null) => (returnFocus ? returnFocus() : opener instanceof HTMLElement ? opener : null)?.focus());

  useEffect(() => {
    if (!active) return;
    const opener = document.activeElement;
    const keyed = (e: KeyboardEvent) => onKey(e);
    if (!panel.current?.contains(opener)) focusFirst();
    document.addEventListener('keydown', keyed);
    return () => {
      document.removeEventListener('keydown', keyed);
      focusAfter(opener);
    };
  }, [active, panel]);
}
