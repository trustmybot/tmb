// The code graph's word lists that the Code page holds as values.
import type { DiagramMark, FileEdgeKind } from '../../api/index.ts';

/** The kinds of a proven edge between two files, in the order the legend names them; file-graph.test.ts holds this list to the code graph package's. */
export const FILE_EDGE_KINDS = ['calls', 'imports', 'runs', 'sources', 'instantiates', 'references'] as const satisfies readonly FileEdgeKind[];

/** The marks a table of a diagram may carry, as the engine names them. */
export const DIAGRAM_MARKS = { notDefined: 'not_defined_in_repo', reshaped: 'reshaped', statedDifferently: 'stated_differently' } as const satisfies Record<string, DiagramMark>;
