// The Code page's files per language (CODE_GRAPH.md, "What is not read, and a file's language"):
// the whole repo's, so the top folder shows them and no other.
import { Box, BoxHeader, BoxRow, ProgressBar } from '../../ui/index.ts';
import type { LanguageCount } from './types.ts';

/** What `tmb index` calls the files Linguist names no language for. */
const NO_LANGUAGE = 'no language';

/** One row per language, in the read's order, each with a bar for its share of all the files; nothing when there are no files. */
export function LanguageCounts({ counts }: { counts: LanguageCount[] }) {
  const total = counts.reduce((n, c) => n + c.files, 0);
  if (total === 0) return null;
  return (
    <Box aria-label="Files per language" className="text-sm">
      <BoxHeader>
        <h2 className="text-sm font-semibold text-fg">Files per Language</h2>
      </BoxHeader>
      {counts.map((c) => {
        const name = c.language ?? NO_LANGUAGE;
        return (
          <BoxRow key={name} data-language={name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-3">
            <span className={`min-w-0 truncate ${c.language === null ? 'text-fg-muted' : 'text-fg'}`}>{name}</span>
            <ProgressBar value={c.files} max={total} label={`${name}: ${c.files} of ${total} files`} fill="bg-(--bgColor-neutral-emphasis)" />
            <span className="text-right text-fg-muted tabular-nums">{c.files}</span>
          </BoxRow>
        );
      })}
    </Box>
  );
}
