// The one map from a status the dashboard shows to its tone, icon and word. Every status badge, row
// icon and hover highlight reads it, so no page picks a status's colour; colour is never the only signal,
// as each status has its own icon and its word.
import {
  AlertIcon,
  BlockedIcon,
  CheckCircleFillIcon,
  CheckCircleIcon,
  CheckIcon,
  CheckboxIcon,
  ChecklistIcon,
  CircleIcon,
  CircleSlashIcon,
  CopyIcon,
  CodeReviewIcon,
  ClockIcon,
  DashIcon,
  DotFillIcon,
  EyeClosedIcon,
  EyeIcon,
  FileRemovedIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  HistoryIcon,
  HourglassIcon,
  InboxIcon,
  IssueClosedIcon,
  IssueDraftIcon,
  IssueOpenedIcon,
  IssueTrackedByIcon,
  LawIcon,
  LockIcon,
  MegaphoneIcon,
  ListUnorderedIcon,
  NoEntryIcon,
  NoteIcon,
  PauseIcon,
  PersonFillIcon,
  PencilIcon,
  PersonIcon,
  PlayIcon,
  QuestionIcon,
  ReportIcon,
  ShieldCheckIcon,
  ShieldXIcon,
  SignOutIcon,
  SkipIcon,
  SquareFillIcon,
  TasklistIcon,
  SquareIcon,
  StopIcon,
  StopwatchIcon,
  SyncIcon,
  ThumbsdownIcon,
  ThumbsupIcon,
  ToolsIcon,
  TrashIcon,
  UndoIcon,
  UnlinkIcon,
  UnverifiedIcon,
  UploadIcon,
  VerifiedIcon,
  XCircleFillIcon,
  XCircleIcon,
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
  task_failed: look('bad', XCircleIcon, 'task failed'),
  review_failed: look('bad', CodeReviewIcon, 'review failed'),

  no_event: look('warn', HourglassIcon, 'no event'),
  frozen: look('warn', PauseIcon, 'frozen'),
  in_review: look('warn', EyeIcon, 'in review'),
  pr_open: look('warn', GitPullRequestIcon, 'pr open'),
  pending: look('warn', ClockIcon, 'pending'),
  not_run: look('warn', CircleSlashIcon, 'not run'),
  review_stale: look('warn', HistoryIcon, 'review stale'),
  outcomes_unmet: look('warn', ChecklistIcon, 'outcomes unmet'),
  outcomes_missing: look('warn', TasklistIcon, 'outcomes missing'),
  close_missed: look('warn', IssueTrackedByIcon, 'close missed'),
  text_edited: look('warn', PencilIcon, 'text edited'),
  ticks_unconfirmed: look('warn', UnverifiedIcon, 'ticks unconfirmed'),
  decision_waits: look('warn', PersonIcon, 'decision waits for the user'),

  closed: look('neutral', IssueClosedIcon, 'closed'),
  pr_closed: look('neutral', GitPullRequestClosedIcon, 'closed'),
  abandoned: look('neutral', TrashIcon, 'abandoned'),
  draft: look('neutral', IssueDraftIcon, 'draft'),
  backlog: look('neutral', InboxIcon, 'backlog'),
  todo: look('neutral', ListUnorderedIcon, 'todo'),
  duplicate: look('neutral', CopyIcon, 'duplicate'),
  not_planned: look('neutral', SkipIcon, 'not planned'),
  skipped: look('neutral', DashIcon, 'skipped'),
  stopped: look('neutral', SquareFillIcon, 'stopped'),
  ended: look('neutral', SquareIcon, 'ended'),
  locked: look('neutral', LockIcon, 'locked'),
  note: look('neutral', NoteIcon, 'note'),
  decision: look('neutral', LawIcon, 'decision'),

  check_fixed: look('ok', ToolsIcon, 'fixed'),
  check_rerun: look('ok', SyncIcon, 'passed on a rerun'),
  check_merged_red: look('bad', AlertIcon, 'merged while failing'),
  check_open: look('bad', StopIcon, 'still failing'),
  check_closed: look('neutral', NoEntryIcon, 'closed while failing'),
  check_gone: look('neutral', EyeClosedIcon, 'no longer runs'),
  check_not_known: look('neutral', QuestionIcon, 'not known yet'),

  message_active: look('neutral', MegaphoneIcon, 'active'),
  message_not_claimed: look('neutral', StopwatchIcon, 'not claimed'),
  message_claimed: look('neutral', PersonFillIcon, 'claimed'),
  message_withdrawn: look('neutral', UndoIcon, 'withdrawn'),
  message_declined: look('neutral', ThumbsdownIcon, 'declined'),
  message_given_up: look('neutral', SignOutIcon, 'given up'),

  graph_ok: look('ok', CheckboxIcon, 'up to date'),
  graph_broken: look('bad', UnlinkIcon, 'broken'),
  graph_review: look('warn', ReportIcon, 'needs review'),
  code_gone: look('bad', FileRemovedIcon, 'code is gone'),
};

const UNKNOWN_ICON = CircleIcon;

/** A status's look: its entry in the map, or a neutral circle and its own words for one the map does not know. */
export function statusLook(value: unknown): StatusLook {
  const key = value === null || value === undefined || value === '' ? '' : String(value);
  return STATUS[key] ?? look('neutral', UNKNOWN_ICON, key ? key.replace(/_/g, ' ') : '—');
}
