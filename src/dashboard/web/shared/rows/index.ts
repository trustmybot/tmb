// The entry point to a list's rows: the card they stand in, selecting them, and what is said of the changes made to them together. Files outside shared/rows/ import it only through this file.
export { sentence } from './batchWords.ts';
export { type CollectedChanges, useCollected } from './collected.ts';
export { useKeptPlaces } from './keptPlaces.ts';
export { ListRows, type RowParts } from './ListRows.tsx';
export { Named } from './NamedIcon.tsx';
export { pinButtons, pinnedAfter, pinWord, usePinChanging, usePinSelecting } from './pinSelecting.tsx';
export { heldBy, rowId, useSelection } from './selection.ts';
export { type Changing, type SelectedRows, useSelecting } from './useSelecting.tsx';
