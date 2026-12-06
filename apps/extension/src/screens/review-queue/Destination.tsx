// Where "Open application page" leads. The hostname is on screen before anything opens; the server
// decides the address (handoff route), the local guard checks that address again, and the tab opens
// only from the candidate's own click. Every name shown, compared or flagged here is read from the
// address that will really be opened, never from a separate field of the answer. An internationalised
// (punycode) host always needs a second, explicit click.
import { useState, type ReactNode } from 'react';
import type { ApplicationDetail, Handoff } from '@jaa/contracts';
import { Badge, Banner, Button, errorMessage } from '../../components';
import { assessExternalUrl, openExternal } from '../../lib/navigation';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { invalidateQueries } from '../../state/query';
import { ROUTE_LABEL } from './labels';

/** A destination that passed the local guard: the address to open and the site it belongs to. */
interface Target {
  url: string;
  hostname: string;
  idn: boolean;
}

type Step =
  | { step: 'idle' }
  | { step: 'confirm'; target: Target }
  | { step: 'opened'; hostname: string }
  /** `hostname` null: the address did not pass the guard, so there is no trustworthy name to show. */
  | { step: 'refused'; hostname: string | null; mismatch: string | null };

export function IdnFlag(): ReactNode {
  return <Badge tone="warning">Internationalised address: check it carefully</Badge>;
}

/** The host of an address that already passed the guard, without a port. */
function bareHost(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/**
 * Checks the server's handoff answer on this side: the address must pass the local guard, and the
 * site the server names must be the site of that address. The result carries only values derived
 * from the address itself.
 */
export function assessHandoff(
  handoff: Pick<Handoff, 'url' | 'hostname'>,
): { ok: true; target: Target } | { ok: false; hostname: string | null; mismatch: string | null } {
  const local = assessExternalUrl(handoff.url);
  if (!local.ok) return { ok: false, hostname: null, mismatch: null };
  if (bareHost(local.url) !== handoff.hostname.toLowerCase()) {
    return { ok: false, hostname: local.hostname, mismatch: handoff.hostname };
  }
  return { ok: true, target: { url: local.url, hostname: local.hostname, idn: local.idn } };
}

export interface DestinationProps {
  detail: ApplicationDetail;
  /** False with the reason when opening is not offered in this status. */
  blockedReason: string | null;
  online: boolean;
}

export function Destination({ detail, blockedReason, online }: DestinationProps): ReactNode {
  const job = useApiQuery('jobGet', { params: { jobId: detail.jobId } });
  const handoff = useApiMutation('applicationHandoff');
  const [state, setState] = useState<Step>({ step: 'idle' });

  const stored = job.data === undefined ? null : assessExternalUrl(job.data.applyUrl ?? job.data.originalUrl);
  const shown = stored !== null && stored.ok ? stored : null;

  const open = (target: Target): void => {
    const refused = (): void => setState({ step: 'refused', hostname: target.hostname, mismatch: null });
    openExternal(target.url).then((result) => {
      if (result.ok) {
        setState({ step: 'opened', hostname: result.hostname });
        announce(`Opened ${result.hostname} in a new tab`);
      } else {
        refused();
      }
    }, refused);
  };

  const start = (): void => {
    setState({ step: 'idle' });
    void handoff.run({ params: { applicationId: detail.id } }).then((result) => {
      if (!result.ok) return;
      invalidateQueries(queryKey('applicationEvents'));
      const checked = assessHandoff(result.data);
      if (!checked.ok) {
        setState({ step: 'refused', hostname: checked.hostname, mismatch: checked.mismatch });
        return;
      }
      const { target } = checked;
      // Open at once only when it is exactly the host already on screen and not a punycode name.
      if (shown !== null && shown.hostname === target.hostname && !target.idn && !shown.idn) open(target);
      else setState({ step: 'confirm', target });
    });
  };

  return (
    <div className="jaa-stack jaa-stack--tight">
      <p>
        <span className="jaa-muted">Destination: </span>
        {shown !== null ? (
          <strong className="jaa-rq-host">{shown.hostname}</strong>
        ) : job.isLoading ? (
          <span className="jaa-muted">checking the address…</span>
        ) : stored !== null ? (
          <span className="jaa-rq-reason">the stored address did not pass the safety check</span>
        ) : (
          <span className="jaa-muted">shown before anything opens</span>
        )}
      </p>
      {shown?.idn === true ? (
        <p className="jaa-row">
          <IdnFlag />
        </p>
      ) : null}
      <p className="jaa-muted">
        {ROUTE_LABEL[detail.job.route.type]}. You fill in and send the application yourself on that page.
      </p>

      {blockedReason !== null ? (
        <p className="jaa-hint">{blockedReason}</p>
      ) : (
        <div className="jaa-row">
          <Button variant="primary" busy={handoff.isPending} disabled={!online} onClick={start}>
            Open application page
          </Button>
        </div>
      )}

      {handoff.error === undefined ? null : (
        <Banner tone="danger" title="The application page was not opened">
          {errorMessage(handoff.error)}
        </Banner>
      )}
      {state.step === 'confirm' ? (
        <Banner
          tone="warning"
          title="Check the address before you continue"
          action={
            <div className="jaa-row">
              <Button variant="primary" size="sm" onClick={() => open(state.target)}>
                Open {state.target.hostname}
              </Button>
              <Button size="sm" onClick={() => setState({ step: 'idle' })}>
                Do not open
              </Button>
            </div>
          }
        >
          <p>
            This will open <strong className="jaa-rq-host">{state.target.hostname}</strong> in a new tab.
          </p>
          {state.target.idn ? (
            <>
              <p className="jaa-row">
                <IdnFlag />
              </p>
              <p>
                This address contains non-English characters, shown here in their technical form. Look-alike
                addresses are a known trick: continue only if you recognise it.
              </p>
            </>
          ) : null}
        </Banner>
      ) : null}
      {state.step === 'opened' ? (
        <Banner tone="info" title={`Opened ${state.hostname} in a new tab`}>
          When you have sent your application there, come back and mark it as submitted manually.
        </Banner>
      ) : null}
      {state.step === 'refused' ? (
        <Banner tone="danger" title="The page was not opened">
          {state.mismatch !== null ? (
            <>
              The service named <strong className="jaa-rq-host">{state.mismatch}</strong>, but the address it
              gave leads to <strong className="jaa-rq-host">{state.hostname}</strong>. The two must be the
              same site, so no tab was opened.
            </>
          ) : state.hostname !== null ? (
            <>
              The address ({state.hostname}) did not pass the safety check in this browser, so no tab was
              opened.
            </>
          ) : (
            <>The address did not pass the safety check in this browser, so no tab was opened.</>
          )}
        </Banner>
      ) : null}
    </div>
  );
}
