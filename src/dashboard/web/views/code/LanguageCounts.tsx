// The Code page's files per language (CODE_GRAPH.md, "What is not read, and a file's language"):
// the whole repo's, so the top folder shows them and no other.
import type { LanguageCount } from '../../api/index.ts';
import { Box, BoxHeader, BoxRow, ProgressBar } from '../../ui/index.ts';
import { languageSwatch } from './graphStyle.ts';

/** What the files Linguist names no language for are called. */
const NO_LANGUAGE = 'no language';

/** One row per language, in the read's order, each with a bar for its share of all the files; the rows share one grid, so the longest count sets every bar's end; nothing when there are no files. */
export function LanguageCounts({ counts }: { counts: LanguageCount[] }) {
  const total = counts.reduce((n, c) => n + c.files, 0);
  if (total === 0) return null;
  return (
    <Box aria-label="Files per language" className="text-sm">
      <BoxHeader>
        <h2 className="text-sm font-semibold text-fg">Files per Language</h2>
      </BoxHeader>
      <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] gap-x-3">
        {counts.map((c, i) => {
          const name = c.language ?? NO_LANGUAGE;
          return (
            <BoxRow key={name} data-language={name} className="col-span-full grid grid-cols-subgrid items-center">
              <span className={`flex min-w-0 items-center gap-2 truncate ${c.language === null ? 'text-fg-muted' : 'text-fg'}`}><span aria-hidden="true" className={`tmb-lang-swatch ${languageSwatch(i)}`} />{name}</span>
              <ProgressBar value={c.files} max={total} label={`${name}: ${c.files} of ${total} files`} fill={`tmb-lang-fill ${languageSwatch(i)}`} />
              <span className="text-right text-fg-muted tabular-nums">{c.files}</span>
            </BoxRow>
          );
        })}
      </div>
    </Box>
  );
}
