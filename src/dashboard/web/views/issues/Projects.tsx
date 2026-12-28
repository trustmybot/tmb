import { ProjectIcon } from '@primer/octicons-react';
import type { IssueProject } from '../../api/index.ts';
import { Section } from './Section.tsx';

/** The GitHub Projects the issue is in, each with its field values, to read only; nothing for an issue in none. */
export function Projects({ projects }: { projects: readonly IssueProject[] }) {
  if (projects.length === 0) return null;
  return (
    <Section title="Projects">
      <ul className="space-y-3">
        {projects.map(({ title, fields }) => (
          <li key={title} className="flex items-start gap-2">
            <ProjectIcon size={16} className="shrink-0 text-fg-muted" aria-hidden="true" />
            <div className="min-w-0 flex-1 break-words">
              <span className="text-fg">{title}</span>
              {Object.keys(fields).length > 0 && (
                <dl className="mt-1 space-y-1">
                  {Object.entries(fields).map(([name, value]) => (
                    <div key={name} className="flex flex-wrap gap-x-2">
                      <dt className="text-fg-muted">{name}</dt>
                      <dd className="min-w-0 text-fg">{value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}
