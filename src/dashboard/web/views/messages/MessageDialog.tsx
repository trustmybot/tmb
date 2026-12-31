import { AlertIcon, PaperAirplaneIcon } from '@primer/octicons-react';
import { useId, useRef, useState } from 'react';
import { type MessageThreadDetail, useApi, useNoticeLimits, useNoticeSend } from '../../api/index.ts';
import { Dialog, exactCount, FIELD } from '../../shared/index.ts';
import { Button, Flash, Markdown } from '../../ui/index.ts';
import { threadPath } from './looks.tsx';

/** The message of the user's that a new one starts from: to take its place, or only to send its text again. */
export type Source = { id: string; text: string; isToReplace: boolean };

/** How many characters before the limit the dialog starts to count them. */
const NEAR_LIMIT = 200;

function Length({ length, max }: { length: number; max: number }) {
  if (length < max - NEAR_LIMIT) return null;
  const isOver = length > max;
  return (
    <p className="flex items-start gap-1.5 text-xs text-fg-muted" data-message-length="">
      {isOver && <AlertIcon size={14} aria-hidden="true" className="mt-px shrink-0" />}
      {`${exactCount(length)} of ${exactCount(max)} characters${isOver ? ': shorten it to send it' : ''}`}
    </p>
  );
}

/** Stays in the page while empty, as a screen reader tells only of what changes in a status that is there already. */
function NewerMessage({ text }: { text: string | null }) {
  return (
    <div role="status" data-newer-message="">
      {text !== null && (
        <Flash>
          <p>The message you were replacing has ended, and a newer message of yours is active:</p>
          <div role="group" aria-label="Newer message" tabIndex={0} className="mt-2 max-h-40 overflow-y-auto rounded-inner border border-(--tmb-line-strong) px-3 py-2">
            <Markdown>{text}</Markdown>
          </div>
        </Flash>
      )}
    </div>
  );
}

interface MessageDialogProps {
  /** Null for a message that starts empty. */
  from: Source | null;
  onClose: () => void;
  onSent: (id: string) => void;
  returnFocus: () => HTMLElement | null;
}

/**
 * Writes one message to every conversation. One that is to replace another takes its place; should that one end elsewhere meanwhile, it takes the place of the
 * newest active one the user sent after it, and goes out as a new message when there is none.
 */
export function MessageDialog({ from, onClose, onSent, returnFocus }: MessageDialogProps) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(from?.text ?? '');
  const limits = useNoticeLimits().data;
  const source = useApi<MessageThreadDetail>(threadPath(from?.id ?? ''), { enabled: from !== null }).data;
  const hasEnded = source?.thread.state === 'lifted';
  const newer = from?.isToReplace && hasEnded ? source.newer_active : null;
  const replaces = from?.isToReplace && !hasEnded ? from.id : newer?.id;
  const isReplacing = replaces !== undefined;
  const send = useNoticeSend();
  const isErrorStale = newer !== null && send.variables?.replaces !== newer.id;
  const isSendable = text.trim() !== '' && (limits === undefined || text.length <= limits.text_max) && !send.isPending;
  return (
    <Dialog
      label={from === null ? 'Message all bros' : isReplacing ? 'Replace message' : 'Send message again'}
      onClose={() => {
        // Closed before the answer, the dialog would lose the text of a message that is then refused.
        if (!send.isPending) onClose();
      }}
      firstFocus={() => field.current}
      returnFocus={returnFocus}
      footer={
        <>
          <Button disabled={send.isPending} onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            leadingVisual={PaperAirplaneIcon}
            disabled={!isSendable}
            onClick={() => send.mutate({ text, ...(isReplacing ? { replaces } : {}) }, { onSuccess: (sent) => onSent(String(sent['id'])) })}
          >
            Send
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <label htmlFor={`${id}-text`} className="block text-sm font-semibold text-fg">Message</label>
        <textarea ref={field} id={`${id}-text`} aria-describedby={`${id}-reach`} className={`${FIELD} min-h-32 resize-y py-2`} value={text} onChange={(e) => setText(e.target.value)} />
        {limits !== undefined && <Length length={text.length} max={limits.text_max} />}
        <p id={`${id}-reach`} className="text-sm text-fg-muted">
          {isReplacing && `Send ends the ${newer === null ? 'old' : 'newer'} message and sends this one in its place. `}
          tmb informs all bros in this project and wakes idle ones if possible.
        </p>
        <NewerMessage text={newer?.text ?? null} />
        {send.error && !isErrorStale && <Flash variant="danger">{send.error.message}</Flash>}
      </div>
    </Dialog>
  );
}
