// Rules of the auto-apply run and the submission pipeline that are not configuration keys, and the
// consent text the candidate agrees to. Defaults follow 40-worker sections 5 to 7.

export const AUTO_RUN_SETTINGS = {
  /** `defaultExpiresAt` of the preview: a run asks for fresh consent after this long. */
  defaultExpiryMs: 24 * 3_600_000,
  /** A requested expiry further away than this is shortened to it. */
  maxExpiryMs: 7 * 24 * 3_600_000,
  /** Attempts (requests that may reach the provider) one application gets in one run. */
  maxSubmitAttempts: 3,
  /** Timeout of the application POST. Well inside the job budget of `application.submit`. */
  submitTimeoutMs: 20_000,
  /** Timeout of the by-idempotency-key lookup. */
  reconcileTimeoutMs: 15_000,
  /** Waits before a submit is tried again after `not_sent` or a retryable rejection. */
  retryBackoffMs: [30_000, 120_000],
  /** A provider's own `Retry-After` is honoured up to this long. */
  maxRetryAfterMs: 15 * 60_000,
  /** Waits between reconciliation tries while the provider cannot answer (40-worker section 6). */
  reconcileBackoffMs: [30_000, 120_000, 600_000, 1_800_000],
  /**
   * An attempt found in `sending` is only looked up once the POST behind it must have timed out:
   * asking earlier could read "not found" while the request is still on the wire.
   */
  sendingSettleMs: 20_000 + 10_000,
  /** The sweep picks up an open attempt nobody touched for this long (a job that died for good). */
  staleAttemptMs: 10 * 60_000,
} as const;

/**
 * The consent the candidate gives before a run. Changing the wording needs a new version: a start
 * request that names another version is refused, so nobody agrees to a text they were not shown.
 */
export const AUTO_RUN_CONSENT = {
  textVersion: 'auto-run-2026-12',
  text: [
    'You are about to let the assistant send the applications listed above on your behalf.',
    'Each application is sent once, to the employer shown, through the integration named above, with the CV you selected and exactly the answers you reviewed in its draft.',
    'Nothing is sent to an employer or portal that is not listed. Nothing is sent after the run expires, after you stop it, or beyond the limits per run and per day shown here.',
    'An application whose posting or form changed, or that needs an answer you have not reviewed, is not sent: it comes back to you for review.',
    'You can pause or stop the run at any time. A request that is already on its way when you stop is left to finish and is shown as in flight.',
  ].join('\n'),
  answerPolicy: [
    'Only answers you saved or confirmed are sent. Nothing is guessed or invented.',
    'Questions about work authorisation, sponsorship, background checks, self-identification and legal declarations are never answered automatically: you confirm them for each job.',
    'If the employer changes the form or the posting after you reviewed the draft, the application is not sent and returns to you for review.',
    'The employer receives your contact details, your answers and the selected CV. A receipt without your answers is kept as proof of submission.',
  ],
} as const;
