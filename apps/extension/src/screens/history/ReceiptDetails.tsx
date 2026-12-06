// What the employer's system returned when it accepted an application. Ids, times and hashes only:
// a receipt never holds answer values or CV content.
import type { ReactNode } from 'react';
import { ErrorState, Skeleton } from '../../components';
import { formatDateTime, formatNumber } from '../../lib/format';
import { useApiQuery } from '../../state/api';

export function ReceiptDetails({
  applicationId,
  online,
}: {
  applicationId: string;
  online: boolean;
}): ReactNode {
  const receipt = useApiQuery('applicationReceipt', { params: { applicationId } });
  // Display names of application systems come from the server; there is no client-side name list.
  const policy = useApiQuery('policyGet', undefined, { staleMs: 60_000 });

  const data = receipt.data;
  if (data === undefined) {
    return receipt.isLoading ? (
      <Skeleton lines={3} label="Loading the receipt" />
    ) : (
      <ErrorState
        error={receipt.error}
        title="The receipt could not be loaded"
        onRetry={receipt.refetch}
        retryDisabled={!online}
      />
    );
  }
  const system =
    policy.data?.providers.find((provider) => provider.id === data.provider)?.displayName ?? null;
  return (
    <dl className="jaa-rq-facts" aria-label="Receipt details">
      <div>
        <dt>Receipt number</dt>
        <dd>{data.providerReceiptId}</dd>
      </div>
      <div>
        <dt>Accepted by the employer’s system</dt>
        <dd>
          <time dateTime={data.acceptedAt}>{formatDateTime(data.acceptedAt)}</time>
        </dd>
      </div>
      {system === null ? null : (
        <div>
          <dt>Application system</dt>
          <dd>{system}</dd>
        </div>
      )}
      <div>
        <dt>Employer account</dt>
        <dd>{data.tenant}</dd>
      </div>
      <div>
        <dt>How it was confirmed</dt>
        <dd>
          {data.reconciled
            ? 'Found by a later check with the employer’s system, after an unclear first answer.'
            : 'Confirmed directly when it was sent.'}
        </dd>
      </div>
      <div>
        <dt>Fields answered</dt>
        <dd>{formatNumber(data.summary.questionIds.length)}</dd>
      </div>
      {data.summary.cvSha256 === null ? null : (
        <div>
          <dt>CV file fingerprint</dt>
          <dd className="jaa-rq-host">{data.summary.cvSha256.slice(0, 16)}…</dd>
        </div>
      )}
    </dl>
  );
}
