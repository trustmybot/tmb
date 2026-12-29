// What the rows of Runs & Gates draw for a value of each filter, for its menu to show beside the value's name.
import { AppLogo, Avatar, endingStatus, type FilterField, NO_VALUE, StatusCircle } from '../../shared/index.ts';

type MarkOf = NonNullable<FilterField['mark']>;

/** Who has a mark of their own; an agent's is its model's maker, which its role does not tell. */
const HAS_OWN_MARK: ReadonlySet<string> = new Set(['human', 'tmb']);
export const roleMark: MarkOf = (role) => (HAS_OWN_MARK.has(role) ? <Avatar author={role} size="small" /> : null);

export const hostMark: MarkOf = (host) => (host === NO_VALUE ? null : <AppLogo host={host} size="small" isNamedBeside />);

export const statusMark: MarkOf = (status) => <StatusCircle status={status} />;

export const endingMark: MarkOf = (ending) => <StatusCircle status={endingStatus(ending === NO_VALUE ? null : ending)} />;
