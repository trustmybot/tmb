import { ChevronRightIcon, ProjectIcon } from '@primer/octicons-react';
import type { LiveProject } from '../../api/index.ts';
import { agentAuthor, AuthorChip, Badge, PLANNER } from '../../shared/index.ts';
import { HoverHighlight, RelativeTime } from '../../ui/index.ts';
import { chipsOf, conversationName } from './projectWords.ts';

type Worked = Pick<LiveProject, 'name' | 'conversation'>;

/** The app's logo of the conversation that works on a project, which also names it where the line beside does not, or a plain icon when none does yet. */
export function ProjectMark({ project }: { project: Worked }) {
  const { conversation } = project;
  if (conversation === null) {
    return (
      <span className="grid size-10 shrink-0 place-items-center rounded-control border border-dashed border-(--tmb-line-strong) text-fg-muted">
        <ProjectIcon size={20} aria-hidden="true" />
      </span>
    );
  }
  return <AuthorChip author={agentAuthor({ role: PLANNER, host: conversation.host, session: conversation, ranOn: null })} size="medium" saysConversation={conversationName(project) === null} />;
}

export function ProjectConversationLine({ project, now }: { project: Worked; now: number }) {
  const { conversation } = project;
  if (conversation === null) return 'No conversation yet';
  const name = conversationName(project);
  return (
    <>
      {name === null ? 'Last event' : `${name} · last event`} <RelativeTime value={conversation.last_event_at} now={new Date(now)} />
    </>
  );
}

type ProjectCardProps = { project: LiveProject; isChosen: boolean; isSearching: boolean; isWide: boolean; now: number; onChoose: (card: HTMLElement) => void };

/** A project: who works on it, what it is for and how much work it has. The whole card is the button that shows its work. */
export function ProjectCard({ project, isChosen, isSearching, isWide, now, onChoose }: ProjectCardProps) {
  return (
    <button
      type="button"
      data-live-project={project.name}
      data-hover-highlight-host=""
      aria-current={isChosen || undefined}
      onClick={(e) => onChoose(e.currentTarget)}
      className={`tmb-card tmb-live-project grid w-full cursor-pointer gap-2 px-4 py-3 text-left text-sm text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--tmb-teal) ${isChosen ? 'tmb-selected' : ''}`}
    >
      <span className="flex items-center gap-3">
        <ProjectMark project={project} />
        <span className="min-w-0 flex-1">
          <span className="block font-semibold wrap-anywhere">{project.name}</span>
          <span className="block text-xs wrap-anywhere text-fg-muted">
            <ProjectConversationLine project={project} now={now} />
          </span>
        </span>
        {isChosen && <ChevronRightIcon size={16} aria-hidden="true" className={`shrink-0 ${isWide ? '' : 'rotate-90'}`} />}
      </span>
      {project.why !== null && <span className="block wrap-anywhere">{project.why}</span>}
      <span className="flex flex-wrap gap-1.5">
        {chipsOf(project, isSearching).map(({ status, words }) => (
          <Badge key={status} value={status}>
            {words}
          </Badge>
        ))}
      </span>
      <HoverHighlight />
    </button>
  );
}
