import { BeakerIcon, BookIcon, BugIcon, CheckboxIcon, DiamondIcon, type Icon, RocketIcon, TelescopeIcon, ToolsIcon, ZapIcon } from '@primer/octicons-react';
import { capitalized } from './issueWords.ts';
import { Named } from '../../shared/index.ts';

const TYPE_ICONS: Readonly<Record<string, Icon>> = {
  bug: BugIcon,
  feature: RocketIcon,
  improvement: ZapIcon,
  docs: BookIcon,
  test: BeakerIcon,
  chore: ToolsIcon,
  research: TelescopeIcon,
  task: CheckboxIcon,
};
export const OTHER_TYPE_ICON = DiamondIcon;

/** A type's icon alone, for beside its name. */
export function TypeShape({ type }: { type: string }) {
  const IconOfType = TYPE_ICONS[type.toLowerCase()] ?? OTHER_TYPE_ICON;
  return <IconOfType size={14} aria-hidden="true" />;
}

export const TypeIcon = ({ type }: { type: string }) => (
  <Named name={capitalized(type)} data-issue-type={type}>
    <TypeShape type={type} />
  </Named>
);
