// Stands after the rows of a list read a page at a time, and asks for its next page before the reader comes to the end.
import { SyncIcon } from '@primer/octicons-react';
import { useContext, useEffect, useEffectEvent, useRef } from 'react';
import { Button, Flash } from '../ui/index.ts';
import { ReadSoFar } from './Loading.tsx';

/** How far below the view the end of the rows is when the next ones are asked for: one height of the window, or of the box the list scrolls in. */
const REACH = '0px 0px 100% 0px';

/** The box `el` scrolls up and down in; null for the window. */
function scrollBoxOf(el: HTMLElement): HTMLElement | null {
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box;
  }
  return null;
}

/** Calls `onMore` once for each page, when the end of the rows comes near; after a read that failed, only when asked to. */
export function LoadMoreOnScroll({ onMore, isLoading = false }: { onMore: () => void; isLoading?: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  const { data, failure } = useContext(ReadSoFar);
  const isWaiting = !isLoading && failure === null;
  const load = useEffectEvent(onMore);
  useEffect(() => {
    if (!isWaiting || typeof IntersectionObserver === 'undefined') return;
    // A new observer after each page says at once whether the end is still within reach.
    const observer = new IntersectionObserver(
      (seen) => {
        if (!seen.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        load();
      },
      { root: scrollBoxOf(end.current!), rootMargin: REACH },
    );
    observer.observe(end.current!);
    return () => observer.disconnect();
  }, [isWaiting, data]);
  return (
    <div ref={end} data-load-more="" className="flex min-h-5 flex-col items-center gap-3 text-sm text-fg-muted">
      <p role="status">{isLoading && 'Loading more rows'}</p>
      {failure && !isLoading && (
        <>
          <Flash variant="danger">{failure.message}</Flash>
          <Button size="small" leadingVisual={SyncIcon} onClick={onMore}>
            Retry
          </Button>
        </>
      )}
    </div>
  );
}
