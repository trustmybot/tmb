import { QuestionIcon } from '@primer/octicons-react';
import { useEffect, useRef, useState } from 'react';
import { HoverHighlight, isOnPage, ProductTour, type TourStep, useThemeMenuOpen } from '../ui/index.ts';
import { type HelpStep, stepParts } from './help-copy.ts';

/** An icon-only control, as wide as it is tall. */
export const ICON_BUTTON =
  'tmb-control flex size-(--tmb-ctl-h) cursor-pointer items-center justify-center text-fg-muted transition-colors hover:border-(--tmb-line-strong) hover:text-fg aria-expanded:border-(--tmb-line-strong) aria-expanded:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal)';

/** Said at the button itself when the page shows none of its tour's controls, as while it loads. */
const NOTHING_TO_SHOW: HelpStep = { target: 'tour-button', title: 'Nothing to show yet', text: 'This page has none of the controls its tour explains right now. Start the tour again once the page shows more.' };

const asTourStep = ({ target, title, text }: HelpStep): TourStep => ({
  target,
  title,
  text: stepParts(text).map((part, i) => (part.control ? <strong key={i}>{part.text}</strong> : part.text)),
});

/** The "?" button, which starts the page's product tour and steps aside while the Theme menu, dropping over it, is open. */
export function PageHelp({ steps }: { steps: readonly HelpStep[] }) {
  const themeMenuOpen = useThemeMenuOpen();
  const [tour, setTour] = useState<readonly TourStep[] | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const ran = useRef(false);

  useEffect(() => {
    if (tour === null && ran.current) trigger.current?.focus();
    ran.current = tour !== null;
  }, [tour]);

  const start = () => {
    const all = steps.map(asTourStep);
    setTour(all.some(isOnPage) ? all : [asTourStep(NOTHING_TO_SHOW)]);
  };
  return (
    <div className="tmb-page-help flex" inert={themeMenuOpen}>
      <button ref={trigger} type="button" data-tour="tour-button" data-hover-highlight-host="" className={ICON_BUTTON} aria-label="Start the tour of this page" aria-haspopup="dialog" aria-expanded={tour !== null} onClick={start}>
        <QuestionIcon size={16} aria-hidden="true" />
        <HoverHighlight />
      </button>
      {tour !== null && <ProductTour steps={tour} onClose={() => setTour(null)} />}
    </div>
  );
}
