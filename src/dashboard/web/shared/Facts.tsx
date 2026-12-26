import { Fragment, type ReactNode } from 'react';

/** An entry's facts as one text that wraps between words, never cut; one it lacks, null, is left out. */
export function Facts({ facts }: { facts: readonly ReactNode[] }) {
  return facts
    .filter((fact) => fact !== null)
    .map((fact, i) => (
      <Fragment key={i}>
        {i > 0 ? ' · ' : null}
        {fact}
      </Fragment>
    ));
}

/** The same facts in one line of plain text. */
export const joinedFacts = (facts: ReadonlyArray<string | null>) => facts.filter((fact) => fact !== null).join(' · ');
