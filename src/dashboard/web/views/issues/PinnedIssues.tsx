import type { ReactNode } from 'react';
import { PinIcon } from '@primer/octicons-react';
import type { ListPins } from '../../api/index.ts';
import { DataTable, hrefFor, inRepo, Loading, pageHref, type TablePins, useChosenRepo, useRepoRead } from '../../shared/index.ts';
import { Blankslate, Box } from '../../ui/index.ts';
import { ISSUE_COLUMNS } from './issueColumns.tsx';
import { issueTone } from './IssueList.tsx';

/** The Issues list's pinned group alone, whatever each issue's state. */
export function PinnedIssues({ pins, action }: { pins: TablePins; action: ReactNode }) {
  const q = useRepoRead<ListPins>('pins/issues');
  const repo = useChosenRepo();
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-normal text-fg">Pinned issues</h2>
        {action}
      </div>
      <Loading q={q}>
        {() =>
          pins.rows.length === 0 ? (
            <Box>
              <Blankslate icon={PinIcon} heading={inRepo('No Pinned Issues', repo)} description="In the list of issues, press the pin icon at the start of a row to keep that issue here." />
            </Box>
          ) : (
            <DataTable
              rows={[]}
              columns={ISSUE_COLUMNS}
              filter={false}
              pins={pins}
              compact
              rowTone={issueTone}
              onRowClick={(r) => (window.location.hash = hrefFor('issue', r['id']))}
              empty={
                <p className="border-t border-(--tmb-line) px-3 py-3 text-sm">
                  <a href={pageHref('issues')} className="tmb-link">
                    Show all issues
                  </a>
                </p>
              }
            />
          )
        }
      </Loading>
    </div>
  );
}
