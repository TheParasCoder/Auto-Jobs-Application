// The three things a candidate can do with a job: Save, Manual Apply, Add to Auto Apply.
// Shared by the result card and the job detail view. Every action first makes sure the application
// exists (`applicationCreate` is idempotent: it returns the existing one for the same job).
import { useCallback, useRef, useState } from 'react';
import type { ApplicationRef } from '@jaa/contracts';
import { api, newIdempotencyKey } from '../../lib/api-client';
import { announce } from '../../state/announce';
import { queryKey } from '../../state/api';
import { invalidateQueries } from '../../state/query';
import { useShell } from '../../state/shell';
import { requestQueueFocus } from './queue-handoff';

export type JobActionId = 'save' | 'manual' | 'auto';

export type AutoOutcome =
  | { state: 'idle' }
  /** The server lists the application as eligible: it is on the Auto Apply list. */
  | { state: 'added' }
  /** The server refused; `blockers` are its reasons, shown as they are. */
  | { state: 'blocked'; blockers: readonly string[] };

export interface JobActionsInput {
  jobId: string;
  jobTitle: string;
  application: ApplicationRef | null;
  /** Called with the application after it was created or its status changed. */
  onApplication: (application: ApplicationRef) => void;
}

export interface JobActions {
  pending: JobActionId | null;
  /** The error of the last action (an ApiError with the server's message). */
  error: unknown;
  failed: JobActionId | null;
  auto: AutoOutcome;
  save: () => void;
  manualApply: () => void;
  addToAuto: () => void;
}

/** Statuses in which no draft has been prepared yet. */
const NO_DRAFT_YET: readonly string[] = ['discovered', 'shortlisted'];

export function useJobActions({ jobId, jobTitle, application, onApplication }: JobActionsInput): JobActions {
  const shell = useShell();
  const [pending, setPending] = useState<JobActionId | null>(null);
  const [failure, setFailure] = useState<{ action: JobActionId; error: unknown } | null>(null);
  const [auto, setAuto] = useState<AutoOutcome>({ state: 'idle' });
  // One key per job card: a retry of a failed create is the same operation for the server.
  const createKey = useRef<string | null>(null);

  const ensureApplication = useCallback(async (): Promise<ApplicationRef> => {
    if (application !== null) return application;
    createKey.current ??= newIdempotencyKey();
    const created = await api.call('applicationCreate', {
      body: { jobId },
      idempotencyKey: createKey.current,
    });
    const ref: ApplicationRef = { id: created.id, status: created.status };
    onApplication(ref);
    invalidateQueries(queryKey('countersGet'));
    return ref;
  }, [application, jobId, onApplication]);

  const run = useCallback(
    (action: JobActionId, work: () => Promise<void>): void => {
      if (pending !== null) return;
      setPending(action);
      setFailure(null);
      work().then(
        () => setPending(null),
        (error: unknown) => {
          setPending(null);
          setFailure({ action, error });
        },
      );
    },
    [pending],
  );

  const save = useCallback(
    (): void =>
      run('save', async () => {
        await ensureApplication();
        announce(`Saved ${jobTitle}`);
      }),
    [run, ensureApplication, jobTitle],
  );

  const manualApply = useCallback(
    (): void =>
      run('manual', async () => {
        let ref = await ensureApplication();
        if (NO_DRAFT_YET.includes(ref.status)) {
          // "Apply" lands on the application with the answers already filled in (also for a job
          // saved earlier). If that fails, the application page says why and offers "Get it ready".
          try {
            const detail = await api.call('applicationPrepareDraft', {
              params: { applicationId: ref.id },
              body: {},
            });
            ref = { id: detail.id, status: detail.status };
            onApplication(ref);
            invalidateQueries(queryKey('countersGet'));
          } catch {
            // Opened as it is.
          }
        }
        requestQueueFocus(ref.id);
        announce(`Opening ${jobTitle} in the Review Queue`);
        shell.navigate('review-queue');
      }),
    [run, ensureApplication, jobTitle, shell, onApplication],
  );

  const addToAuto = useCallback(
    (): void =>
      run('auto', async () => {
        let ref = await ensureApplication();
        if (NO_DRAFT_YET.includes(ref.status)) {
          // Auto Apply works on prepared drafts only; the server resolves every question now.
          const detail = await api.call('applicationPrepareDraft', {
            params: { applicationId: ref.id },
            body: {},
          });
          ref = { id: detail.id, status: detail.status };
          onApplication(ref);
          invalidateQueries(queryKey('countersGet'));
        }
        // Eligibility is the server's decision (policy, grants, kill switch), never the score's.
        const preview = await api.call('autoRunPreview', { body: { applicationIds: [ref.id] } });
        if (preview.eligible.some((item) => item.applicationId === ref.id)) {
          setAuto({ state: 'added' });
          announce(`${jobTitle} is on the Auto Apply list`);
          return;
        }
        const refused = preview.notEligible.find((item) => item.applicationId === ref.id);
        const blockers =
          refused === undefined || refused.blockers.length === 0
            ? ['The server did not list this application as eligible for Auto Apply.']
            : refused.blockers;
        setAuto({ state: 'blocked', blockers });
        announce(`${jobTitle} cannot be added to Auto Apply`);
      }),
    [run, ensureApplication, jobTitle, onApplication],
  );

  return {
    pending,
    error: failure?.error,
    failed: failure?.action ?? null,
    auto,
    save,
    manualApply,
    addToAuto,
  };
}
