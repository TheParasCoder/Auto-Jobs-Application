import { z } from 'zod';

import { MAX_PURGE_KEYS, MAX_STORAGE_KEY_LENGTH } from '../limits';
import { UuidSchema } from './common';

// Queue payloads carry ids only. Handlers reload the rows and re-check ownership and state.

export const CvProcessPayloadSchema = z.strictObject({ cvAssetId: UuidSchema });
export const FeedRefreshPayloadSchema = z.strictObject({ boardId: UuidSchema });
export const SearchExecutePayloadSchema = z.strictObject({ runId: UuidSchema });
export const ApplicationSubmitPayloadSchema = z.strictObject({
  applicationId: UuidSchema,
  runId: UuidSchema,
});
export const ApplicationReconcilePayloadSchema = z.strictObject({ attemptId: UuidSchema });
export const StoragePurgePayloadSchema = z.strictObject({
  keys: z.array(z.string().min(1).max(MAX_STORAGE_KEY_LENGTH)).max(MAX_PURGE_KEYS),
});
export const MaintenanceSweepPayloadSchema = z.strictObject({});
/**
 * Prepare the draft of one application in the background (and, with Auto apply on, send it if
 * allowed). `refresh`: prepare it again although it has a draft that still waits for an answer (a
 * newly saved answer may settle it).
 */
export const ApplicationPreparePayloadSchema = z.strictObject({
  applicationId: UuidSchema,
  refresh: z.literal(true).optional(),
});

export type CvProcessPayload = z.infer<typeof CvProcessPayloadSchema>;
export type FeedRefreshPayload = z.infer<typeof FeedRefreshPayloadSchema>;
export type SearchExecutePayload = z.infer<typeof SearchExecutePayloadSchema>;
export type ApplicationSubmitPayload = z.infer<typeof ApplicationSubmitPayloadSchema>;
export type ApplicationReconcilePayload = z.infer<typeof ApplicationReconcilePayloadSchema>;
export type StoragePurgePayload = z.infer<typeof StoragePurgePayloadSchema>;
export type MaintenanceSweepPayload = z.infer<typeof MaintenanceSweepPayloadSchema>;
export type ApplicationPreparePayload = z.infer<typeof ApplicationPreparePayloadSchema>;

/** Payload schema per job kind (40-worker section 2). */
export const JOB_PAYLOAD_SCHEMAS = {
  'cv.process': CvProcessPayloadSchema,
  'feed.refresh': FeedRefreshPayloadSchema,
  'search.execute': SearchExecutePayloadSchema,
  'application.submit': ApplicationSubmitPayloadSchema,
  'application.reconcile': ApplicationReconcilePayloadSchema,
  'storage.purge': StoragePurgePayloadSchema,
  'maintenance.sweep': MaintenanceSweepPayloadSchema,
  'application.prepare': ApplicationPreparePayloadSchema,
} as const;

export type JobPayloads = {
  [K in keyof typeof JOB_PAYLOAD_SCHEMAS]: z.infer<(typeof JOB_PAYLOAD_SCHEMAS)[K]>;
};
/** The payload type of one kind, e.g. `JobPayload<'cv.process'>`. */
export type JobPayload<K extends keyof JobPayloads> = JobPayloads[K];

/** A job as it is enqueued: `{ kind, payload }`, checked against the kind's payload schema. */
export const QueueJobSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('cv.process'), payload: CvProcessPayloadSchema }),
  z.strictObject({ kind: z.literal('feed.refresh'), payload: FeedRefreshPayloadSchema }),
  z.strictObject({ kind: z.literal('search.execute'), payload: SearchExecutePayloadSchema }),
  z.strictObject({ kind: z.literal('application.submit'), payload: ApplicationSubmitPayloadSchema }),
  z.strictObject({ kind: z.literal('application.reconcile'), payload: ApplicationReconcilePayloadSchema }),
  z.strictObject({ kind: z.literal('storage.purge'), payload: StoragePurgePayloadSchema }),
  z.strictObject({ kind: z.literal('maintenance.sweep'), payload: MaintenanceSweepPayloadSchema }),
  z.strictObject({ kind: z.literal('application.prepare'), payload: ApplicationPreparePayloadSchema }),
]);
export type QueueJob = z.infer<typeof QueueJobSchema>;
