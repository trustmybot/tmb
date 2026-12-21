import type { Icon } from '@primer/octicons-react';
import { statusLook, toneClass, type Tone } from './status.ts';

export function taskState(state: unknown): { icon: Icon; className: string; tone: Tone } {
  const { icon, tone } = statusLook(state);
  return { icon, className: `${toneClass(tone)} text-(--tone-text)`, tone };
}

export const statusText = (v: unknown): string => (v === null || v === undefined || v === '' ? '—' : String(v).replace(/_/g, ' '));
