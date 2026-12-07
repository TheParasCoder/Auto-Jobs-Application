// Rules of background preparation and the Auto apply switch that are not configuration keys.
export const AUTO_APPLY_SETTINGS = {
  /** With the switch on, at most this many new ready matches of one search get a draft prepared. */
  preparePerSearch: 25,
  /** Background preparations start this many at a time ... */
  prepareWaveSize: 3,
  /** ... one wave every this many milliseconds, so one batch never floods an employer's form API. */
  prepareWaveGapMs: 5_000,
  /** Below interactive work (searches, CV processing) in the queue. */
  preparePriority: -1,
  /** An answer saved for later prepares again at most this many other drafts that wait for an answer. */
  refreshAfterAnswer: 50,
  /** Attempts of one `application.prepare` job (a form read already retries inside the adapter). */
  prepareMaxAttempts: 3,
  /** Advisory-lock key space of the per-user dispatch (74110001 / 74110002 are taken). */
  dispatchLockKey: 74110003,
} as const;
