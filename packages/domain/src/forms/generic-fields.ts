import type { FormQuestion } from '@jaa/contracts';

/**
 * What an application form usually asks for, used for manual handoff when no form schema could be
 * read. Only the contact fields and the CV are marked required; the rest are shown as a checklist
 * with the saved answer (or its unit-explicit suggestion) ready to copy.
 */
export const GENERIC_EXPECTED_FIELDS: readonly FormQuestion[] = [
  {
    id: 'generic_full_name',
    label: 'Full name',
    required: true,
    type: 'text',
    semantic: { type: 'profile', field: 'fullName' },
    sensitivity: 'none',
  },
  {
    id: 'generic_email',
    label: 'Email address',
    required: true,
    type: 'text',
    semantic: { type: 'profile', field: 'email' },
    sensitivity: 'none',
  },
  {
    id: 'generic_phone',
    label: 'Phone number',
    required: true,
    type: 'text',
    semantic: { type: 'profile', field: 'phone' },
    sensitivity: 'none',
  },
  {
    id: 'generic_cv',
    label: 'CV',
    required: true,
    type: 'file',
    semantic: { type: 'cv_file' },
    sensitivity: 'none',
  },
  {
    id: 'generic_location',
    label: 'Current location',
    required: false,
    type: 'text',
    semantic: { type: 'profile', field: 'location' },
    sensitivity: 'none',
  },
  {
    id: 'generic_linkedin',
    label: 'LinkedIn profile',
    required: false,
    type: 'text',
    semantic: { type: 'profile', field: 'linkedin' },
    sensitivity: 'none',
  },
  {
    id: 'generic_experience_total',
    label: 'Total experience',
    required: false,
    type: 'text',
    semantic: { type: 'answer', key: 'experience.total' },
    sensitivity: 'none',
  },
  {
    id: 'generic_notice_period',
    label: 'Notice period',
    required: false,
    type: 'text',
    semantic: { type: 'answer', key: 'notice_period' },
    sensitivity: 'none',
  },
  {
    id: 'generic_earliest_start',
    label: 'Earliest start date',
    required: false,
    type: 'text',
    semantic: { type: 'answer', key: 'earliest_start' },
    sensitivity: 'none',
  },
  {
    id: 'generic_relocation',
    label: 'Willing to relocate to the job location',
    required: false,
    type: 'text',
    semantic: { type: 'answer', key: 'relocation' },
    sensitivity: 'none',
  },
  {
    id: 'generic_expected_compensation',
    label: 'Expected compensation',
    required: false,
    type: 'text',
    semantic: { type: 'answer', key: 'compensation.expected' },
    sensitivity: 'none',
  },
];
