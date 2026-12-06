// "Add a job you found": the candidate copies what they see on a job site. The link is stored and
// checked by the server; nothing is ever fetched from it.
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { JobDetail, Portal, RouteBody } from '@jaa/contracts';
import { Banner, Button, Dialog, errorMessage, Field, Select } from '../../components';
import { api, isApiError, newIdempotencyKey } from '../../lib/api-client';
import { useShell } from '../../state/shell';
import {
  MAX_COMPANY_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_LOCATION_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_URL_LENGTH,
} from './labels';

type FieldName = 'url' | 'title' | 'company' | 'locationText' | 'descriptionText' | 'routeLabel';
type FieldErrors = Partial<Record<FieldName, string>>;
type ImportBody = RouteBody<'jobImportManual'>;

const FIELD_NAMES: readonly FieldName[] = [
  'url',
  'title',
  'company',
  'locationText',
  'descriptionText',
  'routeLabel',
];

const ROUTE_OPTIONS = [
  { value: 'unsure', label: 'Not sure' },
  { value: 'native', label: 'Easy apply (I apply on that site)' },
  { value: 'external', label: 'Company site (it sends me to another site)' },
] as const;
type RouteChoice = (typeof ROUTE_OPTIONS)[number]['value'];

const isRouteChoice = (value: string): value is RouteChoice =>
  ROUTE_OPTIONS.some((option) => option.value === value);

/** Turns a server error into per-field messages plus, when it fits no field, one general message. */
export function importErrors(error: unknown): { fields: FieldErrors; general: string | null } {
  if (isApiError(error, 'url_rejected')) {
    const reason = error.details?.['reason'];
    const suffix = typeof reason === 'string' && !error.message.includes(reason) ? ` (${reason})` : '';
    return { fields: { url: `${error.message}${suffix}` }, general: null };
  }
  if (isApiError(error, 'validation_failed')) {
    const issues = error.details?.['issues'];
    const fields: FieldErrors = {};
    if (Array.isArray(issues)) {
      for (const issue of issues as unknown[]) {
        if (typeof issue !== 'object' || issue === null) continue;
        const { path, message } = issue as { path?: unknown; message?: unknown };
        if (typeof path !== 'string' || typeof message !== 'string') continue;
        const name = FIELD_NAMES.find((field) => path === field || path.endsWith(`.${field}`));
        if (name !== undefined) fields[name] ??= message;
      }
    }
    return { fields, general: Object.keys(fields).length === 0 ? error.message : null };
  }
  return { fields: {}, general: errorMessage(error) };
}

export interface ManualImportDialogProps {
  open: boolean;
  /** The job sites the candidate can choose from; the first one is chosen at the start. */
  portals: readonly Portal[];
  onClose: () => void;
  onImported: (job: JobDetail) => void;
}

interface FormProps {
  portals: readonly Portal[];
  formId: string;
  onImported: (job: JobDetail) => void;
  onPending: (pending: boolean) => void;
}

function ImportForm({ portals, formId, onImported, onPending }: FormProps): ReactNode {
  const { online } = useShell();
  const [portalId, setPortalId] = useState<string>(portals[0]?.id ?? '');
  const portal = portals.find((entry) => entry.id === portalId) ?? portals[0];
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [company, setCompany] = useState('');
  const [locationText, setLocationText] = useState('');
  const [descriptionText, setDescriptionText] = useState('');
  const [route, setRoute] = useState<RouteChoice>('unsure');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [general, setGeneral] = useState<string | null>(null);
  const baseId = useId();
  // The same form content sent twice is one operation for the server; edited content is a new one.
  const sent = useRef<{ content: string; key: string } | null>(null);

  const fieldId = (name: FieldName): string => `${baseId}-${name}`;
  const clear = (name: FieldName): void => {
    if (errors[name] !== undefined) setErrors({ ...errors, [name]: undefined });
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found: FieldErrors = {};
    if (url.trim() === '') found.url = 'Paste the link of the job page.';
    if (title.trim() === '') found.title = 'Type the job title.';
    if (company.trim() === '') found.company = 'Type the company name.';
    setErrors(found);
    setGeneral(null);
    const firstInvalid = FIELD_NAMES.find((name) => found[name] !== undefined);
    if (firstInvalid !== undefined || portal === undefined) {
      if (firstInvalid !== undefined) document.getElementById(fieldId(firstInvalid))?.focus();
      return;
    }

    const body: ImportBody = {
      url: url.trim(),
      title: title.trim(),
      company: company.trim(),
      portal: portal.id,
      ...(locationText.trim() === '' ? {} : { locationText: locationText.trim() }),
      ...(descriptionText.trim() === '' ? {} : { descriptionText: descriptionText.trim() }),
      ...(route === 'unsure' ? {} : { routeLabel: route }),
    };
    const content = JSON.stringify(body);
    if (sent.current?.content !== content) sent.current = { content, key: newIdempotencyKey() };

    onPending(true);
    api.call('jobImportManual', { body, idempotencyKey: sent.current.key }).then(
      (job) => {
        onPending(false);
        onImported(job);
      },
      (error: unknown) => {
        onPending(false);
        const mapped = importErrors(error);
        setErrors(mapped.fields);
        setGeneral(mapped.general);
        const first = FIELD_NAMES.find((name) => mapped.fields[name] !== undefined);
        if (first !== undefined) document.getElementById(fieldId(first))?.focus();
      },
    );
  };

  const errorOf = (name: FieldName): { error: string } | Record<never, never> => {
    const message = errors[name];
    return message === undefined ? {} : { error: message };
  };

  return (
    <form id={formId} className="jaa-stack jaa-fj-import" onSubmit={submit} noValidate>
      {online ? null : (
        <Banner tone="warning" title="You are offline">
          You can add the job when you are back online.
        </Banner>
      )}
      {general === null ? null : (
        <Banner tone="danger" title="The job was not added">
          {general}
        </Banner>
      )}
      <Select
        label="Where did you find it?"
        value={portal?.id ?? ''}
        onValueChange={setPortalId}
        options={portals.map((entry) => ({ value: entry.id, label: entry.name }))}
      />
      <Field
        id={fieldId('url')}
        label="Link to the job"
        type="url"
        required
        hint="Copy it from the address bar of the job page. We never visit it."
        value={url}
        onValueChange={(value) => {
          setUrl(value);
          clear('url');
        }}
        maxLength={MAX_URL_LENGTH}
        autoComplete="off"
        {...errorOf('url')}
      />
      <Field
        id={fieldId('title')}
        label="Job title"
        required
        value={title}
        onValueChange={(value) => {
          setTitle(value);
          clear('title');
        }}
        maxLength={MAX_TITLE_LENGTH}
        {...errorOf('title')}
      />
      <Field
        id={fieldId('company')}
        label="Company"
        required
        value={company}
        onValueChange={(value) => {
          setCompany(value);
          clear('company');
        }}
        maxLength={MAX_COMPANY_LENGTH}
        {...errorOf('company')}
      />
      <Field
        id={fieldId('locationText')}
        label="Location"
        hint="For example “Dubai, UAE” or “Remote”."
        value={locationText}
        onValueChange={(value) => {
          setLocationText(value);
          clear('locationText');
        }}
        maxLength={MAX_LOCATION_LENGTH}
        {...errorOf('locationText')}
      />
      <Field
        id={fieldId('descriptionText')}
        label="Description"
        hint="Paste the job text. It helps us match it to you."
        multiline
        rows={5}
        value={descriptionText}
        onValueChange={(value) => {
          setDescriptionText(value);
          clear('descriptionText');
        }}
        maxLength={MAX_DESCRIPTION_LENGTH}
        {...errorOf('descriptionText')}
      />
      <Select
        id={fieldId('routeLabel')}
        label="How do you apply?"
        hint="Only used by the Easy apply filter. We never send anything because of it."
        value={route}
        onValueChange={(value) => {
          if (isRouteChoice(value)) setRoute(value);
          clear('routeLabel');
        }}
        options={ROUTE_OPTIONS}
        {...errorOf('routeLabel')}
      />
    </form>
  );
}

export function ManualImportDialog({
  open,
  portals,
  onClose,
  onImported,
}: ManualImportDialogProps): ReactNode {
  const { online } = useShell();
  const formId = useId();
  const [pending, setPending] = useState(false);
  if (!open || portals.length === 0) return null;
  return (
    <Dialog
      open
      title="Add a job you found"
      description="We keep it in your list, marked “Added by you”."
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={formId} variant="primary" busy={pending} disabled={!online}>
            Add job
          </Button>
        </>
      }
    >
      <ImportForm portals={portals} formId={formId} onImported={onImported} onPending={setPending} />
    </Dialog>
  );
}
