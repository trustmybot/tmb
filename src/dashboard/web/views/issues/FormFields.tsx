import { useId, type ReactNode } from 'react';
import type { IssueForm, IssueFormField } from '../../api/index.ts';
import { FIELD } from '../../shared/index.ts';
import { ChoiceMenu, Markdown } from '../../ui/index.ts';
import type { Answers } from './draft.ts';

export const CAPTION = 'block text-sm font-semibold text-fg';

/** The words after a required field's name. */
export const Required = () => <span className="font-normal text-fg-muted"> (required)</span>;

function Field({ field, answer, onAnswer }: { field: IssueFormField; answer: string | string[] | undefined; onAnswer: (answer: string | string[]) => void }) {
  const id = useId();
  const described = field.description ? `${id}-about` : undefined;
  const text = typeof answer === 'string' ? answer : '';
  const picked = Array.isArray(answer) ? answer : [];
  const about = field.description && (
    <div id={described}>
      <Markdown className="text-xs text-fg-muted">{field.description}</Markdown>
    </div>
  );
  const frame = (caption: ReactNode, control: ReactNode) => (
    <div className="space-y-1" data-form-field={field.id}>
      {caption}
      {about}
      {control}
    </div>
  );
  if (field.type === 'checkboxes') {
    return (
      <fieldset aria-describedby={described} className="space-y-1" data-form-field={field.id}>
        <legend className={CAPTION}>
          {field.label}
          {field.required && <Required />}
        </legend>
        {about}
        {field.options.map((option) => {
          const box = typeof option === 'string' ? { label: option, required: false } : option;
          return (
            <label key={box.label} className="flex items-start gap-2 text-sm text-fg">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0 accent-(--tmb-teal)"
                checked={picked.includes(box.label)}
                onChange={(e) => onAnswer(e.target.checked ? [...picked, box.label] : picked.filter((label) => label !== box.label))}
              />
              <span>
                {box.label}
                {box.required && <Required />}
              </span>
            </label>
          );
        })}
      </fieldset>
    );
  }
  if (field.type === 'dropdown') {
    return frame(
      <span className={CAPTION}>
        {field.label}
        {field.required && <Required />}
      </span>,
      <ChoiceMenu
        label={field.label}
        none="Nothing chosen"
        multi={field.multiple}
        options={field.options.map((o) => (typeof o === 'string' ? o : o.label)).map((name) => ({ value: name, name }))}
        chosen={field.multiple ? picked : text ? [text] : []}
        onChange={(values) => onAnswer(field.multiple ? values : (values[0] ?? ''))}
      />,
    );
  }
  const caption = (
    <label htmlFor={id} className={CAPTION}>
      {field.label}
      {field.required && <Required />}
    </label>
  );
  const shared = { id, value: text, 'aria-describedby': described };
  return frame(
    caption,
    field.type === 'input' ? (
      <input {...shared} className={FIELD} onChange={(e) => onAnswer(e.target.value)} />
    ) : (
      <textarea {...shared} className={`${FIELD} min-h-24 resize-y ${field.render === null ? '' : 'font-mono'}`} onChange={(e) => onAnswer(e.target.value)} />
    ),
  );
}

/** An issue form's fields, each with its question, its help text and its answer; a required one says so in words. */
export function FormFields({ form, answers, onAnswer }: { form: IssueForm; answers: Answers; onAnswer: (id: string, answer: string | string[]) => void }) {
  return form.fields.map((field) => <Field key={field.id} field={field} answer={answers[field.id]} onAnswer={(answer) => onAnswer(field.id, answer)} />);
}
