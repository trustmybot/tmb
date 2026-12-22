/** A search box's text as typed, and the trimmed text last written to the address. */
export interface SearchState {
  text: string;
  synced: string;
}

export const typedSearch = (value: string): SearchState => ({ text: value, synced: value.trim() });

/** The box's state once the address's search is `hashQ`: kept while it is what the box wrote, else the address's. */
export const syncSearch = (state: SearchState, hashQ: string): SearchState => (hashQ === state.synced ? state : { text: hashQ, synced: hashQ });
