import { GitBranchIcon } from '@primer/octicons-react';
import type { IssuePullRequest } from '../../api/index.ts';
import { Badge, checksStatus, ENTITY_LINK, hrefFor, pullRequestStatus, statusText } from '../../shared/index.ts';
import { remoteName } from './remote.tsx';
import { Group, None, Section } from './Section.tsx';

function PullRequest({ pullRequest: { id, url, title, state, draft, checks }, closes }: { pullRequest: IssuePullRequest; closes: boolean }) {
  const result = checksStatus(checks);
  return (
    <li data-closes={closes} className="space-y-1">
      <a href={hrefFor('pull_request', id)} className={`${ENTITY_LINK} break-all`}>
        {remoteName(url)}
      </a>
      <span className="flex flex-wrap gap-1">
        <Badge value={pullRequestStatus({ state, draft })} />
        {result && <Badge value={result}>{`checks ${statusText(result)}`}</Badge>}
      </span>
      {title ? <span className="block break-words text-fg">{title}</span> : null}
      <span className="block text-fg-muted">{closes ? 'Closes this issue' : 'Only cites this issue'}</span>
    </li>
  );
}

/** What delivers the work on an issue: its pull requests, those whose ids `closing` holds first, and the branches linked to it on its remote. */
export function Development({ pullRequests, closing, branches }: { pullRequests: IssuePullRequest[]; closing: ReadonlySet<string>; branches: string[] }) {
  const closingFirst = [...pullRequests].sort((a, b) => Number(closing.has(b.id)) - Number(closing.has(a.id)));
  return (
    <Section title="Development">
      <Group title="Pull Requests">
        {pullRequests.length > 0 ? (
          <ul className="space-y-3">
            {closingFirst.map((pullRequest) => (
              <PullRequest key={pullRequest.id} pullRequest={pullRequest} closes={closing.has(pullRequest.id)} />
            ))}
          </ul>
        ) : (
          <None />
        )}
      </Group>
      {branches.length > 0 && (
        <Group title="Branches">
          <ul className="space-y-1">
            {branches.map((name) => (
              <li key={name} className="flex items-start gap-1 font-mono text-fg">
                <GitBranchIcon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
                <span className="min-w-0 break-all">{name}</span>
              </li>
            ))}
          </ul>
        </Group>
      )}
    </Section>
  );
}
