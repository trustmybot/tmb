// The folder pages' paths: the top folder is '.', and every other folder its path from there.
export const TOP = '.';

/** The folders from the top down to `path`, both included. */
export function ancestors(path: string): string[] {
  const parts = path === TOP ? [] : path.split('/');
  return [TOP, ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))];
}

/** The folder a file is in. */
export const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : TOP);

/** What the top folder is called: the repo's name in a workspace, else the project. */
export const rootName = (repo: string | null) => repo ?? 'project';
