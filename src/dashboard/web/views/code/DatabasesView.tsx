// The Code page's Databases part (CODE_GRAPH.md, "A database's entity-relationship diagram"): the
// SQL databases the planner named, and one database's diagram with its Mermaid text. With none
// named, the one diagram of every table shows directly. The page only reads: naming a database is
// the planner's tool call.
import { DatabaseIcon, TableIcon } from '@primer/octicons-react';
import { useApi } from '../../api/index.ts';
import { hrefWith, useHashParam } from '../../shared/index.ts';
import { Blankslate, CodeBlock, Label } from '../../ui/index.ts';
import { DiagramCanvas } from './DiagramCanvas.tsx';
import { GraphLoading } from './GraphBuild.tsx';
import { graphQuery, LINK, plural } from './navigation.tsx';
import type { DatabasesData, DatabaseSummary, DiagramData } from './types.ts';

/** The address of the Databases part: the list, one database's diagram, or that of the tables in no named database. */
export const DATABASES_PATH = 'code/databases';
export const databaseHref = (name: string | null) => hrefWith(name === null ? { db: null, nodb: '1' } : { db: name, nodb: null }, DATABASES_PATH);

export function DatabasesView({ repo }: { repo: string | null }) {
  const chosen = useHashParam('db');
  const inNone = useHashParam('nodb') !== null;
  const q = useApi<DatabasesData>(`graph/databases?${graphQuery({}, repo)}`);
  return (
    <GraphLoading q={q}>
      {(data) => (
        <>
          {data.databases.length === 0 ? (
            data.tablesInNoDatabase === 0 ? (
              <Blankslate
                icon={DatabaseIcon}
                heading="No SQL tables in this project"
                description="The code graph found no table in the project's SQL, in .sql files or in strings in its code. A table shows here once a statement names it."
              />
            ) : (
              <>
                <p className="text-sm text-fg-muted">No database is named yet, so one diagram holds every table. The planner can name the project's databases by where their creating statements are written.</p>
                <DiagramPage name={null} repo={repo} />
              </>
            )
          ) : (
            <>
              <DatabaseList data={data} chosen={inNone ? null : chosen} inNone={inNone} />
              {chosen !== null && !inNone ? (
                <DiagramPage key={chosen} name={chosen} repo={repo} />
              ) : inNone ? (
                <DiagramPage name={null} repo={repo} />
              ) : (
                <p className="text-sm text-fg-muted">Pick a database to see its diagram.</p>
              )}
            </>
          )}
          <p className="text-xs text-fg-muted">
            From the graph of {data.baseBranch} at {data.commit.slice(0, 7)}.
          </p>
        </>
      )}
    </GraphLoading>
  );
}

function DatabaseList({ data, chosen, inNone }: { data: DatabasesData; chosen: string | null; inNone: boolean }) {
  return (
    <ul aria-label="Databases" className="tmb-card divide-y divide-(--tmb-line) overflow-hidden text-sm">
      {data.databases.map((d) => (
        <DatabaseRow key={d.id} database={d} current={d.name === chosen} />
      ))}
      <li className="flex flex-wrap items-center gap-2 px-3 py-2">
        <TableIcon size={16} className="text-fg-muted" aria-hidden="true" />
        <a className={`${LINK} ${inNone ? 'font-semibold' : ''}`} href={databaseHref(null)} aria-current={inNone ? 'page' : undefined}>
          Tables in no named database
        </a>
        <span className="text-fg-muted">Created in files no database holds, or only used by the code.</span>
        <span className="ml-auto text-fg-muted" data-tables={data.tablesInNoDatabase}>
          {plural(data.tablesInNoDatabase, 'table')}
        </span>
      </li>
    </ul>
  );
}

function DatabaseRow({ database: d, current }: { database: DatabaseSummary; current: boolean }) {
  return (
    <li className="flex flex-wrap items-center gap-2 px-3 py-2" data-database={d.name}>
      <DatabaseIcon size={16} className="text-fg-muted" aria-hidden="true" />
      <a className={`${LINK} ${current ? 'font-semibold' : ''}`} href={databaseHref(d.name)} aria-current={current ? 'page' : undefined}>
        {d.name}
      </a>
      <span className="text-fg-muted">{d.purpose}</span>
      {d.noCreatingStatement && <Label variant="attention">No creating statement in its patterns</Label>}
      <span className="ml-auto text-fg-muted" data-tables={d.tables}>
        {plural(d.tables, 'table')}
      </span>
    </li>
  );
}

/** One diagram: the drawing, its foreign keys as text, and its Mermaid erDiagram text to copy. */
function DiagramPage({ name, repo }: { name: string | null; repo: string | null }) {
  const q = useApi<DiagramData>(`graph/database?${graphQuery(name === null ? {} : { name }, repo)}`);
  const title = name === null ? 'the tables in no named database' : `the database ${name}`;
  return (
    <GraphLoading q={q}>
      {({ diagram, mermaid }) =>
        diagram.tables.length === 0 ? (
          <Blankslate
            icon={TableIcon}
            heading={name === null ? 'No table is in no named database' : `No tables in ${name}`}
            description={name === null ? 'Every table the code graph found is created in a named database.' : "No statement in this database's files creates a table, and none links to one."}
          />
        ) : (
          <section className="space-y-3" aria-label={`Diagram of ${title}`}>
            <h3 className="text-sm font-semibold text-fg">{name === null ? 'Tables in no named database' : name}</h3>
            <p className="text-sm text-fg-muted">
              {plural(diagram.tables.length, 'table')}, {plural(diagram.links.length, 'foreign key')}. PK marks a primary key column and FK a foreign key column. Each line runs from the table
              that holds a foreign key to the table it references, labelled with its columns. A dashed table is not defined in this repo and shows by name alone.
            </p>
            <DiagramCanvas diagram={diagram} label={`Diagram of ${title}`} />
            {diagram.links.length > 0 && (
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-fg">Foreign keys</h4>
                <ul aria-label="Foreign keys" className="list-disc space-y-0.5 pl-6 font-mono text-xs">
                  {diagram.links.map((l, i) => (
                    <li key={i}>
                      {l.from} ({l.columns.join(', ')}) → {l.to}
                      {l.referred.length > 0 ? ` (${l.referred.join(', ')})` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-1">
              <h4 className="text-sm font-semibold text-fg">Mermaid</h4>
              <p className="text-sm text-fg-muted">The same diagram as Mermaid erDiagram text, to paste where Mermaid draws. Its marks are comment lines, which Mermaid does not draw.</p>
              <CodeBlock text={mermaid} label={`Mermaid erDiagram of ${title}`} maxLines={24} />
            </div>
          </section>
        )
      }
    </GraphLoading>
  );
}
