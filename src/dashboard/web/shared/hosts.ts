import { capitalized } from './taskState.ts';

export const HOST_NOT_RECORDED = 'Host not recorded';

/** A host's name in words, from the id the record keeps: each part of it with a capital. */
export const hostWords = (host: string | null): string => (host === null || host === '' ? HOST_NOT_RECORDED : host.split('-').map(capitalized).join(' '));
