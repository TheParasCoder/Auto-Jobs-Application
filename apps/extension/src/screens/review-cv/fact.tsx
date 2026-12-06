// One scalar fact of the profile (name, email, headline, ...): its value, where it came from, how
// sure the extraction was, the CV snippets behind it, inline editing and the per-item confirmation.
import { useId, useState, type ReactNode } from 'react';
import type { Evidence, Field as ProfileField, LocationValue } from '@jaa/contracts';
import type { FieldOrigin } from '@jaa/contracts/enums';
import { Badge, Button, EvidenceList, Field, Select } from '../../components';
import { formatPercent } from '../../lib/format';
import { countryOptions } from '../preferences/countries';
import { focusById, useFocusOnChange } from './focus';
import { confidenceWord, evidenceItems, locationText } from './profile-data';
import './review-cv.css';

const ORIGIN_LABELS: Readonly<Record<FieldOrigin, string>> = {
  extracted: 'From your CV',
  user: 'Entered by you',
  manual: 'Entered by you',
};

export interface ProvenanceProps {
  /** What the fact is, for accessible names: "Email", "role IT Support Engineer". */
  subject: string;
  origin: FieldOrigin;
  confirmed: boolean;
  confidence: number | null;
  evidence: readonly Evidence[];
  /** false: there is no value, so there is nothing to confirm. */
  hasValue?: boolean;
}

/** Status in words (never colour alone), the confidence as a word and a percentage, and the snippets. */
export function Provenance({
  subject,
  origin,
  confirmed,
  confidence,
  evidence,
  hasValue = true,
}: ProvenanceProps): ReactNode {
  if (!hasValue) return null;
  return (
    <div className="jaa-rc-provenance">
      <div className="jaa-row">
        {confirmed ? (
          <Badge tone="success">Confirmed</Badge>
        ) : (
          <Badge tone="warning">Needs your confirmation</Badge>
        )}
        <Badge>{ORIGIN_LABELS[origin]}</Badge>
        {confidence === null ? null : (
          <span className="jaa-hint">
            Confidence: {confidenceWord(confidence)} ({formatPercent(confidence)})
          </span>
        )}
      </div>
      {origin !== 'extracted' ? null : evidence.length === 0 ? (
        <p className="jaa-hint">No supporting text was found in the CV for this.</p>
      ) : (
        <details className="jaa-rc-evidence">
          <summary>
            Evidence for {subject} ({evidence.length})
          </summary>
          <EvidenceList items={evidenceItems(evidence)} label={`Evidence for ${subject}`} />
        </details>
      )}
    </div>
  );
}

interface FactFrameProps {
  label: string;
  field: ProfileField<unknown>;
  /** The value as text; null when empty. */
  text: string | null;
  /** Read-only (offline, or a save is running). */
  disabled: boolean;
  editing: boolean;
  onEdit: () => void;
  onConfirm: () => void;
  editor: ReactNode;
  /** Id of the Edit button (focused when the editor closes). */
  editId: string;
  /** Id of the first control of the editor (focused when it opens). */
  inputId: string;
}

function FactFrame({
  label,
  field,
  text,
  disabled,
  editing,
  onEdit,
  onConfirm,
  editor,
  editId,
  inputId,
}: FactFrameProps): ReactNode {
  useFocusOnChange(editing, (_before, open) => focusById(open ? inputId : editId));
  if (editing) return <div className="jaa-rc-fact">{editor}</div>;
  return (
    <div className="jaa-rc-fact" role="group" aria-label={label}>
      <p className="jaa-label">{label}</p>
      {text === null ? <p className="jaa-muted">Not provided</p> : <p className="jaa-rc-value">{text}</p>}
      <Provenance
        subject={label}
        origin={field.origin}
        confirmed={field.confirmed}
        confidence={field.confidence}
        evidence={field.evidence}
        hasValue={text !== null}
      />
      <div className="jaa-row">
        <Button id={editId} size="sm" disabled={disabled} onClick={onEdit}>
          {text === null ? 'Add' : 'Edit'} <span className="jaa-visually-hidden">{label}</span>
        </Button>
        {text !== null && !field.confirmed ? (
          <Button size="sm" disabled={disabled} onClick={onConfirm}>
            Confirm <span className="jaa-visually-hidden">{label}</span>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export interface ScalarFactProps {
  label: string;
  field: ProfileField<string>;
  disabled: boolean;
  type?: 'text' | 'email' | 'tel';
  multiline?: boolean;
  maxLength: number;
  /** null clears the fact. Resolves true when the change was saved. */
  onSave: (value: string | null) => Promise<boolean>;
  onConfirm: () => void;
}

export function ScalarFact({
  label,
  field,
  disabled,
  type = 'text',
  multiline = false,
  maxLength,
  onSave,
  onConfirm,
}: ScalarFactProps): ReactNode {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const current = field.value === null || field.value.trim() === '' ? null : field.value;

  const save = async (): Promise<void> => {
    const next = text.trim() === '' ? null : text.trim();
    if (next === current) {
      setEditing(false);
      return;
    }
    setSaving(true);
    const saved = await onSave(next);
    setSaving(false);
    if (saved) setEditing(false);
  };

  return (
    <FactFrame
      label={label}
      field={field}
      text={current}
      disabled={disabled}
      editing={editing}
      onEdit={() => {
        setText(current ?? '');
        setEditing(true);
      }}
      onConfirm={onConfirm}
      editId={`${id}-edit`}
      inputId={`${id}-input`}
      editor={
        <>
          <Field
            id={`${id}-input`}
            label={label}
            type={type}
            value={text}
            onValueChange={setText}
            multiline={multiline}
            rows={multiline ? 5 : undefined}
            maxLength={maxLength}
            hint="Saving marks this as entered and confirmed by you."
            disabled={saving}
          />
          <div className="jaa-row">
            <Button size="sm" variant="primary" busy={saving} disabled={disabled} onClick={() => void save()}>
              Save <span className="jaa-visually-hidden">{label}</span>
            </Button>
            <Button size="sm" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </>
      }
    />
  );
}

export interface LocationFactProps {
  field: ProfileField<LocationValue>;
  disabled: boolean;
  onSave: (value: LocationValue | null) => Promise<boolean>;
  onConfirm: () => void;
}

export function LocationFact({ field, disabled, onSave, onConfirm }: LocationFactProps): ReactNode {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ city: '', region: '', country: '' });
  const [saving, setSaving] = useState(false);

  const save = async (): Promise<void> => {
    const city = draft.city.trim();
    const region = draft.region.trim();
    const value: LocationValue | null =
      city === '' && region === '' && draft.country === ''
        ? null
        : {
            raw: [city, region, draft.country].filter((part) => part !== '').join(', '),
            city: city === '' ? null : city,
            region: region === '' ? null : region,
            country: draft.country === '' ? null : draft.country,
          };
    setSaving(true);
    const saved = await onSave(value);
    setSaving(false);
    if (saved) setEditing(false);
  };

  return (
    <FactFrame
      label="Location"
      field={field}
      text={locationText(field.value)}
      disabled={disabled}
      editing={editing}
      onEdit={() => {
        setDraft({
          city: field.value?.city ?? '',
          region: field.value?.region ?? '',
          country: field.value?.country ?? '',
        });
        setEditing(true);
      }}
      onConfirm={onConfirm}
      editId={`${id}-edit`}
      inputId={`${id}-input`}
      editor={
        <>
          <Field
            id={`${id}-input`}
            label="Location: city"
            value={draft.city}
            onValueChange={(city) => setDraft({ ...draft, city })}
            maxLength={120}
            disabled={saving}
          />
          <Field
            label="Location: region or state (optional)"
            value={draft.region}
            onValueChange={(region) => setDraft({ ...draft, region })}
            maxLength={120}
            disabled={saving}
          />
          <Select
            label="Location: country"
            value={draft.country}
            onValueChange={(country) => setDraft({ ...draft, country })}
            options={countryOptions()}
            placeholder="Choose a country…"
            disabled={saving}
          />
          <div className="jaa-row">
            <Button size="sm" variant="primary" busy={saving} disabled={disabled} onClick={() => void save()}>
              Save <span className="jaa-visually-hidden">Location</span>
            </Button>
            <Button size="sm" disabled={saving} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </>
      }
    />
  );
}
