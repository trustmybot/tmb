import { ChevronLeftIcon } from '@primer/octicons-react';
import { HoverHighlight } from '../ui/index.ts';
import { type HelpKey, PAGE_NAME } from './help-copy.ts';
import { pageHref } from './route.ts';

const BACK_BUTTON =
  'tmb-control inline-flex h-(--tmb-ctl-h) items-center gap-2 pr-3 pl-2 text-[0.8125rem] text-fg no-underline transition-[color,background-color,border-color,transform] hover:border-(--tmb-line-strong) active:translate-y-px focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) motion-reduce:active:translate-y-0';

/** The one link back to a page's parent: a control above the page's title, an anchor so the browser can open it in a new tab. */
export function BackButton({ page, params }: { page: HelpKey; params?: Record<string, string> }) {
  const name = PAGE_NAME[page];
  return (
    <a href={pageHref(page, params)} aria-label={`Back to ${name}`} data-hover-highlight-host="" className={BACK_BUTTON}>
      <ChevronLeftIcon size={16} className="text-fg-muted" aria-hidden="true" />
      {name}
      <HoverHighlight />
    </a>
  );
}
