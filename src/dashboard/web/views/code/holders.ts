// The steps of a concept by what physically holds them: the file of a function, a method, a type or a
// variable, and the folder of a step that is a whole file.
import type { ConceptStep } from '../../api/index.ts';
import { folderOf, TOP } from './folders.ts';

/** `place` is the step's in the whole concept, from 1. */
export type HeldStep = { step: ConceptStep; place: number };
export type Holder = { kind: 'file' | 'folder'; path: string; name: string; steps: HeldStep[] };

export const isWholeFile = ({ qualifiedName }: Pick<ConceptStep, 'qualifiedName'>) => qualifiedName === '';

const ending = (path: string, parts: number) => path.split('/').slice(-parts).join('/');

/** The shortest end of `path` that no other of `paths` ends in too. */
function shortName(path: string, paths: ReadonlySet<string>): string {
  if (path === TOP) return 'Top folder';
  const others = [...paths].filter((other) => other !== path);
  let parts = 1;
  while (ending(path, parts) !== path && others.some((other) => ending(other, parts) === ending(path, parts))) parts++;
  return ending(path, parts);
}

/** The holders in the order of their first step, each with its steps in the concept's order. */
export function holdersOf(steps: readonly ConceptStep[]): Holder[] {
  const byKey = new Map<string, Omit<Holder, 'name'>>();
  steps.forEach((step, i) => {
    const kind = isWholeFile(step) ? 'folder' : 'file';
    const path = kind === 'folder' ? folderOf(step.path) : step.path;
    const key = `${kind}:${path}`;
    const holder = byKey.get(key) ?? { kind, path, steps: [] };
    holder.steps.push({ step, place: i + 1 });
    byKey.set(key, holder);
  });
  const holders = [...byKey.values()];
  const paths = new Set(holders.map(({ path }) => path));
  return holders.map((holder) => ({ ...holder, name: shortName(holder.path, paths) }));
}
