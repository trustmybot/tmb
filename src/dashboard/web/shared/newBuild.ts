import { useEffect, useLayoutEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/** How often a page that waits to reload looks whether the reader is done. */
const RETRY_MS = 500;

/** An open dialog or menu, by its own role or by the button that opened it. */
const OPEN = '[role="dialog"]:not([hidden], [inert]), [role="menu"]:not([hidden]), [aria-haspopup][aria-expanded="true"]';

const TEXT_FIELD = 'textarea, input:not([type]), input[type="text"], input[type="search"]';

/** Fields that only narrow what the page shows: their text is no work to lose once the reader left them. */
const NARROWS = '[type="search"], [data-number-filter] *';

/** What useUnsavedWork holds at the moment, one entry for each component. */
const unsavedWork = new Set<symbol>();

/** Keeps the page from reloading itself while `isUnsaved` and the component is drawn: for work no text field or open dialog shows. */
export function useUnsavedWork(isUnsaved: boolean): void {
  useLayoutEffect(() => {
    if (!isUnsaved) return;
    const work = Symbol();
    unsavedWork.add(work);
    return () => void unsavedWork.delete(work);
  }, [isUnsaved]);
}

/** Whether a reload now would close what the reader has open or drop what they wrote. */
function isInUse(): boolean {
  if (unsavedWork.size > 0 || document.querySelector(OPEN) !== null) return true;
  const fields = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(TEXT_FIELD)];
  return fields.some((field) => field.value !== '' && (!field.matches(NARROWS) || field === document.activeElement));
}

/** Reloads the page once another build than the first it saw serves it, as soon as the reader has nothing open and nothing unsaved. */
export function useReloadOnNewBuild(build: string | undefined): void {
  const client = useQueryClient();
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (build === undefined) return;
    first.current ??= build;
    if (build === first.current) return;
    // A read that failed while the server was replaced leaves no error on a page that waits.
    void client.refetchQueries({ type: 'active', predicate: (q) => q.state.status === 'error' });
    const timer = setInterval(reloadWhenFree, RETRY_MS);
    function reloadWhenFree() {
      if (isInUse()) return;
      clearInterval(timer);
      window.location.reload();
    }
    reloadWhenFree();
    return () => clearInterval(timer);
  }, [build, client]);
}
