import { CheckCircleIcon } from '@primer/octicons-react';
import type { LiveProject } from '../../api/index.ts';
import { Blankslate, Box, BoxHeader, CounterLabel } from '../../ui/index.ts';
import { ProjectConversationLine, ProjectMark } from './ProjectCard.tsx';
import { WorkItems } from './ProjectWork.tsx';
import { decisionsOf } from './projectWords.ts';

/** Only what waits for the user's decision, over every project, each under its own. */
export function NeedsYou({ projects, now }: { projects: readonly LiveProject[]; now: number }) {
  const waiting = decisionsOf(projects);
  if (waiting.length === 0) {
    return (
      <Box>
        <Blankslate icon={CheckCircleIcon} heading="Nothing needs you." />
      </Box>
    );
  }
  return (
    <div className="min-w-0 space-y-3">
      {waiting.map(({ project, entries }) => (
        <Box key={`${project.kind} ${project.name}`} hoverHighlight={false} className="min-w-0" data-live-needs-you={project.name}>
          <BoxHeader className="flex items-center gap-3">
            <ProjectMark conversation={project.conversation} />
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-semibold wrap-anywhere text-fg">{project.name}</h3>
              <p className="text-xs wrap-anywhere text-fg-muted">
                <ProjectConversationLine conversation={project.conversation} now={now} />
              </p>
            </div>
            <CounterLabel>{entries.length}</CounterLabel>
          </BoxHeader>
          <WorkItems entries={entries} now={now} />
        </Box>
      ))}
    </div>
  );
}
