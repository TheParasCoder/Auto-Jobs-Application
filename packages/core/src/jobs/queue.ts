import { JOB_PAYLOAD_SCHEMAS } from '@jaa/contracts';
import type { JobKind, QueueJob } from '@jaa/contracts';
import { enqueue } from '@jaa/db';
import type { Db } from '@jaa/db';
import { AppError } from '@jaa/platform';
import type { Clock } from '@jaa/platform';

export interface EnqueueJobInput {
  kind: JobKind;
  /** Checked against the kind's contract schema before it is stored. Ids only. */
  payload: unknown;
  /** Earliest time the job may run. Default: now. */
  runAt?: Date;
  /** While an unfinished job holds this key, enqueueing it again is a no-op. */
  dedupeKey?: string;
  maxAttempts?: number;
  /** Higher runs first. Default 0. */
  priority?: number;
}

/**
 * The queue as services see it. `db` is the handle the caller is working with: pass the transaction
 * handle so the job is committed together with the state change that needs it.
 */
export interface EnqueueJobResult {
  id: string;
  /** True when an unfinished job of the same kind already held the dedupe key; `id` is that job. */
  deduped: boolean;
  /**
   * The status of job `id`: `running` means the holder of the key has ALREADY STARTED and may have
   * read the state as it was before the caller's change. If the change must be processed, enqueue a
   * follow-up (a later `runAt` or another key).
   */
  status: 'queued' | 'running';
}

export interface JobQueue {
  enqueue(db: Db, input: EnqueueJobInput): Promise<EnqueueJobResult>;
}

/** Wraps the database queue with the injected clock and validates every payload on the way in. */
export function createJobQueue(clock: Clock): JobQueue {
  return {
    async enqueue(db, input) {
      const parsed = JOB_PAYLOAD_SCHEMAS[input.kind].safeParse(input.payload);
      if (!parsed.success) {
        // A programming error, never user input: the payload is built by a service.
        throw new AppError('internal_error', undefined, {
          details: { detail: 'invalid job payload', kind: input.kind },
        });
      }
      const job = { kind: input.kind, payload: parsed.data } as QueueJob;
      const result = await enqueue(
        db,
        {
          ...job,
          ...(input.runAt === undefined ? {} : { runAt: input.runAt }),
          ...(input.dedupeKey === undefined ? {} : { dedupeKey: input.dedupeKey }),
          ...(input.maxAttempts === undefined ? {} : { maxAttempts: input.maxAttempts }),
          ...(input.priority === undefined ? {} : { priority: input.priority }),
        },
        clock.now(),
      );
      return { id: result.id, deduped: !result.created, status: result.status };
    },
  };
}
