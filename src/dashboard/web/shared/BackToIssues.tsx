import { ArrowLeftIcon } from '@primer/octicons-react';
import { pageHref } from './route.ts';

export function BackToIssues() {
  return (
    <a href={pageHref('issues')} className="tmb-link inline-flex items-center gap-1 text-sm">
      <ArrowLeftIcon size={16} aria-hidden="true" />
      Issues
    </a>
  );
}
