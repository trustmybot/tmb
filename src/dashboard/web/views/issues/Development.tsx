import { GitBranchIcon } from '@primer/octicons-react';
import type { IssuePullRequest, Row } from '../../api/index.ts';
import { Badge, checksStatus, ENTITY_LINK, hrefFor, pullRequestStatus, statusText } from '../../shared/index.ts';
import { ProgressBar } from '../../ui/index.ts';
import { remoteName } from './remote.tsx';
import { Group, None, Section } from './Section.tsx';

function PullRequest({ pullRequest: { id, url, state, draft, checks } }: { pullRequest: IssuePullRequest }) {
  const result = checksStatus(checks);
  return (
    <li className="space-y-1">
      <a href={hrefFor('pull_request', id)} className={`${ENTITY_LINK} break-all`}>
        {remoteName(url)}
      </a>
      <span className="flex flex-wrap gap-1">
        <Badge value={pullRequestStatus({ state, draft })} />
        {result && <Badge value={result}>{`checks ${statusText(result)}`}</Badge>}
      </span>
    </li>
  );
}

/** The work on an issue: its feature branches, its tasks, its pull requests and the branches linked to it on its remote. */
export function Development({ tasks, pullRequests, branches }: { tasks: Row[]; pullRequests: IssuePullRequest[]; branches: string[] }) {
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
