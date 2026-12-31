import { Fragment } from 'react';
import { linkWords } from '../../ui/index.ts';
import type { TooFew } from './few.ts';

export const TooFewLine = ({ things, rows }: TooFew) => (
  <p className="text-xs text-fg-muted" data-too-few="">
    Too few {things} to compare:{' '}
    {rows.map(({ key, name, restsOn, link }, i) => (
      <Fragment key={key}>
        {i > 0 && ', '}
        {link ? (
          <a href={link.href} aria-label={linkWords(name, link)} className="tmb-link">
            {name}
          </a>
        ) : (
          <span className="text-fg">{name}</span>
        )}{' '}
        ({restsOn})
      </Fragment>
    ))}
  </p>
);
