// Whose dashboard this is, in the header: the selected remote account and the machine it runs on,
// unless the Theme menu hides them. An account setting of several logins shows the selected one in a
// menu that chooses another, in the Repo menu's look. A narrow window leaves the plain text out
// before the Repo filter, and keeps the menu.
import { DeviceDesktopIcon, type Icon, PersonIcon } from '@primer/octicons-react';
import { IDENTITY } from '../theme/index.ts';
import { ChoiceMenu } from '../ui/index.ts';
import { hrefSelecting, showsAccountMenu, useSelectedAccount } from './account.ts';

const ACCOUNT_LABEL = 'Remote account';

function Named({ icon: NamedIcon, label, text }: { icon: Icon; label: string; text: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" title={`${label}: ${text}`}>
      <NamedIcon size={14} className="shrink-0" aria-label={label} />
      <span className="max-w-48 truncate">{text}</span>
    </span>
  );
}

function AccountMenu({ logins, selected }: { logins: readonly string[]; selected: string }) {
  return (
    <div data-account-menu="" className="flex shrink-0 items-center gap-1.5 text-fg-muted" title={`${ACCOUNT_LABEL}: ${selected}`}>
      <PersonIcon size={14} className="shrink-0" aria-hidden="true" />
      <div className="w-44">
        <ChoiceMenu
          label={ACCOUNT_LABEL}
          options={logins.map((login) => ({ value: login, name: login }))}
          chosen={[selected]}
          onChange={([login]) => {
            if (login !== undefined && login !== selected) window.location.hash = hrefSelecting(login, logins);
          }}
        />
      </div>
    </div>
  );
}

export function ProjectIdentity() {
  const shown = IDENTITY.use() === 'shown';
  const { data } = useSelectedAccount();
  if (!shown || data === undefined) return null;
  const menu = data.account !== null && showsAccountMenu(data.logins);
  return (
    <>
      {menu && <AccountMenu logins={data.logins} selected={data.account!} />}
      <span data-project-identity="" className="hidden items-center gap-x-3.5 text-[0.8125rem] whitespace-nowrap text-fg-muted lg:inline-flex">
        {!menu && <Named icon={PersonIcon} label={ACCOUNT_LABEL} text={data.account ?? 'No account set'} />}
        <Named icon={DeviceDesktopIcon} label="Machine" text={data.machine} />
      </span>
    </>
  );
}
