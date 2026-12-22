import { GitBranchIcon } from '@primer/octicons-react';
import type { IssuePullRequest, Row } from '../../api/index.ts';
import { Badge, ENTITY_LINK, hrefFor, statusText } from '../../shared/index.ts';
import { ProgressBar } from '../../ui/index.ts';
import { remoteName } from './remote.tsx';
import { Group, None, Section } from './Section.tsx';

/** The remote's word for a pull request's checks, as the status it is here; one not listed is shown in its own words. */
const CHECKS: Readonly<Record<string, string>> = { success: 'passed', failure: 'failed', error: 'failed', pending: 'pending', expected: 'pending' };

function PullRequest({ pullRequest: { url, state, draft, checks } }: { pullRequest: IssuePullRequest }) {
  const result = checks === null ? null : (CHECKS[checks] ?? checks);
  return (
    <li className="space-y-1">
      <a href={url} target="_blank" rel="noreferrer noopener" className="tmb-link break-all">
        {remoteName(url)}
      </a>
      <span className="flex flex-wrap gap-1">
        <Badge value={state === 'open' && draft ? 'draft' : state} />
        {result && <Badge value={result}>{`checks ${statusText(result)}`}</Badge>}
      </span>
    </li>
  );
}

/** The work on an issue: its feature branches, its tasks and its pull requests. */
export function Development({ tasks, pullRequests }: { tasks: Row[]; pullRequests: IssuePullRequest[] }) {
  const features = [...new Map(tasks.filter((t) => t['feature_id']).map((t) => [String(t['feature_id']), String(t['feature_name'] ?? t['feature_id'])]))];
  const done = tasks.filter((t) => t['state'] === 'done').length;
  return (
    <Section title="Development">
      <Group title="Feature Branches">
        {features.length ? (
          <ul className="space-y-1">
            {features.map(([featureId, name]) => (
              <li key={featureId} className="font-mono break-all text-fg">
                <a href={hrefFor('feature', featureId)} className={`${ENTITY_LINK} flex items-start gap-1`}>
                  <GitBranchIcon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
                  {name}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <None />
        )}
      </Group>
      <Group title="Tasks" aside={tasks.length > 0 && <span data-progress>{done} / {tasks.length}</span>}>
        {tasks.length > 0 ? (
          <>
            <ProgressBar value={done} max={tasks.length} label="Tasks closed" fill="tmb-tone-ok bg-(--tone)" className="h-2!" />
            <ul className="mt-2 space-y-1.5">
              {tasks.map((t) => (
                <li key={String(t['id'])}>
                  <a href={hrefFor('task', t['id'])} className={`${ENTITY_LINK} flex items-start justify-between gap-2`}>
                    <span className="min-w-0 break-words">{String(t['title'] ?? '')}</span>
                    <Badge value={t['state']} />
                  </a>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <None />
        )}
      </Group>
      <Group title="Pull Requests">
        {pullRequests.length > 0 ? (
          <ul className="space-y-2">
            {pullRequests.map((p) => <PullRequest key={p.id} pullRequest={p} />)}
          </ul>
        ) : (
          <None />
        )}
      </Group>
    </Section>
  );
}
