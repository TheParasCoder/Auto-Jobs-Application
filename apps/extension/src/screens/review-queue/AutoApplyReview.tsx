// The Auto Apply consent screen. It shows exactly what the server's preview says a run would do
// (jobs, employers, rules, CV, answer policy, limits, expiry) and starts a run only after the
// candidate ticked the acknowledgement and pressed Start. Limits can be lowered, never raised.
// The acknowledgement covers what is on screen, so the preview is never taken from an earlier visit,
// and when a reload changes anything the form (selection, limits, tick) starts over.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AutoRun, AutoRunPreview, RankingSignal, RouteFilter } from '@jaa/contracts';
import {
  Banner,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  errorMessage,
  Field,
  Skeleton,
} from '../../components';
import { api, newIdempotencyKey } from '../../lib/api-client';
import { formatDateTime, formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { removeQueries, setQueryData, useQuery } from '../../state/query';
import { useShell } from '../../state/shell';
import { refreshApplicationViews } from './cache';
import { codeText, compensationText, jobPlace, ROUTE_LABEL } from './labels';

/** Prefix of the preview's cache keys. Every visit of the screen loads under its own key. */
export const PREVIEW_KEY = 'autoRunPreview:all';
let visits = 0;

const ROUTE_FILTER_TEXT: Readonly<Record<RouteFilter, string>> = {
  easy_onsite: 'Easy / on-site applications only',
  all: 'All application types',
};

const SIGNAL_LABEL: Readonly<Record<RankingSignal, string>> = {
  skills: 'Skills',
  title: 'Job title',
  location: 'Location',
  experience: 'Experience',
  compensation: 'Pay',
};
const SIGNALS = Object.keys(SIGNAL_LABEL) as RankingSignal[];

function Part({ title, children }: { title: string; children: ReactNode }): ReactNode {
  const id = useId();
  return (
    <section className="jaa-card jaa-stack jaa-stack--tight" aria-labelledby={id}>
      <h3 className="jaa-rq-section-title" id={id}>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** A whole number from 1 to `max`, or the reason it is not one. */
export function parseCap(
  text: string,
  max: number,
): { ok: true; value: number } | { ok: false; message: string } {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false, message: 'Enter a whole number.' };
  const value = Number(trimmed);
  if (value < 1) return { ok: false, message: 'Enter at least 1.' };
  if (value > max) {
    return {
      ok: false,
      message: `The highest allowed value is ${formatNumber(max)}. You can only lower it.`,
    };
  }
  return { ok: true, value };
}

interface Problems {
  perRun?: string | undefined;
  perDay?: string | undefined;
  ack?: string | undefined;
  jobs?: string | undefined;
}

function ReviewForm({
  preview,
  online,
  refreshing,
  stale,
  submissionsOff,
  onStarted,
  onCancel,
}: {
  preview: AutoRunPreview;
  online: boolean;
  /** A newer preview is being loaded: what is shown may be about to change. */
  refreshing: boolean;
  /** The latest reload failed: what is shown is not known to be current. */
  stale: boolean;
  submissionsOff: string | null;
  onStarted: (run: AutoRun) => void;
  onCancel: () => void;
}): ReactNode {
  const ackId = useId();
  const [excluded, setExcluded] = useState<readonly string[]>([]);
  const [perRun, setPerRun] = useState(String(preview.caps.perRun));
  const [perDay, setPerDay] = useState(String(preview.caps.perDay));
  const [acknowledged, setAcknowledged] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const start = useApiMutation('autoRunStart');
  // The same request keeps its Idempotency-Key (a retry is the same operation); a changed one gets a new key.
  const keyFor = useRef<{ body: string; key: string } | null>(null);

  const selected = preview.eligible.filter((item) => !excluded.includes(item.applicationId));
  const { cv } = preview;

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!online || start.isPending || refreshing || stale) return;
    const run = parseCap(perRun, preview.caps.perRun);
    const day = parseCap(perDay, preview.caps.perDay);
    const next: Problems = {};
    if (!run.ok) next.perRun = run.message;
    if (!day.ok) next.perDay = day.message;
    if (selected.length === 0) next.jobs = 'Choose at least one job.';
    if (!acknowledged)
      next.ack = 'Tick the box to confirm you have read this. A run never starts without it.';
    setProblems(next);
    if (!run.ok || !day.ok || selected.length === 0 || !acknowledged || cv === null) {
      if (!acknowledged && run.ok && day.ok && selected.length > 0) document.getElementById(ackId)?.focus();
      return;
    }
    const body = {
      applicationIds: selected.map((item) => item.applicationId),
      cvAssetId: cv.resumeId,
      perRunCap: run.value,
      perDayCap: day.value,
      expiresAt: preview.defaultExpiresAt,
      consent: { textVersion: preview.consent.textVersion, acknowledged: true as const },
    };
    const serialised = JSON.stringify(body);
    if (keyFor.current?.body !== serialised) keyFor.current = { body: serialised, key: newIdempotencyKey() };
    void start.run({ body, idempotencyKey: keyFor.current.key }).then((result) => {
      if (!result.ok) return;
      setQueryData(queryKey('autoRunCurrent', {}), { run: result.data });
      refreshApplicationViews();
      announce(`Auto Apply run started with ${result.data.items.length} applications.`);
      onStarted(result.data);
    });
  };

  const blocked =
    cv === null
      ? 'No CV is selected, so a run cannot start.'
      : stale
        ? 'These details could not be reloaded, so they may be out of date. Load them again before you start.'
        : submissionsOff;

  return (
    <form className="jaa-stack" noValidate onSubmit={submit}>
      <Part title={`Jobs in this run (${selected.length} of ${preview.eligible.length} selected)`}>
        {preview.eligible.length === 0 ? (
          <p className="jaa-rq-reason">No application is eligible for Auto Apply right now.</p>
        ) : (
          <ul className="jaa-rq-plain-list jaa-rq-plain-list--spaced">
            {preview.eligible.map((item) => (
              <li key={item.applicationId}>
                <Checkbox
                  label={`${item.job.title} at ${item.employer}`}
                  checked={!excluded.includes(item.applicationId)}
                  disabled={!online || start.isPending}
                  onCheckedChange={(checked) => {
                    setExcluded((current) =>
                      checked
                        ? current.filter((id) => id !== item.applicationId)
                        : [...current, item.applicationId],
                    );
                    setProblems((current) => ({ ...current, jobs: undefined }));
                  }}
                  hint={[
                    jobPlace(item.job),
                    ROUTE_LABEL[item.job.route.type],
                    compensationText(item.job.compensation),
                  ]
                    .filter((part) => part !== null)
                    .join(' · ')}
                />
              </li>
            ))}
          </ul>
        )}
        {problems.jobs === undefined ? null : (
          <p className="jaa-field-error" role="alert">
            <span aria-hidden="true">! </span>
            {problems.jobs}
          </p>
        )}
      </Part>

      {preview.notEligible.length === 0 ? null : (
        <Part title={`Not included (${preview.notEligible.length})`}>
          <ul className="jaa-rq-plain-list jaa-rq-plain-list--spaced">
            {preview.notEligible.map((item) => (
              <li key={item.applicationId}>
                <strong>{item.job.title}</strong> at {item.job.company}
                <ul className="jaa-rq-plain-list">
                  {item.blockers.length === 0 ? (
                    <li>The server did not give a reason.</li>
                  ) : (
                    item.blockers.map((blocker) => <li key={blocker}>{codeText(blocker)}</li>)
                  )}
                </ul>
              </li>
            ))}
          </ul>
        </Part>
      )}

      <Part title="Who receives your application">
        <dl className="jaa-rq-facts">
          <div>
            <dt>Application systems</dt>
            <dd>{preview.providers.length === 0 ? 'None' : preview.providers.join(', ')}</dd>
          </div>
          <div>
            <dt>Employers</dt>
            <dd>{preview.employers.length === 0 ? 'None' : preview.employers.join(', ')}</dd>
          </div>
        </dl>
      </Part>

      <Part title="Search and ranking rules used">
        <dl className="jaa-rq-facts">
          <div>
            <dt>Job titles</dt>
            <dd>{preview.rules.titles.length === 0 ? 'None set' : preview.rules.titles.join(', ')}</dd>
          </div>
          <div>
            <dt>Locations</dt>
            <dd>
              {preview.rules.locations.length === 0
                ? 'None set'
                : preview.rules.locations
                    .map((place) => (place.city === null ? place.country : `${place.city}, ${place.country}`))
                    .join('; ')}
            </dd>
          </div>
          <div>
            <dt>Application types</dt>
            <dd>{ROUTE_FILTER_TEXT[preview.rules.routeFilter]}</dd>
          </div>
          <div>
            <dt>Ranking weights (out of 100)</dt>
            <dd>
              {SIGNALS.map(
                (signal) => `${SIGNAL_LABEL[signal]} ${formatNumber(preview.rules.weights[signal])}`,
              ).join(' · ')}
            </dd>
          </div>
        </dl>
        <p className="jaa-hint">
          The ranking only orders jobs. Whether a job may be sent automatically is decided by the checks
          above, never by its score.
        </p>
      </Part>

      <Part title="CV that will be sent">
        {cv === null ? (
          <p className="jaa-rq-reason">No CV is selected. Select one under Review CV first.</p>
        ) : (
          <p>
            <strong>Version {cv.versionNo}</strong> · <span className="jaa-rq-break">{cv.filename}</span>
          </p>
        )}
      </Part>

      <Part title="How your answers are used">
        {preview.answerPolicy.length === 0 ? (
          <p className="jaa-hint">The server listed no answer rules.</p>
        ) : (
          <ul className="jaa-rq-plain-list">
            {preview.answerPolicy.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </Part>

      <Part title="Limits and expiry">
        <Field
          label="Most applications in this run"
          value={perRun}
          onValueChange={(value) => {
            setPerRun(value);
            setProblems((current) => ({ ...current, perRun: undefined }));
          }}
          inputMode="numeric"
          required
          disabled={!online || start.isPending}
          hint={`You can lower this. Highest allowed: ${formatNumber(preview.caps.perRun)}.`}
          suffix="applications"
          {...(problems.perRun === undefined ? {} : { error: problems.perRun })}
        />
        <Field
          label="Most applications per day"
          value={perDay}
          onValueChange={(value) => {
            setPerDay(value);
            setProblems((current) => ({ ...current, perDay: undefined }));
          }}
          inputMode="numeric"
          required
          disabled={!online || start.isPending}
          hint={`You can lower this. Highest allowed: ${formatNumber(preview.caps.perDay)}. Still available today: ${formatNumber(preview.caps.remainingToday)}.`}
          suffix="applications"
          {...(problems.perDay === undefined ? {} : { error: problems.perDay })}
        />
        <p>
          This permission ends on <strong>{formatDateTime(preview.defaultExpiresAt)}</strong>. Nothing is sent
          after that; a new run needs a new review.
        </p>
      </Part>

      <Part title="What Pause and Stop do">
        <ul className="jaa-rq-plain-list">
          <li>
            <strong>Pause</strong>: nothing new is sent until you press Resume. Waiting applications stay in
            the run.
          </li>
          <li>
            <strong>Stop</strong>: applications that were not sent yet go back to Ready and the run ends.
          </li>
          <li>
            An application that is already being sent cannot be recalled. It is left to finish and is shown as
            “Sending now” until the outcome is known.
          </li>
          <li>A run whose permission has expired cannot be resumed. You review and start a new one.</li>
        </ul>
      </Part>

      <Part title="Your permission">
        <p className="jaa-rq-pre">{preview.consent.text}</p>
        <p className="jaa-hint">Text version: {preview.consent.textVersion}</p>
        <Checkbox
          id={ackId}
          label="I have read this and I allow these applications to be sent for me within the limits above"
          checked={acknowledged}
          required
          disabled={!online || start.isPending}
          onCheckedChange={(checked) => {
            setAcknowledged(checked);
            setProblems((current) => ({ ...current, ack: undefined }));
          }}
        />
        {problems.ack === undefined ? null : (
          <p className="jaa-field-error" role="alert">
            <span aria-hidden="true">! </span>
            {problems.ack}
          </p>
        )}
      </Part>

      {blocked === null ? null : (
        <Banner tone="warning" title="A run cannot start now">
          {blocked}
        </Banner>
      )}
      {start.error === undefined ? null : (
        <Banner tone="danger" title="The run was not started">
          {errorMessage(start.error)}
        </Banner>
      )}
      {refreshing ? (
        <p className="jaa-hint" role="status">
          Checking that these details are still current…
        </p>
      ) : null}
      <div className="jaa-row">
        <Button
          type="submit"
          variant="primary"
          busy={start.isPending}
          disabled={!online || refreshing || blocked !== null || preview.eligible.length === 0}
        >
          Start Auto Apply
        </Button>
        <Button onClick={onCancel} disabled={start.isPending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export interface AutoApplyReviewProps {
  onStarted: (run: AutoRun) => void;
  onCancel: () => void;
  /** Shown when the candidate arrives here because an earlier run's consent expired. */
  afterExpiry?: boolean;
}

export function AutoApplyReview({
  onStarted,
  onCancel,
  afterExpiry = false,
}: AutoApplyReviewProps): ReactNode {
  const { online, me } = useShell();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);
  // One cache entry per visit, forgotten when the visit ends: a preview that was loaded earlier (other
  // jobs, another CV, an expiry that has passed) must never be what the candidate reads and ticks.
  const [previewKey] = useState(() => `${PREVIEW_KEY}:${(visits += 1)}`);
  useEffect(() => () => removeQueries(previewKey), [previewKey]);
  const preview = useQuery<AutoRunPreview>(previewKey, (signal) =>
    api.call('autoRunPreview', { body: {}, signal }),
  );
  // Any difference in what a reload brings counts as a change of what the permission would cover.
  const content = preview.data === undefined ? null : JSON.stringify(preview.data);
  const [seen, setSeen] = useState<{ content: string | null; changes: number }>({
    content: null,
    changes: 0,
  });
  if (content !== null && content !== seen.content) {
    setSeen({ content, changes: seen.content === null ? 0 : seen.changes + 1 });
  }
  const stale = preview.data !== undefined && preview.error !== undefined;
  const policy = useApiQuery('policyGet');

  const submissionsOff =
    policy.data?.killSwitch.global === true
      ? 'Automatic sending is switched off by the service operator. You can still apply by hand.'
      : policy.data?.submissionsEnabled === false || !me.features.submissionsEnabled
        ? 'Automatic sending is not enabled on this service. You can still apply by hand.'
        : null;

  return (
    <div className="jaa-stack jaa-rq-screen">
      <div className="jaa-row">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          <span aria-hidden="true">← </span>Back to the queue
        </Button>
      </div>
      <h2 className="jaa-rq-title" tabIndex={-1} ref={headingRef}>
        Review before Auto Apply starts
      </h2>
      {afterExpiry ? (
        <Banner tone="warning" title="Your earlier permission expired">
          An expired run cannot be resumed. Review the details again to start a new run.
        </Banner>
      ) : null}
      <p className="jaa-muted">
        Nothing is sent until you press Start at the end of this page. Read what would be sent, to whom, and
        within which limits.
      </p>
      {preview.data !== undefined ? (
        preview.data.eligible.length === 0 && preview.data.notEligible.length === 0 ? (
          <EmptyState
            title="Nothing to send"
            description="No application is ready. Prepare applications in the queue first."
            action={<Button onClick={onCancel}>Back to the queue</Button>}
          />
        ) : (
          <>
            {seen.changes === 0 ? null : (
              <Banner tone="warning" title="The details changed while this page was open">
                What a run would do is not what was shown before. Your choices and your tick were cleared:
                read the details again.
              </Banner>
            )}
            {stale ? (
              <Banner
                tone="warning"
                title="These details may be out of date"
                action={
                  <Button size="sm" onClick={preview.refetch} disabled={!online || preview.isFetching}>
                    Load again
                  </Button>
                }
              >
                The latest reload did not work: {errorMessage(preview.error)} A run cannot be started from
                details that are not known to be current.
              </Banner>
            ) : null}
            {/* A new key is a new form: the selection, the limits and the tick never outlive a change. */}
            <ReviewForm
              key={seen.changes}
              preview={preview.data}
              online={online}
              refreshing={preview.isFetching}
              stale={stale}
              submissionsOff={submissionsOff}
              onStarted={onStarted}
              onCancel={onCancel}
            />
          </>
        )
      ) : preview.isLoading ? (
        <Skeleton lines={8} label="Loading what a run would do" />
      ) : (
        <ErrorState
          error={preview.error}
          title="The run preview could not be loaded"
          onRetry={preview.refetch}
          retryDisabled={!online}
        />
      )}
    </div>
  );
}
