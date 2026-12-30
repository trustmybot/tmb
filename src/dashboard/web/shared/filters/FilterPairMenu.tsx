// One filter by a wheel picker, or two a reader narrows together, behind one icon button of a list's head, which says
// what is chosen in words. Two are dependent filters: turning one leaves the other only the values that occur with it, at
// once. The popover holds the choice while it is open and applies it in one change.
import { useState } from 'react';
import type { Row } from '../../api/index.ts';
import { BETWEEN_WORDS, type Wheel, WheelsMenu } from '../../ui/index.ts';
import { ANY_VALUE, anyName, type ChoiceChange, type FilterChoice, type FilterField, type FieldIcon, type ListField, occurringOptions, sameValues, type SharedMark, type WheelFields } from './facets.ts';
import { chosenLook, filterName, Mark, markOf } from './FilterMenu.tsx';
import { IconTrigger } from './IconMenu.tsx';

export interface FilterPairMenuProps extends SharedMark {
  fields: WheelFields;
  /** The rows the page's search leaves, and every field that narrows them with what is chosen in each. */
  rows: readonly Row[];
  narrowing: readonly ListField[];
  choice: FilterChoice;
  onApply: (changes: readonly ChoiceChange[]) => void;
  /** The button's one icon, with what is chosen in its place while something is. */
  icon: FieldIcon;
  startsOpen?: boolean;
  /** Told each time the popover opens. */
  onOpen?: () => void;
}

/** A wheel's turned value, null for any; a field not turned keeps what the address holds. */
type Draft = Record<string, string | null>;

const chosenName = (field: FilterField, chosen: readonly string[]) => chosenLook(field, chosen)?.text ?? anyName(field);

export const wheelsName = ([first, second]: WheelFields) => (second ? `${first.label} and ${second.label.toLowerCase()}` : first.label);

export function FilterPairMenu({ fields, rows, narrowing, choice, onApply, icon, markBoth, startsOpen, onOpen }: FilterPairMenuProps) {
  const [draft, setDraft] = useState<Draft>({});
  const [first, second] = fields;
  const drafted: FilterChoice = { ...choice, ...Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, value === null ? [] : [value]])) };
  const valuesOf = (field: FilterField, from: FilterChoice) => from[field.key] ?? [];

  const onClose = (outcome: 'kept' | 'dropped') => {
    const changes = fields.filter((field) => !sameValues(valuesOf(field, drafted), valuesOf(field, choice))).map((field): ChoiceChange => [field, valuesOf(field, drafted)]);
    if (outcome === 'kept' && changes.length > 0) onApply(changes);
    setDraft({});
  };

  const unturned: FilterChoice = { ...choice, ...Object.fromEntries(fields.map(({ key }) => [key, []])) };
  /** Of every name a wheel holds however the pair is turned, so that no turn changes its width. */
  const longestNameOf = (field: FilterField) => Math.max(...[anyName(field), ...occurringOptions(rows, narrowing, unturned, field).map(({ name }) => name)].map((name) => name.length));

  const wheelOf = (field: FilterField): Wheel => {
    const options = occurringOptions(rows, narrowing, drafted, field);
    const chosen = valuesOf(field, drafted);
    const at = chosen.length === 1 ? 1 + options.findIndex(({ value }) => value === chosen[0]) : 0;
    const markFor = (value: string | null) => field.mark && <Mark>{markOf(field, value)}</Mark>;
    const items = [{ key: ANY_VALUE, label: anyName(field), mark: markFor(null), after: false }, ...options.map(({ value, name }) => ({ key: value, label: name, title: name, mark: markFor(value), after: false }))];
    return { key: field.key, label: field.label, items, at, longestName: second && longestNameOf(field), onTurn: (to) => setDraft({ ...draft, [field.key]: to === 0 ? null : options[to - 1]!.value }) };
  };

  const dialogName = second ? `Filter by ${wheelsName(fields).toLowerCase()}` : filterName(first);
  const inForce = fields.flatMap((field) => {
    const look = chosenLook(field, valuesOf(field, choice));
    return look ? [{ ...look, said: second ? `${field.label}: ${look.inFull}` : look.inFull }] : [];
  });
  const [firstValue, secondValue] = fields.map((field) => {
    const chosen = valuesOf(field, choice);
    return chosen.length === 1 ? chosen[0] : undefined;
  });
  const sharedMark = firstValue !== undefined && secondValue !== undefined ? markBoth?.(firstValue, secondValue) : undefined;
  const buttonName = [dialogName, inForce.map(({ said }) => said).join(', ')].filter(Boolean).join(second ? '. ' : ': ');
  return (
    <WheelsMenu
      name={dialogName}
      wheels={() => fields.map(wheelOf)}
      words={fields.map((field) => `${field.label}: ${chosenName(field, valuesOf(field, drafted))}`).join(BETWEEN_WORDS)}
      startsOpen={startsOpen}
      onOpen={onOpen}
      onClose={onClose}
      attributes={{ ...(second ? { 'data-filter-pair': `${first.key}+${second.key}` } : { 'data-filter-menu': first.key }), 'data-tour': `filter-${first.key}` }}
      trigger={(control) => <IconTrigger {...control} icon={icon} name={buttonName} values={inForce} sharedMark={sharedMark && <Mark>{sharedMark}</Mark>} opens="dialog" tour={second && `filter-${second.key}`} />}
    />
  );
}
