# Architecture

This document describes the design. Parts that are not finished are listed in
[capability-matrix.md](capability-matrix.md).

## Packages and dependency rules

```
apps/api            Fastify HTTP layer and the operator CLI. No business rules.
apps/worker         Queue runner process. No business rules.
apps/extension      Chrome MV3 side panel.
packages/contracts  Zod schemas and types shared by everything (enums, DTOs, route table, error codes).
packages/domain     Pure rules. No I/O, no clock, no randomness: time is passed in as a parameter.
packages/providers  Provider contract and adapters; the four portals as link data.
packages/db         Drizzle schema, migrations, database factory, queue primitives.
packages/platform   Config validation, logger, crypto, clock, object storage, hardened fetch, errors.
packages/cv         File sniffing, structural scan, text extraction, fact extraction, isolated runner.
packages/core       Application services used by both the API and the worker.
fixtures            Synthetic data and owned test services.
e2e                 Playwright tests.
```

| package           | may import                                       |
| ----------------- | ------------------------------------------------ |
| contracts         | zod only                                         |
| domain            | contracts (isomorphic: no `node:` imports)       |
| platform          | contracts                                        |
| db                | contracts                                        |
| providers         | contracts, domain, platform                      |
| cv                | contracts, domain                                |
| core              | contracts, domain, platform, db, providers, cv   |
| api, worker       | core, contracts, platform, db                    |
| fixtures          | contracts, domain (never core, api, worker, db)  |
| extension         | contracts (types, `enums`, `route-meta`), domain |
| e2e, root scripts | anything                                         |

The table is enforced by ESLint (`no-restricted-imports` per package in `eslint.config.js`). Server code may
not call `Date.now()` or `new Date()` without an argument; it uses the injected clock so tests control time.
Workspace packages are consumed from source; only the apps are bundled (esbuild for the API, worker and
fixtures server, Vite for the extension).

Every service function has the shape `fn(ctx, userId, input)`. `ctx` is one dependency bag built once per
process: config, database, object storage, clock, logger, provider registry, queue.

## Request path

```
side panel ──fetch (bearer token, credentials omitted)──► Caddy (TLS) ──► API (Fastify) ──► @jaa/core service ──► PostgreSQL / object storage
                                                                                   │ enqueue in the same transaction
                                                                                   ▼
                                                              jobs table ◄──claim with a lease── worker ──► @jaa/core handler ──► provider adapter
```

1. The route table in `packages/contracts/src/routes.ts` is the single source for the server and for the
   extension's typed client. Each route declares its params, query, body and response schemas.
2. On every request the API checks, in order: the `Origin` header against the allowed extension origins, the
   bearer session (SHA-256 of the token looked up in `auth_sessions`), and the rate limits.
3. The route helper parses the input with the schemas, calls one core service with the `userId` taken from the
   session, and parses the result with the response schema before sending, so extra fields cannot leak.
4. Writes that may be retried need an `Idempotency-Key` header. The same key with the same request replays the
   stored response; with a different request it is refused.
5. Work that takes time (CV processing, feed refresh, search, submission, reconciliation, storage purge,
   maintenance) is a row in the `jobs` table, inserted in the same transaction as the state change that caused
   it. The worker claims rows with `FOR UPDATE SKIP LOCKED` and a lease. A lease that expires makes the job
   claimable again, so every handler is written to be safe to run twice.
6. Errors are `{ error: { code, message, details?, requestId } }`. A resource of another user is always
   `not_found`, never `forbidden`.

Operator actions (migrate, seed, boards, grants, kill switch) are CLI commands, not HTTP endpoints.

## Data model overview

PostgreSQL, snake_case, UUID ids, `timestamptz` everywhere. Every user-owned table has `user_id` with
`ON DELETE CASCADE`. Status columns are text with a `CHECK` built from the contracts enums.

| area           | tables                                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity       | `users` (unique issuer + subject), `auth_transactions`, `auth_sessions`, `auth_refresh_tokens`, `audit_events`                                                          |
| CV and profile | `cv_assets` (versions), `cv_extractions` (proposals), `profile_revisions` (draft, approved, superseded), `candidate_profiles`, `search_preferences`, `verified_answers` |
| Discovery      | `source_boards`, `canonical_jobs`, `job_source_aliases`, `user_job_links`, `search_runs`, `search_results`                                                              |
| Applications   | `applications` (unique user + canonical job), `application_drafts`, `application_events`, `application_attempts`, `provider_receipts`                                   |
| Automation     | `consent_receipts`, `auto_runs`, `auto_run_items`, `user_daily_counters`, `provider_grants`, `kill_switches`                                                            |
| Infrastructure | `jobs` (queue), `idempotency_keys`, `account_deletions` (tombstone without personal data)                                                                               |

Points that carry rules:

- The original CV (`cv_assets`, bytes in object storage) and the approved profile (`profile_revisions`) are
  stored separately. A new upload or a reparse produces a proposal; it never overwrites the candidate's edits.
- An answer record has a semantic key, a scope, a state, a value with units, a source, an approval time, a reuse
  permission and an optional expiry.
- A shared feed job has no owner. A manual import belongs to one user and is never labelled as feed-verified.
- One application per user and canonical job, enforced by a unique index.

## Sign-in flow

Google OpenID Connect is brokered by the backend. The extension never sees Google's tokens or the client secret.

```
panel: verifier, challenge = S256(verifier), state; redirect = chrome.identity.getRedirectURL('auth')
panel ─ launchWebAuthFlow ─► GET /v1/auth/google/start?redirect_uri&state&code_challenge&code_challenge_method=S256
API: redirect_uri must equal an allowlisted https://<extension-id>.chromiumapp.org/auth
     create auth_transaction (OAuth state stored hashed, nonce, PKCE verifier for the Google leg, 10 min), set a binding cookie
     302 ─► Google authorization endpoint (exact registered redirect <PUBLIC_API_ORIGIN>/v1/auth/google/callback)
Google ─► GET /v1/auth/google/callback?code&state
API: transaction by sha256(state): unexpired, unconsumed, cookie matches; mark consumed (one time)
     exchange the code (client secret stays on the server)
     verify the ID token: signature (JWKS), iss, aud, exp, nonce, email_verified = true
     upsert the user by (iss, sub); create a handoff code (stored hashed, 60 s, single use)
     302 ─► <extension redirect>?code=<handoff>&state=<extension state>      nothing else: no tokens, no e-mail
panel: check state ─► POST /v1/auth/redeem { code, codeVerifier }
API: consume the code atomically, check S256(codeVerifier) = stored challenge ─► { accessToken, refreshToken, user }
```

- Tokens are opaque random values (`jaa_at_`, `jaa_rt_`); only their SHA-256 hashes are stored. Defaults: access
  10 minutes, refresh 8 hours idle, session 24 hours absolute.
- `POST /v1/auth/refresh` rotates the refresh token. A refresh token presented a second time revokes the whole
  session (`refresh_reuse_detected`).
- `POST /v1/auth/logout` revokes the current session; `POST /v1/auth/revoke-all` revokes all of the user's sessions.
- The extension keeps tokens in `chrome.storage.session` only, so a browser restart requires sign-in again.
  Refresh is single-flight (`navigator.locks`). The Chrome profile's e-mail is never used as a credential.
- Demo sign-in (`/v1/auth/dev/*`) follows the same handoff. Its routes are registered only in development, test
  and staging with `AUTH_DEV_ENABLED=true`; staging also requires an access code. Config validation rejects it
  in production.

## CV pipeline

```
upload (multipart, streamed, size-capped, magic bytes sniffed) ─► object under a quarantine key, cv_assets = quarantined, job cv.process
cv.process:
  scanning  structural scan (PDF: header, EOF, object sanity, JavaScript/Launch/EmbeddedFile flags;
            DOCX: ZIP entry count, sizes, compression ratio, macros, external relationships)
            reject ─► rejected + reason, object deleted
  clean     move the object out of quarantine ─► parsing
  parsing   child process with an empty environment, a memory cap, a wall-clock timeout and capped output
            encrypted ─► needs_manual / encrypted;  images without text ─► needs_manual / scanned_no_text
            error, crash, timeout ─► needs_manual / unreadable
  extract   deterministic fact extraction with evidence, confidence and nulls for missing facts
            ─► cv_extractions (proposal, pending), cv_assets = parsed
```

- The child process has no database or storage credentials. It only turns bytes into lines of text.
- Extraction output is data in a proposal that the candidate reviews. No code path treats CV text as
  instructions, as a URL to fetch or as a command.
- Total experience is suggested as non-overlapping elapsed months from explicit date intervals as of a snapshot
  date. The candidate confirms or overrides it; the confirmed value is stored as the `experience.total` answer.
- OCR is an optional adapter interface and is off. An external scanner hook exists; the built-in structural
  scan always runs.

## Discovery

- **Sources.** Operator-approved boards in `source_boards`. Adapters for Greenhouse, Lever and Ashby call the
  documented public listing endpoints only, through the hardened fetch (fixed host allowlist, timeouts, response
  size cap, manual redirect handling), with per-provider rate limits, bounded concurrency, conditional requests
  and backoff. A board is read only when it is enabled and its allowed use is confirmed.
- **Refresh.** A failed refresh changes no postings; it only updates the board's coverage. On success each
  posting is normalised, matched to a canonical job by reliable identity or created, and its alias is updated.
- **Dedup.** Automatic merge only on: provider + tenant + source job id; equal canonical URL; equal requisition
  id together with equal normalised company. Similar company, title and location is only offered as a probable
  duplicate; a manual merge is per user and does not change shared job data.
- **Expiry.** A posting expires only after it has been missing for the grace window (48 hours by default) and
  across at least two successful refreshes.
- **Search.** `POST /v1/searches` snapshots the parameters and queues `search.execute`. The handler refreshes
  due boards within a time budget, matches every active job, ranks, and writes results, counts and per-board
  coverage. A run with a failed or stale source ends as `partial` and names that source.
- **Ranking.** Deterministic weights: skills 35, title 25, location and work mode 20, experience 15,
  compensation 5. An unknown signal is neutral and lowers the evidence coverage shown beside the score.
  Auto-apply eligibility is decided by the policy, never by the score.
- **Routes.** `native`, `external` or `unknown`, each with its evidence. The Easy / on-site filter shows native
  routes (from source metadata, an integration, or the candidate's own label). A label never makes a job
  eligible for automatic submission.
- **Portals.** LinkedIn, Indeed, Naukri and Naukrigulf are a list of link data (`PORTALS`). There is no adapter
  and no code path that performs I/O for them.

## Application state machine

All status changes go through one function (`transitionApplication`), which validates the transition, updates
the row with an optimistic version check and writes an `application_events` row.

```
discovered       → shortlisted | skipped
shortlisted      → draft_ready | needs_review | submitted_manual | skipped
draft_ready      → queued | needs_review | submitted_manual | skipped
needs_review     → draft_ready | submitted_manual | skipped
queued           → submitting | needs_review | draft_ready | skipped
submitting       → submitted | failed_retryable | failed_final | unknown_outcome | needs_review
failed_retryable → queued | failed_final | needs_review | skipped
unknown_outcome  → submitted | queued | submitted_manual | failed_final | draft_ready
failed_final     → draft_ready
skipped          → shortlisted
submitted, submitted_manual: terminal
```

- `submitted` requires a stored provider receipt. `submitted_manual` is the candidate's own report and stays
  visibly different.
- Counters put each application in exactly one bucket: needs review (`needs_review`, `unknown_outcome`), ready
  (`draft_ready`), in progress (`queued`, `submitting`, `failed_retryable`), confirmed submitted (`submitted`),
  manually reported (`submitted_manual`).

Answer resolution feeds the state: a draft is ready only when no required question needs review. A question
goes to review when the answer is missing, withheld or expired, when reuse is not permitted, when currency, pay
basis, component or kind differ or are not stated, and always when the question is sensitive (legal
declaration, background check, self-identification, work-authorization or sponsorship attestation, terms).
There is no currency conversion. Month and year amounts convert only when the candidate allowed it.

## Auto-apply pipeline

A run exists only after the candidate accepted the consent screen (`POST /v1/auto-runs`). The API re-validates
every item with the effective policy, stores a consent receipt with the exact scope, moves the applications to
`queued` and enqueues one `application.submit` job per item. At most one open run per user.

The handler re-checks everything immediately before sending:

```
A. Load application, run, item, draft, job and the latest attempt (by id and user id).
B. An attempt in `sending` or `unknown` exists  → do not send; reconcile first.
C. Pre-flight, first failure decides:
   1. run is active and not expired            (paused: nothing sent; stopped: back to draft_ready; expired: fresh consent needed)
   2. consent receipt valid and covers this application and provider/tenant
   3. kill switches off, submissions enabled, grant for submit present, not expired, not revoked
   4. job active and fresh, posting revision unchanged
   5. submit endpoint host is in the adapter's fixed allowlist and the job belongs to the tenant
   6. form re-read; revision equals the draft's
   7. every required question resolved, no sensitive question unconfirmed, CV still valid
   8. no receipt and no manual report for this user and job
   9. caps: atomic conditional increments of the run counter and the day counter
D. One transaction: application queued → submitting, insert attempt `prepared` with the idempotency key.
E. Mark the attempt `sending`, call the adapter with the idempotency key and a timeout.
F. accepted → receipt + submitted.  rejected → review, final or retryable by code.
   not_sent → retryable, cap refunded.  ambiguous → attempt `unknown`, reconcile.
```

### Why it cannot double-send

1. **One application per user and job.** Unique index on `(user_id, canonical_job_id)`.
2. **One open attempt per application.** A partial unique index allows at most one attempt in `prepared`,
   `sending`, `unknown` or `accepted`. Step D also locks the application row.
3. **Stable idempotency key.** `jaa-` plus the first 40 hex characters of
   `sha256(userId | canonicalJobId | provider | tenant | sourceJobId)`. It is the same on every attempt, so a
   provider that honours it returns the original receipt instead of creating a second application.
4. **State is written before the request leaves.** A crash before the send leaves `prepared` (nothing was sent,
   a retry may send). A crash after leaves `sending`, and step B forces reconciliation before anything else.
5. **Acceptance needs the provider's signal.** HTTP 200 alone is not acceptance. For the sample employer the
   body must have `status: "accepted"` and a receipt id.
6. **Ambiguous outcomes are reconciled, not retried.** `application.reconcile` asks the provider by idempotency
   key. Accepted: the receipt is recorded once. Not found: the provider guarantees nothing arrived, so a retry
   with the same key is safe. Unavailable: retried with backoff, then the application becomes `unknown_outcome`
   and only the candidate (or an operator restoring the grant) can resolve it. The submit is never retried
   automatically from there.
7. **One receipt per application.** Unique indexes on `provider_receipts` (`application_id`, `attempt_id`, and
   provider + tenant + provider receipt id).
8. **Caps hold under concurrency.** `UPDATE … SET sent_count = sent_count + 1 WHERE sent_count < cap` on the run
   and on the per-day counter.

The same effective policy function (`evaluateCapability` in `@jaa/domain`) is used by the API when preparing
and when telling the UI what is allowed, and by the worker immediately before an outbound write: the adapter
has the capability, a matching grant exists for the environment and is neither revoked nor expired, the grant
is not a fixture grant in production, the kill switches are off, and submissions are enabled in config.

## Extension

One side-panel page and a service worker that only sets `openPanelOnActionClick`. The worker holds no state
and receives no messages, so its restart changes nothing. The panel owns the sign-in flow. All queue and run
state is read from the API; `chrome.storage.local` holds only non-sensitive UI preferences. Offline, loaded data
stays visible read-only and mutations are disabled. A run that expired cannot be resumed: the consent screen is
shown again and a new run is created.
