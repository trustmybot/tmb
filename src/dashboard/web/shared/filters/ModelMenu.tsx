// The filters on a run's model, collapsed into one button that says the current choice in words and opens
// one setting at a time: Vendor, Family, Model, Model ID and Effort, each listing the values the read offers under
// the choices above it, with how many runs and main sessions hold each. While the menu is open the choice is
// held in it, and its settings offer what the held choice leaves; closing it applies the choice once, and Escape drops it.
import { CpuIcon } from '@primer/octicons-react';
import { useMemo, useState } from 'react';
import { ChoicesGroup, type MenuSetting, SettingsMenu, type SettingsTrigger } from '../../ui/index.ts';
import { type ChoiceChange, type FilterChoice, sameValues } from './facets.ts';
import { chosenLook, filterName } from './FilterMenu.tsx';
import { IconTrigger } from './IconMenu.tsx';
import { MODEL_FIELDS, type ModelOptionsRead, modelSummary, optionsOf, settingWords, useDropExcluded } from './modelFilters.ts';

export interface ModelMenuProps {
  filters: FilterChoice;
  /** A hook that reads what the menu offers for the filters it is given, called on each drawing: the address's, or while the menu is open those held in it. */
  useOptions: (filters: FilterChoice) => ModelOptionsRead;
  /** Told once as the menu closes, with each setting whose choice has changed. */
  onApply: (changes: readonly ChoiceChange[]) => void;
  /** Why the menu cannot be opened, in words, shown as its tooltip; it opens when left out. */
  disabledReason?: string;
  /** Draws the button as an icon alone, with what is chosen beside it only while something is. */
  iconOnly?: boolean;
  startsOpen?: boolean;
  /** Told each time the menu opens. */
  onOpen?: () => void;
}

/** The key a list's header knows the menu by. */
export const MODEL_MENU_KEY = 'model';

function ModelTrigger({ filters, trigger: { open, onClick, ...trigger } }: { filters: FilterChoice; trigger: SettingsTrigger }) {
  const said = MODEL_FIELDS.flatMap((field) => {
    const look = chosenLook(field, filters[field.key] ?? []);
    return look ? [`${field.label}: ${look.inFull}`] : [];
  });
  const name = filterName({ label: 'Model' });
  return (
    <IconTrigger
      {...trigger}
      icon={CpuIcon}
      name={said.length > 0 ? `${name}. ${said.join(', ')}` : name}
      values={said.length > 0 ? [{ text: modelSummary(filters) }] : []}
      opens="dialog"
      open={open}
      onClick={onClick}
      onKeyDown={(e) => {
        if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
        e.preventDefault();
        onClick();
      }}
    />
  );
}

export function ModelMenu({ filters, useOptions, onApply, disabledReason, iconOnly = false, startsOpen, onOpen }: ModelMenuProps) {
  const [held, setHeld] = useState<FilterChoice | null>(null);
  const ticked = useMemo(() => ({ ...filters, ...held }), [filters, held]);
  const read = useOptions(ticked);
  useDropExcluded(ticked, read, (changes) => {
    if (held !== null) setHeld({ ...held, ...changes });
  });
  const onClose = (outcome: 'kept' | 'dropped') => {
    const changes = MODEL_FIELDS.map((field): ChoiceChange => [field, ticked[field.key] ?? []]).filter(([{ key }, values]) => !sameValues(values, filters[key] ?? []));
    if (outcome === 'kept' && changes.length > 0) onApply(changes);
    setHeld(null);
  };
  const rows = MODEL_FIELDS.map(
    (field): MenuSetting => ({
      key: field.key,
      label: field.label,
      icon: field.icon,
      current: settingWords(field, ticked),
      choices: (
        <ChoicesGroup
          label={field.label}
          allLabel={`All ${field.plural}`}
          choices={optionsOf(field, read.data).map(({ value, name, count, title }) => ({ value, label: name, count, title }))}
          chosen={ticked[field.key] ?? []}
          onChange={(values) => setHeld({ ...held, [field.key]: values })}
        />
      ),
    }),
  );
  const menu = (
    <SettingsMenu
      name="Model"
      icon={CpuIcon}
      summary={modelSummary(filters)}
      summaryOnOneLine
      rows={rows}
      disabledReason={disabledReason}
      startsOpen={startsOpen}
      onOpen={onOpen}
      onClose={onClose}
      trigger={iconOnly ? (trigger) => <ModelTrigger filters={filters} trigger={trigger} /> : undefined}
    />
  );
  return iconOnly ? (
    <div className="relative shrink-0" data-filter-menu={MODEL_MENU_KEY}>
      {menu}
    </div>
  ) : (
    menu
  );
}
