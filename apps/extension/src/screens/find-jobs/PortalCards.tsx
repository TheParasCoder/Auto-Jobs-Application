import { useId, useState, type ReactNode } from 'react';
import type { Portal } from '@jaa/contracts';
import { Button } from '../../components';
import { assessExternalUrl, openExternal } from '../../lib/navigation';

interface OpenButtonProps {
  url: string;
  label: string;
  portalName: string;
  variant?: 'primary' | 'secondary';
}

/** Opens a portal link in a new tab, only from this click and only after the address passed the guard. */
function OpenButton({ url, label, portalName, variant = 'secondary' }: OpenButtonProps): ReactNode {
  const [failed, setFailed] = useState(false);
  const hintId = useId();
  const assessment = assessExternalUrl(url);
  const usable = assessment.ok && !failed;

  const open = (): void => {
    openExternal(url).then(
      (result) => setFailed(!result.ok),
      () => setFailed(true),
    );
  };

  return (
    <div className="jaa-stack jaa-stack--tight">
      <div>
        <Button
          variant={variant}
          size="sm"
          disabled={!assessment.ok}
          aria-describedby={hintId}
          onClick={open}
        >
          {label}
          <span className="jaa-visually-hidden">: {portalName}</span>
        </Button>
      </div>
      <p className={usable ? 'jaa-hint' : 'jaa-field-error'} id={hintId} role={failed ? 'alert' : undefined}>
        {assessment.ok
          ? failed
            ? 'The tab could not be opened. Please try again.'
            : `Opens ${assessment.hostname} in a new tab.`
          : 'This link is not available: the address did not pass the safety check.'}
      </p>
    </div>
  );
}

export interface PortalCardsProps {
  portals: readonly Portal[];
  /** Opens the manual import form for a job found on this portal. */
  onAddJob: (portal: Portal) => void;
  /** false while offline: adding a job writes to the server. */
  canAdd: boolean;
}

export function PortalCards({ portals, onAddJob, canAdd }: PortalCardsProps): ReactNode {
  const baseId = useId();
  return (
    <ul className="jaa-fj-cards" aria-label="Job portals">
      {portals.map((portal) => {
        const headingId = `${baseId}-${portal.id}`;
        return (
          <li key={portal.id} className="jaa-card">
            <article className="jaa-stack jaa-stack--tight" aria-labelledby={headingId}>
              <h4 id={headingId}>{portal.name}</h4>
              <p className="jaa-hint">{portal.policyNote}</p>
              {portal.instructions.length === 0 ? null : (
                <ol className="jaa-fj-list" aria-label={`How to use ${portal.name}`}>
                  {portal.instructions.map((step, index) => (
                    <li key={`${index}-${step}`}>{step}</li>
                  ))}
                </ol>
              )}
              <OpenButton
                url={portal.homeUrl}
                label="Open portal"
                portalName={portal.name}
                variant="primary"
              />
              {portal.searchUrl === null ? null : (
                <OpenButton
                  url={portal.searchUrl}
                  label="Open a search for your title"
                  portalName={portal.name}
                />
              )}
              <div>
                <Button size="sm" disabled={!canAdd} onClick={() => onAddJob(portal)}>
                  Add a job from this portal
                  <span className="jaa-visually-hidden">: {portal.name}</span>
                </Button>
              </div>
            </article>
          </li>
        );
      })}
    </ul>
  );
}
