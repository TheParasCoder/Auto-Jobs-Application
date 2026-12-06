// The profile kit: approved profile data and reusable answers as copy-ready text, for filling in an
// employer's form by hand. Nothing here is sent anywhere; every value is copied only on a click.
import type { ReactNode } from 'react';
import type { ProfileKit as ProfileKitData } from '@jaa/contracts';
import { CopyButton, ErrorState, Skeleton } from '../../components';
import { useApiQuery } from '../../state/api';
import { DownloadCvButton } from './DownloadCvButton';

function KitRow({ label, value }: { label: string; value: string | null }): ReactNode {
  if (value === null || value.trim() === '') return null;
  return (
    <div className="jaa-rq-kit__row">
      <dt className="jaa-rq-kit__label">{label}</dt>
      <dd className="jaa-rq-kit__value">
        <span className="jaa-rq-pre">{value}</span>
        <CopyButton value={value} subject={label} />
      </dd>
    </div>
  );
}

const period = (start: string | null, end: string | null): string | null => {
  if (start === null && end === null) return null;
  return `${start ?? 'unknown'} to ${end === 'present' ? 'present' : (end ?? 'unknown')}`;
};

const joined = (parts: readonly (string | null)[], separator = ', '): string =>
  parts.filter((part): part is string => part !== null && part !== '').join(separator);

function KitContent({
  kit,
  cv,
  online,
}: {
  kit: ProfileKitData;
  cv: { resumeId: string; filename: string } | null;
  online: boolean;
}): ReactNode {
  const file = cv ?? kit.cv;
  return (
    <div className="jaa-stack">
      <dl className="jaa-rq-kit">
        <KitRow label="Full name" value={kit.contact.fullName} />
        <KitRow label="Email" value={kit.contact.email} />
        <KitRow label="Phone" value={kit.contact.phone} />
        <KitRow label="Location" value={kit.contact.location} />
        {kit.contact.links.map((link, index) => (
          <KitRow key={`${link.kind}-${index}`} label={`Link (${link.kind})`} value={link.url} />
        ))}
        <KitRow label="Headline" value={kit.headline} />
        <KitRow label="Summary" value={kit.summary} />
        <KitRow label="Skills" value={kit.skills.map((skill) => skill.label).join(', ') || null} />
        {kit.experience.map((role, index) => (
          <KitRow
            key={`role-${index}`}
            label={`Role ${index + 1}: ${role.title}`}
            value={joined(
              [
                joined([role.title, role.employer, role.location]),
                period(role.start, role.end),
                role.description,
              ],
              '\n',
            )}
          />
        ))}
        {kit.education.map((item, index) => (
          <KitRow
            key={`education-${index}`}
            label={`Education ${index + 1}`}
            value={joined(
              [joined([item.degree, item.field, item.institution]), period(item.start, item.end)],
              '\n',
            )}
          />
        ))}
        {kit.certifications.map((item, index) => (
          <KitRow
            key={`certification-${index}`}
            label={`Certification ${index + 1}`}
            value={joined([item.name, item.issuer, item.date])}
          />
        ))}
        <KitRow
          label="Languages"
          value={
            kit.languages
              .map((language) =>
                language.proficiency === null ? language.name : `${language.name} (${language.proficiency})`,
              )
              .join(', ') || null
          }
        />
        {kit.answers.map((answer) => (
          <KitRow key={answer.answerId} label={answer.label} value={answer.display} />
        ))}
      </dl>
      {file === null ? (
        <p className="jaa-hint">No CV is selected, so there is no file to download.</p>
      ) : (
        <div className="jaa-stack jaa-stack--tight">
          <p className="jaa-muted">CV file: {file.filename}</p>
          <div className="jaa-row">
            <DownloadCvButton resumeId={file.resumeId} filename={file.filename} disabled={!online} />
          </div>
        </div>
      )}
    </div>
  );
}

export interface ProfileKitProps {
  /** The CV selected for this application; the kit's own CV is used when there is none. */
  cv: { resumeId: string; filename: string } | null;
  online: boolean;
}

/** Rendered only while its section is open, so the kit is not loaded for every opened application. */
export function ProfileKit({ cv, online }: ProfileKitProps): ReactNode {
  const kit = useApiQuery('profileKit');
  if (kit.isLoading) return <Skeleton lines={4} label="Loading your profile kit" />;
  if (kit.data === undefined) {
    return (
      <ErrorState
        error={kit.error}
        title="Your profile kit could not be loaded"
        onRetry={kit.refetch}
        retryDisabled={!online}
      />
    );
  }
  return <KitContent kit={kit.data} cv={cv} online={online} />;
}
