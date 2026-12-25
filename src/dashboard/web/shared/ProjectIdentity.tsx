// Whose dashboard this is, folded into the header's Live control: its popover names the remote
// account and the machine the dashboard runs on, unless the Theme menu hides them. With an account
// set, its row chooses among the setting's logins and every account at once; with none set the row
// says so in words.
import { DeviceDesktopIcon, PersonIcon } from '@primer/octicons-react';
import { ALL_ACCOUNTS } from '../../../account-choice.ts';
import type { Identity } from '../api/index.ts';
import { IDENTITY } from '../theme/index.ts';
import { ChoiceMenu, LiveControl, type LiveDetail } from '../ui/index.ts';
import { hrefSelecting, useSelectedAccount } from './account.ts';

const ACCOUNT_LABEL = 'Remote account';
const ALL_ACCOUNTS_NAME = 'All accounts';
/** What the account's row reads while the project has no remote account set. */
export const NO_ACCOUNT = 'No account set';

function AccountChoice({ logins, chosen }: { logins: readonly string[]; chosen: string }) {
  return (
    <ChoiceMenu
      label={ACCOUNT_LABEL}
      options={[...logins.map((login) => ({ value: login, name: login })), { value: ALL_ACCOUNTS, name: ALL_ACCOUNTS_NAME }]}
      chosen={[chosen]}
      onChange={([choice]) => {
        if (choice !== undefined && choice !== chosen) window.location.hash = hrefSelecting(choice, logins);
      }}
    />
  );
}

/** The popover's rows for one identity: the account's, then the machine's. */
export function identityDetails({ account, all, logins, machine }: Identity): LiveDetail[] {
  const chosen = all ? ALL_ACCOUNTS : account;
  return [
    { label: ACCOUNT_LABEL, icon: PersonIcon, content: chosen === null ? NO_ACCOUNT : <AccountChoice logins={logins} chosen={chosen} /> },
    { label: 'Machine', icon: DeviceDesktopIcon, content: machine },
  ];
}

export function ProjectIdentity() {
  const shown = IDENTITY.use() === 'shown';
  const { data } = useSelectedAccount();
  return <LiveControl details={shown && data !== undefined ? identityDetails(data) : []} />;
}
