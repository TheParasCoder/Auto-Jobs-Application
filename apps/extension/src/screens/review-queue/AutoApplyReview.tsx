// The Auto Apply consent screen. It shows exactly what the server's preview says a run would do
// (jobs, employers, rules, CV, answer policy, limits, expiry) and starts a run only after the
// candidate ticked the acknowledgement and pressed Start. Limits can be lowered, never raised.
// With `purpose="switch"` the same screen gives the standing permission behind the Auto apply
// switch (no job list: the switch covers the jobs prepared while it is on).
// The acknowledgement covers what is on screen, so the preview is never taken from an earlier visit,
// and when a reload changes anything the form (selection, limits, tick) starts over.
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AutoApplyState, AutoRun, AutoRunPreview, RankingSignal, RouteFilter } from '@jaa/contracts';
import {
  Banner,
  BigButton,
  Button,
  Card,
  Checkbox,
  Disclosure as MoreOptions,
  EmptyState,
  ErrorState,
  errorMessage,
  Field,
  Icon,
  Skeleton,
} from '../../components';
import { api, newIdempotencyKey } from '../../lib/api-client';
import { formatDateTime, formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { invalidateQueries, removeQueries, setQueryData, useQuery } from '../../state/query';
import { useShell } from '../../state/shell';
import { refreshApplicationViews } from './cache';
import { codeText, compensationText, jobPlace } from './labels';

/** Prefix of the preview's cache keys. Every visit of the screen loads under its own key. */
export const PREVIEW_KEY = 'autoRunPreview:all';
let visits = 0;

const ROUTE_FILTER_TEXT: Readonly<Record<RouteFilter, string>> = {
  easy_onsite: 'Quick apply jobs only',
  all: 'All jobs',
};

/** Said instead of an error when nothing can be sent automatically. */
export const NOT_AVAILABLE_TEXT =
  'Automatic sending is only for employers that allow it. Use Apply to all ready instead.';
export const KILL_SWITCH_TEXT = 'Automatic sending is switched off for now. Use Apply to all ready instead.';
/** The switch can be turned on where nothing is sent: jobs are then prepared and wait for the candidate. */
export const SWITCH_NOT_SENDING_TEXT =
  'Sending is not available here yet. Jobs get ready and wait for you to press Submit.';

export type ReviewPurpose = 'run' | 'switch';

const SIGNAL_LABEL: Readonly<Record<RankingSignal, string>> = {
  skills: 'Skills',
  title: 'Job title',
  location: 'Location',
  experience: 'Experience',
  compensation: 'Pay',
};
const SIGNALS = Object.keys(SIGNAL_LABEL) as RankingSignal[];

function Part({
  title,
  children,
  plain = false,
}: {
  title: string;
  children: ReactNode;
  /** Inside "More options": no card of its own. */
  plain?: boolean;
}): ReactNode {
  const id = useId();
  return (
    <section
      className={plain ? 'jaa-stack jaa-stack--tight' : 'jaa-card jaa-stack jaa-stack--tight'}
      aria-labelledby={id}
    >
      <h3 className={plain ? 'jaa-rq-sub' : 'jaa-rq-section-title'} id={id}>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** The friendly "not for these jobs" card. Never an error: applying yourself always works. */
export function NotAvailableCard({
  text = NOT_AVAILABLE_TEXT,
  action,
}: {
  text?: string;
  action?: ReactNode;
}): ReactNode {
  return (
    <Card tone="info" icon="info" title="Not available for these jobs" level={3} footer={action}>
      <p>{text}</p>
      <p>You always check the answers before anything is sent.</p>
    </Card>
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
  purpose,
  preview,
  online,
  refreshing,
  stale,
  submissionsOff,
  onStarted,
  onSwitched,
  onCancel,
}: {
  purpose: ReviewPurpose;
  preview: AutoRunPreview;
  online: boolean;
  /** A newer preview is being loaded: what is shown may be about to change. */
  refreshing: boolean;
  /** The latest reload failed: what is shown is not known to be current. */
  stale: boolean;
  submissionsOff: string | null;
  onStarted?: ((run: AutoRun) => void) | undefined;
  onSwitched?: ((state: AutoApplyState) => void) | undefined;
  onCancel: () => void;
}): ReactNode {
  const ackId = useId();
  const forSwitch = purpose === 'switch';
  const [excluded, setExcluded] = useState<readonly string[]>([]);
  const [perRun, setPerRun] = useState(String(preview.caps.perRun));
  const [perDay, setPerDay] = useState(String(preview.caps.perDay));
  const [acknowledged, setAcknowledged] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const start = useApiMutation('autoRunStart');
  const turnOn = useApiMutation('autoApplySwitch');
  const saving = start.isPending || turnOn.isPending;
  const saveError = forSwitch ? turnOn.error : start.error;
  // The same request keeps its Idempotency-Key (a retry is the same operation); a changed one gets a new key.
  const keyFor = useRef<{ body: string; key: string } | null>(null);

  const selected = preview.eligible.filter((item) => !excluded.includes(item.applicationId));
  const { cv } = preview;

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!online || saving || refreshing || stale || (!forSwitch && submissionsOff !== null)) return;
    const run = parseCap(perRun, preview.caps.perRun);
    const day = parseCap(perDay, preview.caps.perDay);
    const next: Problems = {};
    if (!run.ok) next.perRun = run.message;
    if (!day.ok) next.perDay = day.message;
    const noJobs = !forSwitch && selected.length === 0;
    if (noJobs) next.jobs = 'Choose at least one job.';
    if (!acknowledged) next.ack = 'Tick the box first. Nothing is sent without it.';
    setProblems(next);
    if (!run.ok || !day.ok || noJobs || !acknowledged || cv === null) {
      if (!acknowledged && run.ok && day.ok && !noJobs) document.getElementById(ackId)?.focus();
      return;
    }
    if (forSwitch) {
      const consent = {
        cvAssetId: cv.resumeId,
        perRunCap: run.value,
        perDayCap: day.value,
        expiresAt: preview.defaultExpiresAt,
        consent: { textVersion: preview.consent.textVersion, acknowledged: true as const },
      };
      void turnOn.run({ body: { enabled: true, consent } }).then((result) => {
        if (!result.ok) return;
        setQueryData(queryKey('autoApplyGet', {}), result.data);
        invalidateQueries(queryKey('homeSummary'));
        announce('Auto apply is on.');
        onSwitched?.(result.data);
      });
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
      announce(`Automatic sending started with ${result.data.items.length} applications.`);
      onStarted?.(result.data);
    });
  };

  const blocked =
    cv === null
      ? 'No CV is chosen, so sending cannot start.'
      : stale
        ? 'We could not refresh these details. Load them again before you start.'
        : null;

  if (!forSwitch && preview.eligible.length === 0) {
    return (
      <div className="jaa-stack">
        <NotAvailableCard
          action={
            <Button variant="soft" icon="arrow-left" onClick={onCancel}>
              Back to my list
            </Button>
          }
        />
        <NotIncluded preview={preview} />
      </div>
    );
  }

  return (
    <form className="jaa-stack" noValidate onSubmit={submit}>
      {forSwitch ? (
        <Part title="What Auto apply does">
          <ul className="jaa-rq-plain-list">
            <li>After each search, we get your best new matches ready.</li>
            <li>Employers that allow it get your application sent for you.</li>
            <li>The others wait for you to press Submit on their site.</li>
          </ul>
        </Part>
      ) : null}
      {forSwitch ? null : (
        <Part title={`Jobs to send (${selected.length} of ${preview.eligible.length})`}>
          <ul className="jaa-rq-plain-list jaa-rq-plain-list--spaced">
            {preview.eligible.map((item) => (
              <li key={item.applicationId}>
                <Checkbox
                  label={`${item.job.title} at ${item.employer}`}
                  checked={!excluded.includes(item.applicationId)}
                  disabled={!online || saving}
                  onCheckedChange={(checked) => {
                    setExcluded((current) =>
                      checked
                        ? current.filter((id) => id !== item.applicationId)
                        : [...current, item.applicationId],
                    );
                    setProblems((current) => ({ ...current, jobs: undefined }));
                  }}
                  hint={[jobPlace(item.job), compensationText(item.job.compensation)]
                    .filter((part) => part !== null)
                    .join(' · ')}
                />
              </li>
            ))}
          </ul>
          {problems.jobs === undefined ? null : (
            <p className="jaa-field-error" role="alert">
              <span aria-hidden="true">! </span>
              {problems.jobs}
            </p>
          )}
        </Part>
      )}

      {forSwitch ? null : <NotIncluded preview={preview} />}

      <Part title="Your CV">
        {cv === null ? (
          <p className="jaa-rq-reason">No CV is chosen. Choose one in your profile first.</p>
        ) : (
          <p>
            <strong className="jaa-rq-break">{cv.filename}</strong>{' '}
            <span className="jaa-muted">(version {cv.versionNo})</span>
          </p>
        )}
      </Part>

      <MoreOptions hint="Who gets it, rules, limits, Pause and Stop">
        <Part title="Who receives your application" plain>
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

        <Part title="Your job wishes used" plain>
          <dl className="jaa-rq-facts">
            <div>
              <dt>Job titles</dt>
              <dd>{preview.rules.titles.length === 0 ? 'None set' : preview.rules.titles.join(', ')}</dd>
            </div>
            <div>
              <dt>Places</dt>
              <dd>
                {preview.rules.locations.length === 0
                  ? 'None set'
                  : preview.rules.locations
                      .map((place) =>
                        place.city === null ? place.country : `${place.city}, ${place.country}`,
                      )
                      .join('; ')}
              </dd>
            </div>
            <div>
              <dt>Kind of jobs</dt>
              <dd>{ROUTE_FILTER_TEXT[preview.rules.routeFilter]}</dd>
            </div>
            <div>
              <dt>What matters most (out of 100)</dt>
              <dd>
                {SIGNALS.map(
                  (signal) => `${SIGNAL_LABEL[signal]} ${formatNumber(preview.rules.weights[signal])}`,
                ).join(' · ')}
              </dd>
            </div>
          </dl>
          <p className="jaa-hint">This only sorts jobs. It never decides what may be sent.</p>
        </Part>

        <Part title="How your answers are used" plain>
          {preview.answerPolicy.length === 0 ? (
            <p className="jaa-hint">No special rules.</p>
          ) : (
            <ul className="jaa-rq-plain-list">
              {preview.answerPolicy.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
        </Part>

        <Part title="Limits and end date" plain>
          <Field
            label="Most applications this time"
            value={perRun}
            onValueChange={(value) => {
              setPerRun(value);
              setProblems((current) => ({ ...current, perRun: undefined }));
            }}
            inputMode="numeric"
            required
            disabled={!online || saving}
            hint={`You can lower this. Highest: ${formatNumber(preview.caps.perRun)}.`}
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
            disabled={!online || saving}
            hint={`You can lower this. Highest: ${formatNumber(preview.caps.perDay)}. Left today: ${formatNumber(preview.caps.remainingToday)}.`}
            suffix="applications"
            {...(problems.perDay === undefined ? {} : { error: problems.perDay })}
          />
          <p>
            Your permission ends on <strong>{formatDateTime(preview.defaultExpiresAt)}</strong>. After that,
            nothing is sent.
          </p>
        </Part>

        <Part title="What Pause and Stop do" plain>
          <ul className="jaa-rq-plain-list">
            <li>
              <strong>Pause</strong>: nothing new is sent until you press Resume.
            </li>
            <li>
              <strong>Stop</strong>: jobs not sent yet go back to your list.
            </li>
            <li>A job that is being sent cannot be called back. We let it finish.</li>
            <li>When your permission ends, you check and start again.</li>
          </ul>
        </Part>
      </MoreOptions>

      <Part title="Your permission">
        <p className="jaa-rq-pre">{preview.consent.text}</p>
        <p className="jaa-hint">Text version: {preview.consent.textVersion}</p>
        <Checkbox
          id={ackId}
          label={
            forSwitch
              ? 'I have read this and I allow Auto apply to send applications for me within the limits above'
              : 'I have read this and I allow these applications to be sent for me within the limits above'
          }
          checked={acknowledged}
          required
          disabled={!online || saving}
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

      {submissionsOff === null ? null : forSwitch ? (
        <Card tone="info" icon="info" title="Nothing is sent from here yet" level={3}>
          <p>{SWITCH_NOT_SENDING_TEXT}</p>
        </Card>
      ) : (
        <NotAvailableCard text={submissionsOff} />
      )}
      {blocked === null ? null : (
        <Banner tone="warning" title="Sending cannot start now">
          {blocked}
        </Banner>
      )}
      {saveError === undefined ? null : (
        <Banner tone="danger" title={forSwitch ? 'Auto apply was not turned on' : 'Sending did not start'}>
          {errorMessage(saveError)}
        </Banner>
      )}
      {refreshing ? (
        <p className="jaa-hint" role="status">
          Checking these details are still up to date…
        </p>
      ) : null}
      <BigButton
        type="submit"
        icon={forSwitch ? 'check-circle' : 'send'}
        busy={saving}
        disabled={!online || refreshing || blocked !== null || (!forSwitch && submissionsOff !== null)}
      >
        {forSwitch ? 'Turn on Auto apply' : 'Start sending'}
      </BigButton>
      <Button variant="ghost" block onClick={onCancel} disabled={saving}>
        Cancel
      </Button>
    </form>
  );
}

function NotIncluded({ preview }: { preview: AutoRunPreview }): ReactNode {
  if (preview.notEligible.length === 0) return null;
  return (
    <Part title={`Not included (${preview.notEligible.length})`}>
      <p className="jaa-hint">These employers do not allow it. You can apply to them yourself.</p>
      <ul className="jaa-rq-plain-list jaa-rq-plain-list--spaced">
        {preview.notEligible.map((item) => (
          <li key={item.applicationId}>
            <strong>{item.job.title}</strong> at {item.job.company}
            {item.blockers.length === 0 ? null : (
              <ul className="jaa-rq-plain-list">
                {item.blockers.map((blocker) => (
                  <li key={blocker} className="jaa-muted">
                    {codeText(blocker)}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </Part>
  );
}

export interface AutoApplyReviewProps {
  /** run (default): start sending the ready jobs now. switch: the permission behind the Auto apply switch. */
  purpose?: ReviewPurpose;
  onStarted?: (run: AutoRun) => void;
  onSwitched?: (state: AutoApplyState) => void;
  onCancel: () => void;
  /** Text of the back button. Default "Back to my list". */
  backLabel?: string;
  /** Shown when the candidate arrives here because an earlier run's consent expired. */
  afterExpiry?: boolean;
}

export function AutoApplyReview({
  purpose = 'run',
  onStarted,
  onSwitched,
  onCancel,
  backLabel = 'Back to my list',
  afterExpiry = false,
}: AutoApplyReviewProps): ReactNode {
  const forSwitch = purpose === 'switch';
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

  // Automatic sending works only where it is switched on; say so kindly, never as an error.
  const submissionsOff =
    policy.data?.killSwitch.global === true
      ? KILL_SWITCH_TEXT
      : policy.data?.submissionsEnabled === false || !me.features.submissionsEnabled
        ? NOT_AVAILABLE_TEXT
        : null;

  return (
    <div className="jaa-stack jaa-rq-screen">
      <div className="jaa-row">
        <Button variant="ghost" size="sm" icon="arrow-left" onClick={onCancel}>
          {backLabel}
        </Button>
      </div>
      <div className="jaa-screen-title">
        <span className="jaa-screen-title__icon">
          <Icon name={forSwitch ? 'shield' : 'send'} size={22} />
        </span>
        <div className="jaa-screen-title__text">
          <h2 className="jaa-rq-title" tabIndex={-1} ref={headingRef}>
            {forSwitch ? 'Turn on Auto apply' : 'Check before sending'}
          </h2>
          <p className="jaa-screen-title__sub">
            {forSwitch ? 'Nothing is sent until you agree.' : 'Nothing is sent until you press Start.'}
          </p>
        </div>
      </div>
      {afterExpiry ? (
        <Banner tone="warning" title="Your earlier permission ended">
          Check the details again to start new sending.
        </Banner>
      ) : null}
      {preview.data !== undefined ? (
        !forSwitch && preview.data.eligible.length === 0 && preview.data.notEligible.length === 0 ? (
          <EmptyState
            icon="send"
            title="Nothing to send"
            description="No application is ready yet. Get one ready first."
            action={<Button onClick={onCancel}>Back to my list</Button>}
          />
        ) : (
          <>
            {seen.changes === 0 ? null : (
              <Banner tone="warning" title="The details changed while this page was open">
                Your choices and your tick were cleared. Please read it again.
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
                We could not refresh them: {errorMessage(preview.error)}
              </Banner>
            ) : null}
            {/* A new key is a new form: the selection, the limits and the tick never outlive a change. */}
            <ReviewForm
              key={seen.changes}
              purpose={purpose}
              onSwitched={onSwitched}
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
        <Skeleton lines={8} label="Loading what would be sent" />
      ) : (
        <ErrorState
          error={preview.error}
          title="We could not load the details"
          onRetry={preview.refetch}
          retryDisabled={!online}
        />
      )}
    </div>
  );
}
