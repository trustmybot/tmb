import { ProjectIcon, SearchIcon } from '@primer/octicons-react';
import { type CSSProperties, useLayoutEffect, useRef, useState } from 'react';
import type { LiveProject, LiveProjects } from '../../api/index.ts';
import { Blankslate, Box, useMediaQuery, useMinute } from '../../ui/index.ts';
import { useKeptFocus } from './keptPlace.ts';
import { NeedsYou } from './NeedsYou.tsx';
import { ProjectCard } from './ProjectCard.tsx';
import { chooseProject, useAskedSearch, useChosenProject, useIsOnlyNeedsYou } from './projectChoice.ts';
import { laneCount, lanesOf } from './projectLines.ts';
import { ProjectLines } from './ProjectLines.tsx';
import { ProjectWork } from './ProjectWork.tsx';

/** The width from which the chosen project's work stands beside the cards. */
const WIDE_QUERY = '(min-width: 900px)';
const OTHER_REPOS = 'Other repos';

type Section = { kind: LiveProject['kind']; heading: string; projects: LiveProject[] };

/** The areas under the name of the project folder, then the repos; the repos alone stand under that name. */
function sectionsOf(projects: readonly LiveProject[], home: string): Section[] {
  const areas = projects.filter(({ kind }) => kind === 'area');
  const repos = projects.filter(({ kind }) => kind === 'repo');
  return [areas, repos].filter((each) => each.length > 0).map((each, at) => ({ kind: each[0]!.kind, heading: at === 0 ? home : OTHER_REPOS, projects: each }));
}

/** Keeps a pressed card where it stands in the window when the work above it closes. */
function useHeldPlace(chosen: string | undefined) {
  const held = useRef<{ card: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (held.current === null) return;
    const { card, top } = held.current;
    held.current = null;
    window.scrollBy({ top: card.getBoundingClientRect().top - top, behavior: 'instant' });
  }, [chosen]);
  return (card: HTMLElement) => {
    held.current = { card, top: card.getBoundingClientRect().top };
  };
}

/** The project whose work is shown: the one the address names, else the one shown already, which a refresh may have moved from the first place, else the first. */
function useShownProject(listed: readonly LiveProject[]): LiveProject {
  const named = useChosenProject();
  const [shown, setShown] = useState({ named, name: '' });
  const nameHeld = shown.named === named ? shown.name : null;
  const project = listed.find(({ name }) => name === named) ?? listed.find(({ name }) => name === nameHeld) ?? listed[0]!;
  if (shown.named !== named || shown.name !== project.name) setShown({ named, name: project.name });
  return project;
}

function ProjectTree({ answer, home, now }: { answer: LiveProjects; home: string; now: number }) {
  const isWide = useMediaQuery(WIDE_QUERY);
  const named = useChosenProject();
  const isSearching = useAskedSearch() !== '';
  const root = useRef<HTMLDivElement>(null);
  const sections = sectionsOf(answer.projects, home);
  const listed = sections.flatMap(({ projects }) => projects);
  const chosen = useShownProject(listed);
  const holdPlace = useHeldPlace(chosen.name);
  const work = <ProjectWork key={chosen.name} project={chosen} answer={answer} isSearching={isSearching} isWide={isWide} now={now} />;
  const lanes = laneCount(lanesOf(listed.map(({ name }) => name), answer.links));
  return (
    <div className="min-w-0 space-y-4">
      {isWide && answer.links.length > 0 && <p className="text-xs text-fg-muted">{`A dashed line joins projects that changed together in the last ${answer.days} days, with how often.`}</p>}
      <div ref={root} className="tmb-live-projects" data-wide={isWide ? '' : undefined} style={{ '--tmb-live-lanes': lanes } as CSSProperties}>
        <div className="min-w-0 space-y-6" data-tour="live-projects">
          {sections.map(({ kind, heading, projects }) => (
            <section key={kind} data-live-section="" className="min-w-0 space-y-3">
              <h2 data-live-heading="" className="w-fit text-xl font-normal wrap-anywhere text-fg">{heading}</h2>
              <ul className="tmb-live-cards">
                {projects.map((project) => (
                  <li key={project.name} className="min-w-0">
                    <ProjectCard
                      project={project}
                      isChosen={project === chosen}
                      isSearching={isSearching}
                      isWide={isWide}
                      now={now}
                      onChoose={(card) => {
                        if (project === chosen && named === project.name) return;
                        if (project !== chosen) holdPlace(card);
                        chooseProject(project.name);
                      }}
                    />
                    {!isWide && project === chosen && work}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        {isWide && work}
        {isWide && <ProjectLines root={root} links={answer.links} />}
      </div>
    </div>
  );
}

/** The record's work by project, found by a word or by what needs the user. `home` is the project folder's name. */
export function Projects({ answer, home }: { answer: LiveProjects; home: string }) {
  const now = useMinute();
  const search = useAskedSearch();
  const isOnlyNeedsYou = useIsOnlyNeedsYou();
  const page = useRef<HTMLDivElement>(null);
  const keepsFocus = useKeptFocus(page);
  return (
    <div ref={page} className="min-w-0 outline-none" {...keepsFocus}>
      {isOnlyNeedsYou ? (
        <NeedsYou projects={answer.projects} now={now} />
      ) : answer.projects.length > 0 ? (
        <ProjectTree answer={answer} home={home} now={now} />
      ) : (
        <Box>
          {search === '' ? <Blankslate icon={ProjectIcon} heading="No project has work yet." /> : <Blankslate icon={SearchIcon} heading="Nothing matches the search." description={`Nothing in the record holds every word of “${search}”.`} />}
        </Box>
      )}
    </div>
  );
}
