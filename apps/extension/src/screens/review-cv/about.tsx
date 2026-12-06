// "About you": name, contact, where you live, job title and summary as one clean card. One tap on
// Edit opens all of them as one form; Save sends one draft.
import { useId, useState, type ReactNode } from 'react';
import type { Field as ProfileField, LocationValue, ProfileData } from '@jaa/contracts';
import { Button, Field, Select } from '../../components';
import { countryOptions } from '../preferences/countries';
import { CardHead, CheckBadge, needsCheck } from './card-head';
import { focusById, useFocusOnChange } from './focus';
import { locationText, withLocation, withText, type TextScalarPath } from './profile-data';
import './review-cv.css';

interface AboutForm {
  fullName: string;
  email: string;
  phone: string;
  city: string;
  country: string;
  headline: string;
  summary: string;
}

const text = (field: ProfileField<string>): string | null =>
  field.value === null || field.value.trim() === '' ? null : field.value;

function toForm(data: ProfileData): AboutForm {
  return {
    fullName: text(data.contact.fullName) ?? '',
    email: text(data.contact.email) ?? '',
    phone: text(data.contact.phone) ?? '',
    city: data.contact.location.value?.city ?? '',
    country: data.contact.location.value?.country ?? '',
    headline: text(data.headline) ?? '',
    summary: text(data.summary) ?? '',
  };
}

const TEXT_PATHS: readonly [TextScalarPath, keyof AboutForm][] = [
  ['contact.fullName', 'fullName'],
  ['contact.email', 'email'],
  ['contact.phone', 'phone'],
  ['headline', 'headline'],
  ['summary', 'summary'],
];

/** The profile with every changed field of the form applied; null when nothing changed. */
export function applyAboutForm(data: ProfileData, form: AboutForm): ProfileData | null {
  const before = toForm(data);
  let next = data;
  let changed = false;
  for (const [path, key] of TEXT_PATHS) {
    const value = form[key].trim();
    if (value === before[key].trim()) continue;
    next = withText(next, path, value === '' ? null : value);
    changed = true;
  }
  const city = form.city.trim();
  if (city !== before.city.trim() || form.country !== before.country) {
    const region = data.contact.location.value?.region ?? null;
    const location: LocationValue | null =
      city === '' && form.country === '' && region === null
        ? null
        : {
            raw: [city, region, form.country].filter((part) => part !== null && part !== '').join(', '),
            city: city === '' ? null : city,
            region,
            country: form.country === '' ? null : form.country,
          };
    next = withLocation(next, location);
    changed = true;
  }
  return changed ? next : null;
}

export interface AboutCardProps {
  data: ProfileData;
  disabled: boolean;
  /** Sends the whole profile; resolves true when it was saved. */
  onSave: (next: ProfileData, announcement: string) => Promise<boolean>;
}

export function AboutCard({ data, disabled, onSave }: AboutCardProps): ReactNode {
  const id = useId();
  const headingId = `${id}-title`;
  const editId = `${id}-edit`;
  const firstId = `${id}-name`;
  const [form, setForm] = useState<AboutForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [emailError, setEmailError] = useState<string | undefined>();
  useFocusOnChange(form === null, (_before, closed) => focusById(closed ? editId : firstId));

  const set = (patch: Partial<AboutForm>): void =>
    setForm((current) => ({ ...(current ?? toForm(data)), ...patch }));

  const save = async (): Promise<void> => {
    if (form === null) return;
    const email = form.email.trim();
    if (email !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setEmailError('This does not look like an email address.');
      return;
    }
    setEmailError(undefined);
    const next = applyAboutForm(data, form);
    if (next === null) {
      setForm(null);
      return;
    }
    setSaving(true);
    const saved = await onSave(next, 'Saved your details');
    setSaving(false);
    if (saved) setForm(null);
  };

  const rows: {
    label: string;
    field: { confidence: number | null; confirmed: boolean };
    value: string | null;
  }[] = [
    { label: 'Name', field: data.contact.fullName, value: text(data.contact.fullName) },
    { label: 'Email', field: data.contact.email, value: text(data.contact.email) },
    { label: 'Phone', field: data.contact.phone, value: text(data.contact.phone) },
    {
      label: 'Lives in',
      field: data.contact.location,
      value: locationText(data.contact.location.value),
    },
    { label: 'Job title', field: data.headline, value: text(data.headline) },
    { label: 'About me', field: data.summary, value: text(data.summary) },
  ];

  return (
    <section className="jaa-card jaa-rc-card" aria-labelledby={headingId}>
      <CardHead
        id={headingId}
        icon="user"
        tone="violet"
        title="About you"
        action={
          form === null ? (
            <Button
              id={editId}
              size="sm"
              variant="soft"
              disabled={disabled}
              onClick={() => setForm(toForm(data))}
            >
              Edit <span className="jaa-visually-hidden">About you</span>
            </Button>
          ) : undefined
        }
      />
      {form === null ? (
        <dl className="jaa-rc-facts">
          {rows.map((row) => (
            <div key={row.label} className="jaa-rc-facts__row">
              <dt>{row.label}</dt>
              <dd>
                {row.value === null ? (
                  <span className="jaa-muted">Not added</span>
                ) : (
                  <span className="jaa-rc-value">{row.value}</span>
                )}
                {row.value !== null && needsCheck(row.field) ? <CheckBadge /> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="jaa-rc-editor" role="group" aria-label="Edit About you">
          <Field
            id={firstId}
            label="Full name"
            value={form.fullName}
            onValueChange={(fullName) => set({ fullName })}
            maxLength={200}
            autoComplete="name"
            disabled={saving}
          />
          <Field
            label="Email"
            type="email"
            value={form.email}
            onValueChange={(email) => set({ email })}
            maxLength={254}
            autoComplete="email"
            error={emailError}
            disabled={saving}
          />
          <Field
            label="Phone"
            type="tel"
            value={form.phone}
            onValueChange={(phone) => set({ phone })}
            maxLength={40}
            autoComplete="tel"
            disabled={saving}
          />
          <Field
            label="City you live in"
            value={form.city}
            onValueChange={(city) => set({ city })}
            maxLength={120}
            disabled={saving}
          />
          <Select
            label="Country you live in"
            value={form.country}
            onValueChange={(country) => set({ country })}
            options={countryOptions()}
            placeholder="Choose a country…"
            disabled={saving}
          />
          <Field
            label="Job title"
            value={form.headline}
            onValueChange={(headline) => set({ headline })}
            maxLength={300}
            placeholder="e.g. IT Support Engineer"
            disabled={saving}
          />
          <Field
            label="About me (short)"
            value={form.summary}
            onValueChange={(summary) => set({ summary })}
            multiline
            rows={4}
            maxLength={4000}
            disabled={saving}
          />
          <div className="jaa-row">
            <Button variant="primary" size="sm" busy={saving} disabled={disabled} onClick={() => void save()}>
              Save
            </Button>
            <Button size="sm" disabled={saving} onClick={() => setForm(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
