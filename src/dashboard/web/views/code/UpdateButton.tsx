// The Area Graph's Update button: it shows while an area or a concept no longer matches the code, and copies a
// request that a person gives their planner session.
import { AlertIcon, CheckIcon } from '@primer/octicons-react';
import { useId, useRef, useState } from 'react';
import { useApi } from '../../api/index.ts';
import { Dialog, FIELD } from '../../shared/index.ts';
import { Button, useCopied } from '../../ui/index.ts';
import { BORDER2, POPOVER } from './graphStyle.ts';
import { type Stale, staleWords, updateRequest } from './updateRequest.ts';

const TIP =
  'pointer-events-none invisible z-20 mt-1 rounded-inner border px-2.5 py-2 text-xs text-fg opacity-0 shadow-(--shadow-floating-small) transition-opacity duration-100 peer-hover:visible peer-hover:opacity-100 peer-focus-visible:visible peer-focus-visible:opacity-100 max-sm:fixed max-sm:inset-x-3 sm:absolute sm:top-full sm:right-0 sm:w-max';

export function UpdateButton({ stale, repo }: { stale: Stale; repo: string | null }) {
  const tipId = useId();
  const { copied, copy } = useCopied();
  const [isShown, setIsShown] = useState(false);
  const repos = useApi<{ repos: string[] }>('graph/repos').data?.repos;
  const words = staleWords(stale);
  if (words === null) return null;
  const request = updateRequest(stale, repo ?? repos?.[0] ?? null);
  return (
    <div data-update className="relative shrink-0">
      <Button
        className="peer h-(--tmb-ctl-h)"
        leadingVisual={copied ? CheckIcon : AlertIcon}
        aria-describedby={tipId}
        onClick={async () => setIsShown(!(await copy(request)))}
      >
        <span aria-live="polite">{copied ? 'Copied' : 'Update'}</span>
      </Button>
      <div id={tipId} role="tooltip" className={`${TIP} ${BORDER2} ${POPOVER}`}>
        {words}
      </div>
      {isShown && <RequestDialog request={request} onClose={() => setIsShown(false)} />}
    </div>
  );
}

/** The request selected, for a browser that gives the page no clipboard, as over plain http from another device. */
function RequestDialog({ request, onClose }: { request: string; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  return (
    <Dialog label="Copy the request" onClose={onClose} firstFocus={() => field.current}>
      <p className="mb-2 text-sm text-fg-muted">This browser does not let the page copy. The request is selected: copy it and give it to your planner session.</p>
      <textarea ref={field} readOnly aria-label="The request" rows={14} className={`${FIELD} resize-y py-2`} value={request} onFocus={(e) => e.currentTarget.select()} />
    </Dialog>
  );
}
