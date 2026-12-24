// The header's plain text of whose dashboard this is: the project's remote account and the machine it
// runs on, unless the Theme menu hides them. A narrow window leaves them out before the Repo filter.
import { DeviceDesktopIcon, type Icon, PersonIcon } from '@primer/octicons-react';
import { useIdentity } from '../api/index.ts';
import { IDENTITY } from '../theme/index.ts';

function Named({ icon: NamedIcon, label, text }: { icon: Icon; label: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={`${label}: ${text}`}>
      <NamedIcon size={14} className="shrink-0" aria-label={label} />
      <span className="max-w-48 truncate">{text}</span>
    </span>
  );
}

export function ProjectIdentity() {
  const shown = IDENTITY.use() === 'shown';
  const { data } = useIdentity();
  if (!shown || data === undefined) return null;
  return (
    <span data-project-identity="" className="hidden items-center gap-x-3.5 text-[0.8125rem] whitespace-nowrap text-fg-muted lg:inline-flex">
      <Named icon={PersonIcon} label="Remote account" text={data.account ?? 'No account set'} />
      <Named icon={DeviceDesktopIcon} label="Machine" text={data.machine} />
    </span>
  );
}
