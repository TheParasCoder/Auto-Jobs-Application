// The four big job sites (LinkedIn, Indeed, Naukri, Naukrigulf). They are only opened in a new tab:
// nothing is read or sent there. A job found there can be added here by hand.
import { useId, useState, type ReactNode } from 'react';
import type { Portal } from '@jaa/contracts';
import { Button, Disclosure, Icon } from '../../components';
import { assessExternalUrl, openExternal } from '../../lib/navigation';

const PILL_TONES = ['sky', 'violet', 'teal', 'amber'] as const;

/** One coloured pill. Opens the site only from this click, and only after the address passed the guard. */
function SitePill({ portal, tone }: { portal: Portal; tone: (typeof PILL_TONES)[number] }): ReactNode {
  const [failed, setFailed] = useState(false);
  const hintId = useId();
  const url = portal.searchUrl ?? portal.homeUrl;
  const assessment = assessExternalUrl(url);

  const open = (): void => {
    openExternal(url).then(
      (result) => setFailed(!result.ok),
      () => setFailed(true),
    );
  };

  return (
    <li className="jaa-fj-site-item">
      <button
        type="button"
        className={`jaa-fj-site jaa-fj-site--${tone}`}
        disabled={!assessment.ok}
        aria-describedby={hintId}
        title={assessment.ok ? `Opens ${assessment.hostname}` : undefined}
        onClick={open}
      >
        {/* The section title already says "Search on job sites": the pill shows the name only. */}
        <span className="jaa-visually-hidden">Search on</span>{' '}
        <span className="jaa-fj-site__name">{portal.name}</span>
        <Icon name="external" size={14} />
      </button>
      {assessment.ok && !failed ? (
        <span className="jaa-visually-hidden" id={hintId}>
          Opens {assessment.hostname} in a new tab.
        </span>
      ) : (
        <p className="jaa-field-error" id={hintId} role={failed ? 'alert' : undefined}>
          {assessment.ok
            ? `${portal.name} could not be opened. Please try again.`
            : `${portal.name} is not available: the link did not pass the safety check.`}
        </p>
      )}
    </li>
  );
}

export interface JobSitesProps {
  portals: readonly Portal[];
  /** Opens the form to add a job found on one of these sites. */
  onAddJob: () => void;
  /** false while offline: adding a job writes to the server. */
  canAdd: boolean;
}

export function JobSites({ portals, onAddJob, canAdd }: JobSitesProps): ReactNode {
  return (
    <div className="jaa-stack jaa-stack--tight">
      <ul className="jaa-fj-sites" aria-label="Job portals">
        {portals.map((portal, index) => (
          <SitePill key={portal.id} portal={portal} tone={PILL_TONES[index % PILL_TONES.length] ?? 'sky'} />
        ))}
      </ul>
      <p className="jaa-fj-sites__note">
        <span aria-hidden="true">👉 </span>We open the site - you apply there.
      </p>
      <div>
        <Button size="sm" variant="ghost" icon="upload" disabled={!canAdd} onClick={onAddJob}>
          Add a job you found there
        </Button>
      </div>
      <Disclosure summary="How to use these sites">
        {portals.map((portal) => (
          <section key={portal.id} className="jaa-stack jaa-stack--tight" aria-label={portal.name}>
            <h5 className="jaa-fj-subheading">{portal.name}</h5>
            <p className="jaa-hint">{portal.policyNote}</p>
            {portal.instructions.length === 0 ? null : (
              <ol className="jaa-fj-list" aria-label={`How to use ${portal.name}`}>
                {portal.instructions.map((step, index) => (
                  <li key={`${index}-${step}`}>{step}</li>
                ))}
              </ol>
            )}
          </section>
        ))}
      </Disclosure>
    </div>
  );
}
