// The one map from a status the dashboard shows to its tone, icon and word. Every status badge, row
// icon and spotlight reads it, so no page picks a status's colour; colour is never the only signal,
// as each status has its own icon and its word.
import {
  BlockedIcon,
  CheckCircleFillIcon,
  CheckCircleIcon,
  CheckIcon,
  CircleIcon,
  CircleSlashIcon,
  ClockIcon,
  DashIcon,
  DotFillIcon,
  EyeIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  IssueClosedIcon,
  IssueDraftIcon,
  IssueOpenedIcon,
  LawIcon,
  NoteIcon,
  PlayIcon,
  ShieldCheckIcon,
  ShieldXIcon,
  SkipIcon,
  SquareFillIcon,
  SquareIcon,
  ThumbsupIcon,
  TrashIcon,
  UploadIcon,
  VerifiedIcon,
  XCircleFillIcon,
  XIcon,
  type Icon,
} from '@primer/octicons-react';

export const TONES = ['ok', 'run', 'bad', 'warn', 'neutral'] as const;
export type Tone = (typeof TONES)[number];

export const toneClass = (tone: Tone) => `tmb-tone-${tone}`;

export interface StatusLook {
  tone: Tone;
  icon: Icon;
  word: string;
}

const look = (tone: Tone, icon: Icon, word: string): StatusLook => ({ tone, icon, word });

export const STATUS: Readonly<Record<string, StatusLook>> = {
  open: look('ok', IssueOpenedIcon, 'open'),
  approved: look('ok', ThumbsupIcon, 'approved'),
  done: look('ok', CheckCircleFillIcon, 'done'),
  merged: look('ok', GitMergeIcon, 'merged'),
  passed: look('ok', CheckIcon, 'passed'),
  pass: look('ok', VerifiedIcon, 'pass'),
  pushed: look('ok', UploadIcon, 'pushed'),
  allow: look('ok', ShieldCheckIcon, 'allow'),
  finished: look('ok', CheckCircleIcon, 'finished'),

  running: look('run', PlayIcon, 'running'),
  in_progress: look('run', DotFillIcon, 'in progress'),

  failed: look('bad', XCircleFillIcon, 'failed'),
  fail: look('bad', XIcon, 'fail'),
  refused: look('bad', BlockedIcon, 'refused'),
  deny: look('bad', ShieldXIcon, 'deny'),

  in_review: look('warn', EyeIcon, 'in review'),
  pr_open: look('warn', GitPullRequestIcon, 'pr open'),
  pending: look('warn', ClockIcon, 'pending'),
  not_run: look('warn', CircleSlashIcon, 'not run'),

  closed: look('neutral', IssueClosedIcon, 'closed'),
  abandoned: look('neutral', TrashIcon, 'abandoned'),
  draft: look('neutral', IssueDraftIcon, 'draft'),
  not_planned: look('neutral', SkipIcon, 'not planned'),
  skipped: look('neutral', DashIcon, 'skipped'),
  stopped: look('neutral', SquareFillIcon, 'stopped'),
  ended: look('neutral', SquareIcon, 'ended'),
  note: look('neutral', NoteIcon, 'note'),
  decision: look('neutral', LawIcon, 'decision'),
};

const UNKNOWN_ICON = CircleIcon;

/** A status's look: its entry in the map, or a neutral circle and its own words for one the map does not know. */
export function statusLook(value: unknown): StatusLook {
  const key = value === null || value === undefined || value === '' ? '' : String(value);
  return STATUS[key] ?? look('neutral', UNKNOWN_ICON, key ? key.replace(/_/g, ' ') : '—');
}

/** Whether a status is work under way, the one kind of status that animates. */
export const isRunning = (value: unknown) => statusLook(value).tone === 'run';
