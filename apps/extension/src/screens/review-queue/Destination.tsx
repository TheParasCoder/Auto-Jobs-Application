// Where "Open application page" leads. The hostname is on screen before anything opens; the server
// decides the address (handoff route), the local guard checks it again, and the tab opens only from
// the candidate's own click. An internationalised (punycode) host always needs a second, explicit click.
import { useState, type ReactNode } from 'react';
import type { ApplicationDetail, Handoff } from '@jaa/contracts';
import { Badge, Banner, Button, errorMessage } from '../../components';
import { assessExternalUrl, openExternal } from '../../lib/navigation';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { invalidateQueries } from '../../state/query';
import { ROUTE_LABEL } from './labels';

type Step =
  | { step: 'idle' }
  | { step: 'confirm'; target: Handoff }
  | { step: 'opened'; hostname: string }
  | { step: 'refused'; hostname: string };

export function IdnFlag(): ReactNode {
  return <Badge tone="warning">Internationalised address: check it carefully</Badge>;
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

  const open = (target: Handoff): void => {
    openExternal(target.url).then(
      (result) => {
        if (result.ok) {
          setState({ step: 'opened', hostname: target.hostname });
          announce(`Opened ${target.hostname} in a new tab`);
        } else {
          setState({ step: 'refused', hostname: target.hostname });
        }
      },
      () => setState({ step: 'refused', hostname: target.hostname }),
    );
  };

  const start = (): void => {
    setState({ step: 'idle' });
    void handoff.run({ params: { applicationId: detail.id } }).then((result) => {
      if (!result.ok) return;
      invalidateQueries(queryKey('applicationEvents'));
      const target = result.data;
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
          The address ({state.hostname}) did not pass the safety check in this browser, so no tab was opened.
        </Banner>
      ) : null}
    </div>
  );
}
