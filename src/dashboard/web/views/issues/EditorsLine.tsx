import { Fragment } from 'react';
import type { TextEditor } from '../../api/index.ts';
import { RelativeTime } from '../../ui/index.ts';

const nameOf = ({ login, yours }: TextEditor) => (yours ? 'you' : (login ?? 'an account GitHub no longer names'));

/** Everyone who edited a text on GitHub, newest first, each with the time. */
export function EditorsLine({ editors, sure }: { editors: readonly TextEditor[]; sure: boolean }) {
  return (
    <p data-editors className="text-xs wrap-anywhere text-fg-muted">
      {editors.length === 0 ? (
        'Edited on GitHub, which does not say by whom.'
      ) : (
        <>
          Edited on GitHub by{' '}
          {editors.map((editor, at) => (
            <Fragment key={at}>
              {at > 0 && ', '}
              {nameOf(editor)} <RelativeTime value={editor.at} />
            </Fragment>
          ))}
          .{!sure && ' GitHub may not name everyone who edited it.'}
        </>
      )}
    </p>
  );
}
