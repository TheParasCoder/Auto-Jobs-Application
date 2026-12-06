import { z } from 'zod';

import { MAX_EXTRACTION_WARNINGS, MAX_FILENAME_LENGTH, MAX_LINE_TEXT, MAX_MESSAGE_LENGTH } from '../limits';
import { CodeSchema, CountSchema, IsoDateTimeSchema, UuidSchema } from './common';
import { CvAssetStatusSchema, CvFileTypeSchema, ProposalStatusSchema } from './enum-schemas';
import { ProfileDataSchema } from './profile';

/** What the candidate can do next with a CV that is not usable as it is. */
export const ResumeActionableSchema = z.object({
  /** Plain-language status, empty when nothing needs saying. */
  message: z.string().max(MAX_MESSAGE_LENGTH),
  canFinishManually: z.boolean(),
  canReplace: z.boolean(),
});
export type ResumeActionable = z.infer<typeof ResumeActionableSchema>;

/** One uploaded CV version (`cv_assets`). Uploading never activates it. */
export const ResumeSchema = z.object({
  id: UuidSchema,
  versionNo: z.number().int().min(1),
  filename: z.string().max(MAX_FILENAME_LENGTH),
  type: CvFileTypeSchema,
  sizeBytes: CountSchema,
  status: CvAssetStatusSchema,
  /** CvRejectReason, CvManualReason or an error code. */
  statusReason: CodeSchema.nullable(),
  pageCount: z.number().int().min(0).max(100_000).nullable(),
  createdAt: IsoDateTimeSchema,
  parsedAt: IsoDateTimeSchema.nullable(),
  isActive: z.boolean(),
  actionable: ResumeActionableSchema,
});
export type Resume = z.infer<typeof ResumeSchema>;

export const ResumeListSchema = z.object({ items: z.array(ResumeSchema).max(500) });
export type ResumeList = z.infer<typeof ResumeListSchema>;

/** The proposal a parsed CV produced. It never overwrites the profile on its own. */
export const ResumeExtractionSchema = z.object({
  extractionId: UuidSchema,
  proposalStatus: ProposalStatusSchema,
  data: ProfileDataSchema,
  warnings: z.array(z.string().max(MAX_LINE_TEXT)).max(MAX_EXTRACTION_WARNINGS),
});
export type ResumeExtraction = z.infer<typeof ResumeExtractionSchema>;

export const ResumeSelectResponseSchema = z.object({ activeCvId: UuidSchema });
export type ResumeSelectResponse = z.infer<typeof ResumeSelectResponseSchema>;

/** `cv_extractions.warnings` jsonb. */
export const ExtractionWarningsSchema = z.array(z.string().max(MAX_LINE_TEXT)).max(MAX_EXTRACTION_WARNINGS);
export type ExtractionWarnings = z.infer<typeof ExtractionWarningsSchema>;

/** `cv_assets.scan` jsonb: what the structural scan found. Flags and counts only, no content. */
export const CvScanReportSchema = z.object({
  scanner: z.string().max(64),
  clean: z.boolean(),
  flags: z.array(CodeSchema).max(50),
  stats: z.record(z.string().max(64), z.number()),
});
export type CvScanReport = z.infer<typeof CvScanReportSchema>;
