// The editable titles and locations of one search. Each list is a small custom control: a list of
// removable entries plus an add form. Keyboard: Enter in a text field adds the entry, every entry has
// its own Remove button, and focus goes back to the text field after a change so it is never lost.
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { TargetLocation } from '@jaa/contracts';
import { Button, Field } from '../../components';
import { announce } from '../../state/announce';
import {
  countryName,
  formatLocation,
  MAX_CITY_LENGTH,
  MAX_SEARCH_LOCATIONS,
  MAX_SEARCH_TITLES,
  MAX_TITLE_LENGTH,
  sameLocation,
} from './labels';

function focusLater(id: string): void {
  // After the render that removes the clicked button.
  setTimeout(() => document.getElementById(id)?.focus(), 0);
}

interface ChipListProps {
  label: string;
  items: readonly { key: string; text: string }[];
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
            aria-label={`Remove ${item.text}`}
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
  /** Where the current list comes from, e.g. "From your preferences". */
  origin: string;
  disabled?: boolean;
}

export function TitlesEditor({ titles, onChange, origin, disabled = false }: TitlesEditorProps): ReactNode {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const inputId = useId();
  const headingId = useId();

  const add = (event: FormEvent): void => {
    event.preventDefault();
    const title = draft.trim().replace(/\s+/g, ' ');
    if (title === '') return setError('Type a job title first.');
    if (title.length > MAX_TITLE_LENGTH) return setError(`Use at most ${MAX_TITLE_LENGTH} characters.`);
    if (titles.some((existing) => existing.toLowerCase() === title.toLowerCase())) {
      return setError('That title is already in the list.');
    }
    if (titles.length >= MAX_SEARCH_TITLES)
      return setError(`A search takes at most ${MAX_SEARCH_TITLES} titles.`);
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
    <section className="jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
      <h4 id={headingId}>Job titles</h4>
      <p className="jaa-hint">{origin}</p>
      <ChipList
        label="Job titles for this search"
        items={titles.map((title) => ({ key: title, text: title }))}
        emptyText="No titles yet. Add at least one so the search knows what to look for."
        disabled={disabled}
        onRemove={remove}
      />
      <form className="jaa-fj-add" onSubmit={add} noValidate>
        <Field
          id={inputId}
          label="Add a job title"
          value={draft}
          onValueChange={(value) => {
            setDraft(value);
            setError(undefined);
          }}
          maxLength={MAX_TITLE_LENGTH}
          disabled={disabled}
          {...(error === undefined ? {} : { error })}
        />
        <Button type="submit" size="sm" disabled={disabled}>
          Add title
        </Button>
      </form>
    </section>
  );
}

export interface LocationsEditorProps {
  locations: readonly TargetLocation[];
  onChange: (locations: TargetLocation[]) => void;
  origin: string;
  disabled?: boolean;
}

export function LocationsEditor({
  locations,
  onChange,
  origin,
  disabled = false,
}: LocationsEditorProps): ReactNode {
  const [city, setCity] = useState('');
  const [country, setCountry] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const countryId = useId();
  const headingId = useId();

  const code = country.trim().toUpperCase();
  const name = countryName(code);

  const add = (event: FormEvent): void => {
    event.preventDefault();
    if (code === '') return setError('Type a two-letter country code, for example AE or IN.');
    if (name === null) return setError('That is not a known two-letter country code.');
    const cityText = city.trim().replace(/\s+/g, ' ');
    const location: TargetLocation = { city: cityText === '' ? null : cityText, country: code };
    if (locations.some((existing) => sameLocation(existing, location))) {
      return setError('That location is already in the list.');
    }
    if (locations.length >= MAX_SEARCH_LOCATIONS) {
      return setError(`A search takes at most ${MAX_SEARCH_LOCATIONS} locations.`);
    }
    onChange([...locations, location]);
    setCity('');
    setCountry('');
    setError(undefined);
    announce(`Added location ${formatLocation(location)}`);
    return undefined;
  };

  const remove = (index: number): void => {
    const removed = locations[index];
    onChange(locations.filter((_location, position) => position !== index));
    if (removed !== undefined) announce(`Removed location ${formatLocation(removed)}`);
    focusLater(countryId);
  };

  return (
    <section className="jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
      <h4 id={headingId}>Locations</h4>
      <p className="jaa-hint">{origin}</p>
      <ChipList
        label="Locations for this search"
        items={locations.map((location) => ({
          key: `${location.country}|${location.city ?? ''}`,
          text: formatLocation(location),
        }))}
        emptyText="No locations yet. Without one, location is not used to rank jobs."
        disabled={disabled}
        onRemove={remove}
      />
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
          hint="Leave empty for anywhere in the country."
          value={city}
          onValueChange={setCity}
          maxLength={MAX_CITY_LENGTH}
          disabled={disabled}
        />
        <Button type="submit" size="sm" disabled={disabled}>
          Add location
        </Button>
      </form>
    </section>
  );
}
