import { z } from 'zod';

import { ACCOUNT_DELETE_CONFIRMATION } from '../enums';
import { MAX_EXPORT_ROWS, MAX_HOSTNAME_LENGTH, MAX_LINE_TEXT } from '../limits';
import { AnswerRecordSchema } from './answers';
import {
  ApplicationDraftSchema,
  ApplicationEventSchema,
  ApplicationSchema,
  ReceiptSchema,
} from './applications';
import { IsoDateTimeSchema, UuidSchema } from './common';
import { UserSchema } from './auth';
import { AutoApplySettingSchema } from './home';
import { PreferencesDocumentSchema } from './preferences';
import { ProfileRevisionSchema } from './profile';
import { ConsentReceiptSchema } from './providers';
import { ResumeSchema } from './resumes';
import { AutoRunSchema } from './runs';
import { SearchRunSchema } from './search';

export const AccountDeleteBodySchema = z.strictObject({ confirm: z.literal(ACCOUNT_DELETE_CONFIRMATION) });
export type AccountDeleteBody = z.infer<typeof AccountDeleteBodySchema>;

const rows = <T extends z.ZodType>(item: T) => z.array(item).max(MAX_EXPORT_ROWS);

/** Session metadata only: never a token or a token hash. */
export const ExportedSessionSchema = z.object({
  id: UuidSchema,
  createdAt: IsoDateTimeSchema,
  lastUsedAt: IsoDateTimeSchema.nullable(),
  expiresAt: IsoDateTimeSchema,
  revokedAt: IsoDateTimeSchema.nullable(),
  clientOrigin: z.string().max(MAX_HOSTNAME_LENGTH).nullable(),
});
export type ExportedSession = z.infer<typeof ExportedSessionSchema>;

/** A CV in the export: metadata plus the authorised download path (session required). */
export const ExportedResumeSchema = ResumeSchema.extend({
  downloadPath: z.string().max(MAX_LINE_TEXT),
});
export type ExportedResume = z.infer<typeof ExportedResumeSchema>;

export const ExportedDraftSchema = ApplicationDraftSchema.extend({ applicationId: UuidSchema });
export type ExportedDraft = z.infer<typeof ExportedDraftSchema>;

/** `accountExport`: one JSON document of everything the user owns. */
export const AccountExportSchema = z.object({
  formatVersion: z.literal(1),
  exportedAt: IsoDateTimeSchema,
  user: UserSchema.extend({ createdAt: IsoDateTimeSchema, lastLoginAt: IsoDateTimeSchema.nullable() }),
  profileRevisions: rows(ProfileRevisionSchema),
  preferences: PreferencesDocumentSchema.nullable(),
  /** Every answer record, superseded ones included. */
  answers: rows(AnswerRecordSchema),
  resumes: rows(ExportedResumeSchema),
  searches: rows(SearchRunSchema),
  applications: rows(ApplicationSchema),
  drafts: rows(ExportedDraftSchema),
  events: rows(ApplicationEventSchema),
  autoRuns: rows(AutoRunSchema),
  consents: rows(ConsentReceiptSchema),
  /** The Auto apply switch; null when it was never touched. */
  autoApply: AutoApplySettingSchema.nullable(),
  receipts: rows(ReceiptSchema),
  sessions: rows(ExportedSessionSchema),
});
export type AccountExport = z.infer<typeof AccountExportSchema>;
