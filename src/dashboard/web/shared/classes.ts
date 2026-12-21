import { buttonClass } from '../ui/index.ts';

export const BUTTON = buttonClass('default', 'small');
export const FIELD =
  'w-full rounded-control border border-(--tmb-line) bg-(--tmb-field) px-2 py-1 text-sm text-fg shadow-(--tmb-hl) backdrop-blur-md transition-[border-color,box-shadow] placeholder:text-fg-muted hover:border-(--tmb-line-strong) focus-visible:border-(--tmb-teal) focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-(--tmb-teal)/20 disabled:cursor-not-allowed disabled:opacity-50';
