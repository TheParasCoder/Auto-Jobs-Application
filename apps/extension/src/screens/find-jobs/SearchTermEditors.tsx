// The job titles and places of one search, shown as removable chips in the search card. Keyboard:
// Enter in a text field adds the entry, every chip has its own Remove button, and focus goes back to
// the text field (or to the place form's opener) after a change so it is never lost.
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { TargetLocation } from '@jaa/contracts';
import { Button, Disclosure, Field, Icon } from '../../components';
import { announce } from '../../state/announce';
import { FjIcon } from './JobBadges';
import {
  countryName,
  formatLocation,
  MAX_CITY_LENGTH,
  MAX_SEARCH_LOCATIONS,
  MAX_SEARCH_TITLES,
  MAX_TITLE_LENGTH,
  sameLocation,
  shortLocation,
} from './labels';

/** After the render that removes the clicked button; the first id that can take focus wins. */
function focusLater(...ids: string[]): void {
  setTimeout(() => {
    for (const id of ids) {
      const element = document.getElementById(id);
      if (element === null) continue;
      element.focus();
      if (document.activeElement === element) return;
    }
  }, 0);
}

interface ChipListProps {
  label: string;
  items: readonly { key: string; text: string; name: string }[];
  emptyText: string;
  disabled: boolean;
  onRemove: (index: number) => void;
}

function ChipList({ label, items, emptyText, disabled, onRemove }: ChipListProps): ReactNode {
  if (items.length === 0) return <p className="jaa-hint">{emptyText}</p>;
  return (
    <ul className="jaa-fj-chips" aria-label={label}>
      {items.map((item, index) => (
        <li key={item.key} className="jaa-fj-chip">
          <span>{item.text}</span>
          <button
            type="button"
            className="jaa-fj-chip__remove"
            disabled={disabled}
            aria-label={`Remove ${item.name}`}
            onClick={() => onRemove(index)}
          >
            <span aria-hidden="true">×</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export interface TitlesEditorProps {
  titles: readonly string[];
  onChange: (titles: string[]) => void;
  disabled?: boolean;
}

export function TitlesEditor({ titles, onChange, disabled = false }: TitlesEditorProps): ReactNode {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const inputId = useId();
  const errorId = useId();
  const headingId = useId();

  const add = (event: FormEvent): void => {
    event.preventDefault();
    const title = draft.trim().replace(/\s+/g, ' ');
    if (title === '') return setError('Type a job title first.');
    if (title.length > MAX_TITLE_LENGTH) return setError(`Use at most ${MAX_TITLE_LENGTH} characters.`);
    if (titles.some((existing) => existing.toLowerCase() === title.toLowerCase())) {
      return setError('That title is already in the list.');
    }
    if (titles.length >= MAX_SEARCH_TITLES) return setError(`You can add up to ${MAX_SEARCH_TITLES} titles.`);
    onChange([...titles, title]);
    setDraft('');
    setError(undefined);
    announce(`Added title ${title}`);
    return undefined;
  };

  const remove = (index: number): void => {
    const removed = titles[index];
    onChange(titles.filter((_title, position) => position !== index));
    if (removed !== undefined) announce(`Removed title ${removed}`);
    focusLater(inputId);
  };

  return (
    <section className="jaa-fj-term" aria-labelledby={headingId}>
      <h4 id={headingId} className="jaa-fj-term__label">
        <Icon name="briefcase" size={16} />
        What job?
      </h4>
      <ChipList
        label="Job titles for this search"
        items={titles.map((title) => ({ key: title, text: title, name: title }))}
        emptyText="Add a job title so we know what to look for."
        disabled={disabled}
        onRemove={remove}
      />
      <form className="jaa-fj-inline-add" onSubmit={add} noValidate>
        <label htmlFor={inputId} className="jaa-visually-hidden">
          Add a job title
        </label>
        <input
          id={inputId}
          className="jaa-input"
          placeholder="Add a job title"
          value={draft}
          maxLength={MAX_TITLE_LENGTH}
          disabled={disabled}
          aria-invalid={error === undefined ? undefined : true}
          aria-describedby={error === undefined ? undefined : errorId}
          onChange={(event) => {
            setDraft(event.target.value);
            setError(undefined);
          }}
        />
        <Button type="submit" variant="soft" disabled={disabled}>
          Add
        </Button>
      </form>
      {error === undefined ? null : (
        <p className="jaa-field-error" id={errorId}>
          <span aria-hidden="true">! </span>
          {error}
        </p>
      )}
    </section>
  );
}

export interface LocationsEditorProps {
  locations: readonly TargetLocation[];
  onChange: (locations: TargetLocation[]) => void;
  disabled?: boolean;
}

export function LocationsEditor({ locations, onChange, disabled = false }: LocationsEditorProps): ReactNode {
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const countryId = useId();
  const headingId = useId();
  const baseId = useId();

  const code = country.trim().toUpperCase();
  const name = countryName(code);

  const add = (event: FormEvent): void => {
    event.preventDefault();
    if (code === '') return setError('Type a two-letter country code, for example AE or IN.');
    if (name === null) return setError('That is not a known two-letter country code.');
    const cityText = city.trim().replace(/\s+/g, ' ');
    const location: TargetLocation = { city: cityText === '' ? null : cityText, country: code };
    if (locations.some((existing) => sameLocation(existing, location))) {
      return setError('That place is already in the list.');
    }
    if (locations.length >= MAX_SEARCH_LOCATIONS) {
      return setError(`You can add up to ${MAX_SEARCH_LOCATIONS} places.`);
    }
    onChange([...locations, location]);
    setCity('');
    setCountry('');
    setError(undefined);
    announce(`Added place ${formatLocation(location)}`);
    return undefined;
  };

  const remove = (index: number): void => {
    const removed = locations[index];
    onChange(locations.filter((_location, position) => position !== index));
    if (removed !== undefined) announce(`Removed place ${formatLocation(removed)}`);
    // The country field when the form is open, else the first remaining chip, else the form's opener.
    focusLater(countryId, `${baseId}-summary`);
  };

  return (
    <section className="jaa-fj-term" aria-labelledby={headingId}>
      <h4 id={headingId} className="jaa-fj-term__label">
        <FjIcon name="pin" />
        Where?
      </h4>
      <ChipList
        label="Locations for this search"
        items={locations.map((location) => ({
          key: `${location.country}|${location.city ?? ''}`,
          text: shortLocation(location),
          name: shortLocation(location),
        }))}
        emptyText="Anywhere. Add a place to rank nearby jobs first."
        disabled={disabled}
        onRemove={remove}
      />
      <div className="jaa-fj-add-place" id={`${baseId}-summary`} tabIndex={-1}>
        <Disclosure summary="Add a place">
          <form className="jaa-fj-add" onSubmit={add} noValidate>
            <Field
              id={countryId}
              label="Country code"
              hint="Two letters, for example AE, IN or GB."
              value={country}
              onValueChange={(value) => {
                setCountry(value);
                setError(undefined);
              }}
              maxLength={2}
              autoComplete="off"
              disabled={disabled}
              {...(name === null ? {} : { suffix: name })}
              {...(error === undefined ? {} : { error })}
            />
            <Field
              label="City (optional)"
              hint="Leave empty for the whole country."
              value={city}
              onValueChange={setCity}
              maxLength={MAX_CITY_LENGTH}
              disabled={disabled}
            />
            <Button type="submit" variant="soft" size="sm" disabled={disabled}>
              Add place
            </Button>
          </form>
        </Disclosure>
      </div>
    </section>
  );
}
