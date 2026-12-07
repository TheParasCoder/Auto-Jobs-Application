// The Auto apply switch next to "Find jobs", and the live strip under it after a search: what is
// being prepared, what is sent automatically, and what waits for the candidate to press Submit on
// the employer's site (guided mode). One short line each, so it is always clear who does what.
import { useState, type ReactNode } from 'react';
import type { Application, AutoApplyState, AutoRun, GuidedQueue, SearchRun } from '@jaa/contracts';
import { Banner, Button, errorMessage, Icon, Switch, type IconName } from '../../components';
import { isApiError } from '../../lib/api-client';
import { formatNumber } from '../../lib/format';
import { announce } from '../../state/announce';
import { queryKey, useApiMutation, useApiQuery } from '../../state/api';
import { requestIntent } from '../../state/intents';
import { invalidateQueries, setQueryData } from '../../state/query';
import { useShell } from '../../state/shell';

/** How often the strip asks again while jobs are being prepared or sent. */
export const STRIP_POLL_MS = 3000;

const AUTO_APPLY_KEY = queryKey('autoApplyGet', {});

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** True when the answer has the shape this screen reads. */
export function isAutoApplyState(value: unknown): value is AutoApplyState {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record['enabled'] === 'boolean' && typeof record['submissionsEnabled'] === 'boolean';
}

/** The stored permission covers turning the switch on again without asking. */
export const consentUsable = (state: AutoApplyState): boolean => state.consent?.valid === true;

export interface AutoApplyControlProps {
  /** The permission screen must be shown (first time, or the permission ended). */
  onNeedConsent: () => void;
}

/** "Auto apply  [On|Off]" with one short line saying what that means. */
export function AutoApplyControl({ onNeedConsent }: AutoApplyControlProps): ReactNode {
  const { online } = useShell();
  const query = useApiQuery('autoApplyGet');
  const change = useApiMutation('autoApplySwitch');
  const [problem, setProblem] = useState<unknown>(undefined);
  const state = isAutoApplyState(query.data) ? query.data : undefined;

  const set = (enabled: boolean): void => {
    if (state === undefined) return;
    setProblem(undefined);
    if (enabled && !consentUsable(state)) {
      onNeedConsent();
      return;
    }
    void change.run({ body: { enabled } }).then((result) => {
      if (!result.ok) {
        if (enabled && isApiError(result.error, 'consent_required')) {
          onNeedConsent();
          return;
        }
        setProblem(result.error);
        return;
      }
      setQueryData(AUTO_APPLY_KEY, result.data);
      invalidateQueries(queryKey('homeSummary'));
      announce(enabled ? 'Auto apply is on.' : 'Auto apply is off. Nothing more is sent.');
    });
  };

  const renew = state !== undefined && state.enabled && !consentUsable(state);
  const hint =
    state === undefined
      ? query.status === 'error'
        ? 'Could not load. Try again in a moment.'
        : 'Loading…'
      : renew
        ? 'Your permission ended. Renew it to keep going.'
        : state.enabled
          ? state.submissionsEnabled
            ? 'On: allowed employers get it sent for you. Others wait for you.'
            : 'On: we get your matches ready. You press Submit on each site.'
          : 'Off: you apply to each job yourself.';

  return (
    <div className="jaa-stack jaa-stack--tight">
      <Switch
        label="Auto apply"
        checked={state?.enabled ?? false}
        onCheckedChange={set}
        hint={hint}
        busy={change.isPending}
        disabled={!online || state === undefined}
      />
      {renew ? (
        <Button size="sm" variant="soft" icon="shield" disabled={!online} onClick={onNeedConsent}>
          Renew permission
        </Button>
      ) : null}
      {state === undefined && query.status === 'error' ? (
        <Button size="sm" variant="ghost" onClick={query.refetch}>
          Try again
        </Button>
      ) : null}
      {problem === undefined ? null : (
        <Banner tone="danger" title="Auto apply did not change" onDismiss={() => setProblem(undefined)}>
          {errorMessage(problem)} Try again in a moment.
        </Banner>
      )}
    </div>
  );
}

// --- The live strip ---------------------------------------------------------------------------

export interface StripLine {
  id: 'preparing' | 'sending' | 'sent' | 'guided' | 'not-sending';
  icon: IconName;
  tone: 'info' | 'primary' | 'success' | 'warning';
  /** Who does it: "Automatic" or "You". */
  who: 'Automatic' | 'You' | null;
  text: string;
  /** Opens the guided mode. */
  start?: boolean;
}

export interface StripFacts {
  /** Applications put on the list by this search and still being prepared. */
  preparing: number;
  /** The open automatic run, if any. */
  run: AutoRun | null;
  guided: GuidedQueue | null;
  submissionsEnabled: boolean;
}

/** How many guided items the candidate submits themselves (the rest may still be sent for them). */
export function guidedForYou(guided: GuidedQueue, submissionsEnabled: boolean): number {
  const autoSoon = submissionsEnabled ? guided.items.filter((item) => item.autoEligible).length : 0;
  return Math.max(0, guided.total - autoSoon);
}

/** The lines of the strip, in the order things happen. Pure, for tests. */
export function stripLines({ preparing, run, guided, submissionsEnabled }: StripFacts): StripLine[] {
  const lines: StripLine[] = [];
  if (preparing > 0) {
    lines.push({
      id: 'preparing',
      icon: 'clock',
      tone: 'info',
      who: null,
      text: `Preparing ${formatNumber(preparing)} ${plural(preparing, 'job', 'jobs')}…`,
    });
  }
  if (run !== null && (run.status === 'active' || run.status === 'paused' || run.status === 'stopping')) {
    const total = Math.max(0, run.counts.total - run.counts.cancelled);
    const current =
      run.items.find((item) => item.inFlight) ?? run.items.find((item) => item.state === 'pending');
    if (run.status === 'active' && current !== undefined) {
      const position = Math.min(total, run.sentCount + 1);
      lines.push({
        id: 'sending',
        icon: 'send',
        tone: 'primary',
        who: 'Automatic',
        text: `Sending ${formatNumber(position)} of ${formatNumber(total)} to ${current.job.company}`,
      });
    } else {
      lines.push({
        id: 'sent',
        icon: 'check-circle',
        tone: 'success',
        who: 'Automatic',
        text:
          run.status === 'active'
            ? `Sent ${formatNumber(run.sentCount)} of ${formatNumber(total)} for you`
            : `Sending paused: ${formatNumber(run.sentCount)} of ${formatNumber(total)} sent`,
      });
    }
  }
  if (!submissionsEnabled) {
    lines.push({
      id: 'not-sending',
      icon: 'info',
      tone: 'info',
      who: null,
      text: 'Nothing is sent for you here yet. Ready jobs wait for you.',
    });
  }
  const forYou = guided === null ? 0 : guidedForYou(guided, submissionsEnabled);
  if (forYou > 0) {
    lines.push({
      id: 'guided',
      icon: 'user',
      tone: 'warning',
      who: 'You',
      text: `${formatNumber(forYou)} ${plural(forYou, 'job needs', 'jobs need')} you to press Submit on their site`,
      start: true,
    });
  }
  return lines;
}

/** Shortlisted on or after the search started: put on the list by the switch, waiting for a draft. */
export function preparingSince(items: readonly Application[], since: string): number {
  const from = Date.parse(since);
  return items.filter(
    (item) =>
      (item.status === 'shortlisted' || item.status === 'discovered') &&
      Date.parse(item.createdAt) >= from - 1000,
  ).length;
}

const isActiveRunStatus = (status: AutoRun['status'] | undefined): boolean =>
  status === 'active' || status === 'stopping';

/** The live strip under the search card while the switch is on. */
export function AutoApplyStrip({ search }: { search: SearchRun }): ReactNode {
  const { navigate, online } = useShell();
  const auto = useApiQuery('autoApplyGet');
  const state = isAutoApplyState(auto.data) ? auto.data : undefined;
  const on = state?.enabled === true;
  const preparingQuery = useApiQuery(
    'applicationList',
    on ? { query: { status: 'shortlisted', limit: 50 } } : null,
    {
      pollMs: (data) =>
        data !== undefined && preparingSince(data.items, search.createdAt) > 0 ? STRIP_POLL_MS : false,
    },
  );
  const runQuery = useApiQuery('autoRunCurrent', on ? {} : null, {
    pollMs: (data) => (isActiveRunStatus(data?.run?.status) ? STRIP_POLL_MS : false),
  });
  const preparing =
    preparingQuery.data === undefined ? 0 : preparingSince(preparingQuery.data.items, search.createdAt);
  const run = runQuery.data?.run ?? null;
  const busy = preparing > 0 || isActiveRunStatus(run?.status);
  const guided = useApiQuery('guidedQueue', on ? {} : null, { pollMs: busy ? STRIP_POLL_MS : false });

  if (state === undefined || !on) return null;
  const lines = stripLines({
    preparing,
    run,
    guided: guided.data ?? null,
    submissionsEnabled: state.submissionsEnabled,
  });
  if (lines.length === 0) return null;

  return (
    <section className="jaa-fj-strip" aria-label="Auto apply progress">
      <ul className="jaa-fj-strip__list" role="status">
        {lines.map((line) => (
          <li key={line.id} className={`jaa-fj-strip__line jaa-fj-strip__line--${line.tone}`}>
            <span className="jaa-fj-strip__icon" aria-hidden="true">
              <Icon name={line.icon} size={18} />
            </span>
            <span className="jaa-fj-strip__text">
              {line.who === null ? null : (
                <span className="jaa-fj-strip__who">
                  {line.who}
                  <span className="jaa-visually-hidden">: </span>
                </span>
              )}
              {line.text}
            </span>
            {line.start === true ? (
              <Button
                size="sm"
                variant="primary"
                iconEnd="arrow"
                disabled={!online}
                onClick={() => {
                  requestIntent('guided');
                  navigate('review-queue');
                }}
              >
                Start
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
