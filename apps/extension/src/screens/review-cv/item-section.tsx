// A list section of the profile (roles, skills, education, ...): every item with its provenance,
// inline editing, per-item confirmation, removal behind a second step, and an "add" form.
import { useState, type ReactNode } from 'react';
import type { ItemMeta } from '@jaa/contracts';
import { Button, Checkbox, Field, Select, type SelectOption } from '../../components';
import { Provenance } from './fact';
import { focusById, useFocusOnChange } from './focus';
import { YEAR_MONTH } from './profile-data';
import './review-cv.css';

export type ItemForm = Record<string, string>;

export interface ItemFieldSpec {
  key: string;
  label: string;
  /**
   * text: one line · long: several lines · month: `YYYY-MM` · month-or-present: `YYYY-MM` or the
   * literal "present" (a checkbox) · select: one of `options` · url: a web address.
   */
  kind?: 'text' | 'long' | 'month' | 'month-or-present' | 'select' | 'url';
  required?: boolean;
  maxLength?: number;
  options?: readonly SelectOption[];
  /** Label of the "present" checkbox of a month-or-present field. */
  presentLabel?: string;
}

export interface ItemSectionProps<T extends ItemMeta> {
  /** Section heading: "Work experience". */
  title: string;
  /** One item in words: "role". */
  singular: string;
  /** Stable prefix for element ids. */
  idPrefix: string;
  items: readonly T[];
  fields: readonly ItemFieldSpec[];
  toForm: (item: T | null) => ItemForm;
  /** Builds the item from a validated form. `base` is the item being edited, null for a new one. */
  fromForm: (form: ItemForm, base: T | null) => T;
  summarize: (item: T) => { title: string; lines: readonly string[] };
  /** Extra note under an item (e.g. why a role is not counted towards experience). */
  note?: (item: T) => string | null;
  emptyText: string;
  /** Read-only (offline, or a save is running). */
  disabled: boolean;
  /** Sends the whole new list; resolves true when it was saved. */
  onChange: (items: T[], announcement: string) => Promise<boolean>;
}

const MONTH_HINT = 'Year and month as YYYY-MM, for example 2021-03.';

function validate(fields: readonly ItemFieldSpec[], form: ItemForm): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const value = (form[field.key] ?? '').trim();
    if (value === '') {
      if (field.required === true) errors[field.key] = `Enter the ${field.label.toLowerCase()}.`;
      continue;
    }
    if (field.kind === 'month' && !YEAR_MONTH.test(value)) errors[field.key] = MONTH_HINT;
    if (field.kind === 'month-or-present' && value !== 'present' && !YEAR_MONTH.test(value)) {
      errors[field.key] = MONTH_HINT;
    }
    if (field.kind === 'url' && !/^https?:\/\/\S+$/i.test(value)) {
      errors[field.key] = 'Enter the full address, starting with https://';
    }
  }
  return errors;
}

function ItemEditor({
  id,
  singular,
  subject,
  fields,
  initial,
  disabled,
  onSubmit,
  onCancel,
}: {
  /** Id of the editor element, so the focus can be moved into it. */
  id: string;
  singular: string;
  /** "role IT Support Engineer" or "new role": completes the field labels for assistive technology. */
  subject: string;
  fields: readonly ItemFieldSpec[];
  initial: ItemForm;
  disabled: boolean;
  onSubmit: (form: ItemForm) => Promise<boolean>;
  onCancel: () => void;
}): ReactNode {
  const [form, setForm] = useState<ItemForm>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const set = (key: string, value: string): void => setForm({ ...form, [key]: value });

  const submit = async (): Promise<void> => {
    const problems = validate(fields, form);
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    setSaving(true);
    const saved = await onSubmit(form);
    setSaving(false);
    if (saved) onCancel();
  };

  return (
    <div id={id} className="jaa-rc-editor" role="group" aria-label={`Edit ${subject}`}>
      {fields.map((field) => {
        const value = form[field.key] ?? '';
        const label = `${field.label}${field.required === true ? '' : ' (optional)'}`;
        const error = errors[field.key];
        if (field.kind === 'select') {
          return (
            <Select
              key={field.key}
              label={field.label}
              value={value}
              onValueChange={(next) => set(field.key, next)}
              options={field.options ?? []}
              error={error}
              disabled={saving}
            />
          );
        }
        if (field.kind === 'month-or-present') {
          return (
            <div key={field.key} className="jaa-stack jaa-stack--tight">
              <Checkbox
                label={field.presentLabel ?? 'Ongoing'}
                checked={value === 'present'}
                onCheckedChange={(checked) => set(field.key, checked ? 'present' : '')}
                disabled={saving}
              />
              {value === 'present' ? null : (
                <Field
                  label={label}
                  value={value}
                  onValueChange={(next) => set(field.key, next)}
                  placeholder="YYYY-MM"
                  maxLength={7}
                  hint={MONTH_HINT}
                  error={error}
                  disabled={saving}
                />
              )}
            </div>
          );
        }
        return (
          <Field
            key={field.key}
            label={label}
            type={field.kind === 'url' ? 'url' : 'text'}
            value={value}
            onValueChange={(next) => set(field.key, next)}
            multiline={field.kind === 'long'}
            rows={field.kind === 'long' ? 5 : undefined}
            maxLength={field.kind === 'month' ? 7 : field.maxLength}
            placeholder={field.kind === 'month' ? 'YYYY-MM' : undefined}
            hint={field.kind === 'month' ? MONTH_HINT : undefined}
            error={error}
            required={field.required === true}
            disabled={saving}
          />
        );
      })}
      <div className="jaa-row">
        <Button size="sm" variant="primary" busy={saving} disabled={disabled} onClick={() => void submit()}>
          Save {singular}
        </Button>
        <Button size="sm" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function ItemSection<T extends ItemMeta>({
  title,
  singular,
  idPrefix,
  items,
  fields,
  toForm,
  fromForm,
  summarize,
  note,
  emptyText,
  disabled,
  onChange,
}: ItemSectionProps<T>): ReactNode {
  // The id of the item being edited, 'new' for the add form, null for none.
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const headingId = `${idPrefix}-heading`;
  const editorId = `${idPrefix}-editor`;
  const addId = `${idPrefix}-add`;
  const keepId = `${idPrefix}-keep`;

  // Opening an editor moves the focus into it; closing it returns the focus to what opened it.
  useFocusOnChange(editing, (before, now) => {
    if (now === null) {
      focusById(before === 'new' ? addId : `${idPrefix}-edit-${before}`, addId);
    } else {
      document.getElementById(editorId)?.querySelector<HTMLElement>('input, select, textarea')?.focus();
    }
  });
  useFocusOnChange(removing, (before, now) => {
    if (now === null) focusById(`${idPrefix}-remove-${before}`, addId);
    else focusById(keepId);
  });
  const unconfirmed = items.filter((item) => !item.confirmed);

  const replace = (id: string, next: T, announcement: string): Promise<boolean> =>
    onChange(
      items.map((item) => (item.id === id ? next : item)),
      announcement,
    );

  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
      <div className="jaa-rc-item__head">
        <h3 id={headingId}>
          {title} <span className="jaa-hint">({items.length})</span>
        </h3>
        {unconfirmed.length > 1 ? (
          <Button
            size="sm"
            disabled={disabled}
            onClick={() =>
              void onChange(
                items.map((item) => ({ ...item, confirmed: true })),
                `Confirmed ${unconfirmed.length} entries in ${title}`,
              )
            }
          >
            Confirm all {unconfirmed.length} in {title}
          </Button>
        ) : null}
      </div>
      {items.length === 0 ? <p className="jaa-muted">{emptyText}</p> : null}
      <ul className="jaa-rc-list" aria-labelledby={headingId}>
        {items.map((item) => {
          const summary = summarize(item);
          const subject = `${singular} ${summary.title}`;
          const extra = note?.(item) ?? null;
          if (editing === item.id) {
            return (
              <li key={item.id} className="jaa-rc-item">
                <ItemEditor
                  id={editorId}
                  singular={singular}
                  subject={subject}
                  fields={fields}
                  initial={toForm(item)}
                  disabled={disabled}
                  onSubmit={(form) => replace(item.id, fromForm(form, item), `Saved ${subject}`)}
                  onCancel={() => setEditing(null)}
                />
              </li>
            );
          }
          return (
            <li key={item.id} className="jaa-rc-item">
              <p className="jaa-rc-value">
                <strong>{summary.title}</strong>
              </p>
              {summary.lines.map((line) => (
                <p key={line} className="jaa-rc-line">
                  {line}
                </p>
              ))}
              {extra === null ? null : <p className="jaa-hint">{extra}</p>}
              <Provenance
                subject={subject}
                origin={item.origin}
                confirmed={item.confirmed}
                confidence={item.confidence}
                evidence={item.evidence}
              />
              {removing === item.id ? (
                <div className="jaa-rc-confirm" role="group" aria-label={`Remove ${subject}?`}>
                  <p>Remove this {singular} from your profile?</p>
                  <div className="jaa-row">
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={disabled}
                      onClick={() =>
                        void onChange(
                          items.filter((other) => other.id !== item.id),
                          `Removed ${subject}`,
                        ).then(() => setRemoving(null))
                      }
                    >
                      Yes, remove <span className="jaa-visually-hidden">{subject}</span>
                    </Button>
                    <Button id={keepId} size="sm" onClick={() => setRemoving(null)}>
                      Keep it
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="jaa-row">
                  <Button
                    id={`${idPrefix}-edit-${item.id}`}
                    size="sm"
                    disabled={disabled}
                    onClick={() => setEditing(item.id)}
                  >
                    Edit <span className="jaa-visually-hidden">{subject}</span>
                  </Button>
                  {item.confirmed ? null : (
                    <Button
                      size="sm"
                      disabled={disabled}
                      onClick={() =>
                        void replace(item.id, { ...item, confirmed: true }, `Confirmed ${subject}`)
                      }
                    >
                      Confirm <span className="jaa-visually-hidden">{subject}</span>
                    </Button>
                  )}
                  <Button
                    id={`${idPrefix}-remove-${item.id}`}
                    size="sm"
                    variant="ghost"
                    disabled={disabled}
                    onClick={() => setRemoving(item.id)}
                  >
                    Remove <span className="jaa-visually-hidden">{subject}</span>
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {editing === 'new' ? (
        <ItemEditor
          id={editorId}
          singular={singular}
          subject={`new ${singular}`}
          fields={fields}
          initial={toForm(null)}
          disabled={disabled}
          onSubmit={(form) => onChange([...items, fromForm(form, null)], `Added ${singular}`)}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <div>
          <Button id={addId} size="sm" disabled={disabled} onClick={() => setEditing('new')}>
            Add {singular}
          </Button>
        </div>
      )}
    </section>
  );
}
