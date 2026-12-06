# Sample employer service: integration contract

This is the provider documentation of the **sample employer**, a small applicant tracking system that this
project owns. It exists so that the automatic application path can be built and tested end to end against
a service whose behaviour is documented and under our control. The `sample_employer` adapter in
`@jaa/providers` is written against this document.

Nothing here is real: the company "Acme Networks", its vacancies and every person in the tests are invented.
The service must never be enabled in production.

- Start it in a test: `startSampleEmployer()` from `@jaa/fixtures/sample-employer` (see [In-process API](#in-process-api)).
- Start it for development: `pnpm --filter @jaa/fixtures start` serves it at `http://127.0.0.1:8790/sample-employer`.

All paths below are relative to the service's base URL (the address above, or `server.url` in a test).

## Conventions

- JSON in, JSON out (`application/json; charset=utf-8`). Timestamps are ISO 8601 in UTC.
- **Authentication**: `Authorization: Bearer <tenant key>` on every endpoint except the job listing and the
  careers pages. The key outside staging is the documented development value
  `se-dev-key-acme-demo-not-a-secret` (`SAMPLE_EMPLOYER_DEV_API_KEY`); a deployment sets its own with
  `SAMPLE_EMPLOYER_API_KEY`.
- **Errors** are `{ "error": "<code>", ... }` with the HTTP status of the table below. Error bodies never
  repeat what the caller sent.
- The service keeps of an application only: its ids, the job id, the idempotency key, the form revision,
  the ids of the questions answered, and the SHA-256 and size of the CV. It keeps no answer values, no
  contact data and no file content, and it writes no logs.

| status | body                                                   | meaning                                  |
| ------ | ------------------------------------------------------ | ---------------------------------------- |
| 400    | `{ error: 'invalid_json' }`                            | the body is not JSON                     |
| 401    | `{ error: 'invalid_key' }`                             | missing, malformed or wrong key          |
| 403    | `{ error: 'grant_revoked' }`                           | the key is correct but has been revoked  |
| 404    | `{ error: 'not_found' }`                               | unknown tenant, job, application or path |
| 405    | `{ error: 'method_not_allowed' }`                      | with an `Allow` header                   |
| 409    | `{ error: 'form_revision_mismatch', currentRevision }` | the form changed since it was read       |
| 410    | `{ error: 'job_closed' }`                              | the job no longer accepts applications   |
| 413    | `{ error: 'payload_too_large', maxBytes }`             | the body is larger than the limit        |
| 422    | `{ error: 'validation_failed', fields }`               | see [Validation](#validation)            |
| 429    | `{ error: 'rate_limited', retryAfterSeconds }`         | with a `Retry-After` header              |
| 500    | `{ error: 'internal_error' }`                          | nothing was processed                    |
| 503    | `{ error: 'unavailable' }`                             | with a `Retry-After` header              |

## Endpoints

### `GET /api/v1/tenants/:tenant/jobs`: list jobs (no key needed)

```json
{
  "jobs": [
    {
      "id": "se-1002",
      "requisitionId": "REQ-1051",
      "title": "IT Support Engineer",
      "company": "Acme Networks",
      "location": "Dubai, UAE",
      "city": "Dubai",
      "countryCode": "AE",
      "workMode": "onsite",
      "employmentType": "full_time",
      "description": "Plain text. Paragraphs are separated by a blank line.",
      "postedAt": "2026-11-20T06:00:00.000Z",
      "updatedAt": "2026-11-20T06:00:00.000Z",
      "jobUrl": "<base>/careers/acme-demo/jobs/se-1002",
      "applyUrl": "<base>/careers/acme-demo/jobs/se-1002/apply",
      "status": "open",
      "compensation": { "min": 9000, "max": 12000, "currency": "AED", "period": "month" }
    }
  ],
  "generatedAt": "2026-12-01T09:30:00.000Z"
}
```

- Every job of the tenant is listed, closed ones included (`status: 'open' | 'closed'`). There is no paging.
- `workMode` is `remote | hybrid | onsite`; `employmentType` uses the values of `EMPLOYMENT_TYPES`.
- `compensation` is optional. When present it is the advertised range in whole currency units.
- `city` and `countryCode` (ISO 3166-1 alpha-2) accompany the display text in `location`.
- `jobUrl` and `applyUrl` are the human pages (see [Careers pages](#careers-pages)); they are built from the
  service's public base URL.

### `GET /api/v1/tenants/:tenant/jobs/:jobId/form`: read the application form

```json
{ "jobId": "se-1002", "formRevision": "r-3f6c0a91b2d4", "questions": [/* FormQuestion[] */] }
```

- `questions` are `FormQuestion` objects exactly as `@jaa/contracts` defines them (`id`, `label`, `required`,
  `type`, `options?`, `maxLength?`, `semantic?`, `sensitivity`, `unit?`). `semantic`, `sensitivity` and `unit`
  are declared by the employer and can be trusted for this provider.
- `formRevision` is an opaque string that changes whenever the form does. Send it back with the application.
- A closed job answers `410 job_closed`.

### `POST /api/v1/tenants/:tenant/jobs/:jobId/applications`: submit an application

Headers: `Authorization: Bearer <tenant key>`, `Idempotency-Key: <16 to 128 characters of A-Z a-z 0-9 _ ->`,
`Content-Type: application/json`.

```json
{
  "formRevision": "r-3f6c0a91b2d4",
  "answers": [
    { "questionId": "relocation", "value": "yes" },
    { "questionId": "expected_salary", "value": 12000 },
    { "questionId": "notice_period_days", "value": 30 }
  ],
  "candidate": { "fullName": "Asha Verma", "email": "asha.verma@example.com", "phone": "+91 98765 43210" },
  "resume": {
    "filename": "asha-verma-cv.pdf",
    "sha256": "<64 hex characters>",
    "contentBase64": "<standard base64>"
  }
}
```

Answers, in this order of checks:

| status | body                                                                     | when                                                                      |
| ------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| `201`  | `{ status: 'accepted', receipt: { id, acceptedAt }, applicationId }`     | **the acceptance signal**: a new application was created                  |
| `200`  | `{ status: 'accepted', receipt, applicationId, idempotentReplay: true }` | the key was accepted before: the original receipt, nothing new is created |
| `410`  | `{ error: 'job_closed' }`                                                |                                                                           |
| `409`  | `{ error: 'form_revision_mismatch', currentRevision }`                   | read the form again                                                       |
| `422`  | `{ error: 'validation_failed', fields }`                                 |                                                                           |

**An HTTP 2xx alone is not an acceptance.** An application is accepted only when the body has
`status === "accepted"` **and** a `receipt.id`. Any other 2xx body, a timeout or a lost connection is an
unknown outcome: ask the [lookup](#get-apiv1tenantstenantapplicationsby-idempotency-keykey-reconcile) before
sending anything again.

**Idempotency.** One application exists per `(tenant, Idempotency-Key)`.

- The same key again returns the original receipt with `200` and `idempotentReplay: true`, whatever the new
  body says and whatever happened to the job since (closed, form changed). Retrying with the same key is
  therefore always safe.
- The same key for a different job is refused with `422` (`headers.idempotency-key`, code `key_reused`).
- A request that was refused (4xx, 5xx) leaves nothing behind: the key can be used again.

**Limits.** The decoded CV may be up to 10 MiB (10 485 760 bytes, the product's CV limit); the JSON body up
to 14 243 160 bytes (the largest CV as base64 plus 256 KiB). A larger body answers `413`, a larger CV `422`.

### `GET /api/v1/tenants/:tenant/applications/by-idempotency-key/:key`: reconcile

- `200 { status: 'accepted', receipt: { id, acceptedAt }, applicationId }`: the application exists (the same
  receipt the POST returned, or would have returned).
- `404 { error: 'not_found' }`: the service guarantees that no application with this key was received. It is
  safe to submit again with the same key.
- `503 { error: 'unavailable' }`: no statement can be made; ask again later.

## Validation

`fields` in a `422` is a list of `{ field, code, message }`. `field` is a path into the request:
`formRevision`, `headers.idempotency-key`, `candidate.email`, `resume.sha256`, `answers` (the list as a whole),
`answers[3]` (a malformed entry) or `answers.<questionId>`.

- `candidate.fullName` (up to 200 characters), `candidate.email` and `candidate.phone` (digits, spaces and
  `+ ( ) . -`, 6 to 39 characters after an optional `+`) are all required.
- `resume.filename`: 1 to 255 characters, no path separators. `resume.contentBase64`: standard padded base64,
  not empty, at most 10 MiB decoded. `resume.sha256`: must be the SHA-256 of the decoded content.
- `answers`: at most 200 entries, each `{ questionId, value }`, each question at most once, and only
  questions of this form (`unknown_question` otherwise).
- Every `required` question must be answered. Two exceptions make the adapter's life easier:
  - the contact questions (`semantic: { type: 'profile', field: 'fullName' | 'email' | 'phone' }`) fall back
    to `candidate` when they are not in `answers`;
  - the CV question (`type: 'file'`) is answered by `resume`; an entry for it in `answers` is ignored.
- `value` by question type:

| type               | value                                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `text`, `textarea` | string, at most `maxLength` characters                                                                    |
| `number`           | finite JSON number, 0 or greater (not a numeric string)                                                   |
| `boolean`          | `true` or `false`; a required `legal_declaration` or `terms` question must be `true` (`must_be_accepted`) |
| `single_select`    | the `value` of one option                                                                                 |
| `multi_select`     | list of distinct option values                                                                            |
| `date`             | `YYYY-MM-DD`                                                                                              |

Numbers are sent in the unit the question states (`unit`): `expected_salary` in AED per month,
`expected_ctc_lpa` in lakh (18 means INR 1,800,000 per year), `fortinet_years` in years, `notice_period_days`
in days.

## Tenant `acme-demo` (company "Acme Networks")

| job       | title, location                      | requisition | status     | form                                                                                                                                           |
| --------- | ------------------------------------ | ----------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `se-1001` | Network Engineer, Dubai              | `REQ-1042`  | open       | contact + `relocation` (Dubai) + `expected_salary` + `fortinet_years` + `notice_period_days` + `sponsorship_required` + `accuracy_declaration` |
| `se-1002` | IT Support Engineer, Dubai           | `REQ-1051`  | open       | simple (Dubai)                                                                                                                                 |
| `se-1003` | AV Support Engineer, Abu Dhabi       | `REQ-1052`  | open       | contact + `crestron_years` + `cover_note`                                                                                                      |
| `se-1004` | Network Security Engineer, Bengaluru | `REQ-1053`  | open       | contact + `expected_ctc_lpa` + `current_ctc_lpa`                                                                                               |
| `se-1005` | Helpdesk Technician, Dubai           | `REQ-1054`  | **closed** | none                                                                                                                                           |
| `se-1006` | Systems Administrator, Dubai         | `REQ-1055`  | open       | contact + `expected_salary` (no basis stated)                                                                                                  |
| `se-1007` | IT Support Specialist, Dubai         | `REQ-1056`  | open       | simple (Dubai)                                                                                                                                 |
| `se-1008` | Network Support Engineer, Abu Dhabi  | `REQ-1057`  | open       | simple (Abu Dhabi)                                                                                                                             |
| `se-1009` | Desktop Support Engineer, Dubai      | `REQ-1058`  | open       | simple (Dubai)                                                                                                                                 |
| `se-1010` | Junior Network Engineer, Abu Dhabi   | `REQ-1059`  | open       | simple (Abu Dhabi)                                                                                                                             |

"contact" is `full_name`, `email`, `phone`, `resume`. "simple" is contact + `relocation` + `expected_salary` +
`notice_period_days`. `REQ-1042` is also the requisition id of a posting on the Greenhouse fixture board
`acmenetworks`, so the two merge into one job.

Question ids are stable (`SAMPLE_EMPLOYER_QUESTION_IDS`):

| id                                    | type                       | required | semantic                                                                                                                 | sensitivity               | unit                                                                                                       |
| ------------------------------------- | -------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `full_name`                           | text                       | yes      | profile `fullName`                                                                                                       | none                      |                                                                                                            |
| `email`                               | text                       | yes      | profile `email`                                                                                                          | none                      |                                                                                                            |
| `phone`                               | text                       | yes      | profile `phone`                                                                                                          | none                      |                                                                                                            |
| `resume`                              | file                       | yes      | `cv_file`                                                                                                                | none                      |                                                                                                            |
| `relocation`                          | single_select `yes` / `no` | yes      | answer `relocation`, scope `{ country: 'AE', city: 'Dubai' }` or `{ country: 'AE', city: 'Abu Dhabi' }` (the job's city) | none                      |                                                                                                            |
| `expected_salary` (all but `se-1006`) | number                     | yes      | answer `compensation.expected`, scope `{ country: 'AE' }`                                                                | none                      | `{ kind: 'expected', currency: 'AED', period: 'month', basis: 'gross', component: 'base', scale: 'unit' }` |
| `expected_salary` (`se-1006`)         | number                     | yes      | answer `compensation.expected`, scope `{ country: 'AE' }`                                                                | none                      | `{ kind: 'expected', currency: 'AED', period: 'month' }` (basis and component not stated)                  |
| `notice_period_days`                  | number                     | yes      | answer `notice_period`                                                                                                   | none                      | `{ timeUnit: 'days' }`                                                                                     |
| `fortinet_years`                      | number                     | yes      | answer `experience.skill`, scope `{ skillId: 'fortinet' }`                                                               | none                      | `{ timeUnit: 'years' }`                                                                                    |
| `crestron_years`                      | number                     | yes      | answer `experience.skill`, scope `{ skillId: 'crestron' }`                                                               | none                      | `{ timeUnit: 'years' }`                                                                                    |
| `cover_note`                          | textarea (2000)            | no       | none                                                                                                                     | none                      |                                                                                                            |
| `sponsorship_required`                | single_select `yes` / `no` | yes      | answer `sponsorship_required`, scope `{ country: 'AE' }`                                                                 | `sponsorship_attestation` |                                                                                                            |
| `accuracy_declaration`                | boolean                    | yes      | none                                                                                                                     | `legal_declaration`       |                                                                                                            |
| `expected_ctc_lpa`                    | number                     | yes      | answer `compensation.expected` (no scope)                                                                                | none                      | `{ kind: 'expected', currency: 'INR', period: 'year', basis: 'gross', component: 'total', scale: 'lakh' }` |
| `current_ctc_lpa`                     | number                     | no       | answer `compensation.current` (no scope)                                                                                 | none                      | `{ kind: 'current', currency: 'INR', period: 'year', basis: 'gross', component: 'total', scale: 'lakh' }`  |

What the answer resolver is expected to make of these forms for the demo candidate (Asha Verma, with a saved
AED / month / gross / base expectation, a saved notice period and "yes" for relocation to Dubai):

| job                             | expected behaviour                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `se-1001`                       | the two sensitive questions always need a confirmation for this job, so it cannot be sent before that   |
| `se-1002`, `se-1007`, `se-1009` | fully resolvable: automatic application produces a receipt                                              |
| `se-1008`, `se-1010`            | as `se-1002` once relocation to Abu Dhabi is approved as well (a "yes" for Dubai does not cover it)     |
| `se-1003`                       | review until the Crestron experience is saved (total experience never answers it); the note is optional |
| `se-1004`                       | the AED monthly answer must not be reused for the INR yearly question; the current CTC may be withheld  |
| `se-1005`                       | closed                                                                                                  |
| `se-1006`                       | review, `basis_unspecified`                                                                             |

## Careers pages

`GET /careers/:tenant` (list), `GET /careers/:tenant/jobs/:jobId` (description) and
`GET /careers/:tenant/jobs/:jobId/apply` (form) are plain, accessible HTML without scripts. They are where
"apply on the employer's site" leads in demos: the candidate fills the form in by hand.

The form posts `multipart/form-data` to the same URL, one control per question named `q.<questionId>`
(the CV as a file field). The answer is an HTML page: `200` "Application received" with a reference
(`SE-M-XXXXXXXX`), `422` with the form and a list of problems, or `410` for a closed job. Manual applications
are counted (`manualSubmissions`) but not stored, and they are not visible through the JSON API.

## Controls for tests

`startSampleEmployer()` returns a `control` object. With `enableControl: true` the same controls are also
available over HTTP for tests that run in another process (never enable this on a server other people can
reach; the standalone server keeps it off unless it is started with `enableControl`):

```
POST /__control      Authorization: Bearer <tenant key>
{ "action": "failNext", "mode": "http_500", "times": 1, "retryAfterSeconds": 30 }
{ "action": "setFormRevision", "jobId": "se-1002", "revision": "rev-2" }
{ "action": "closeJob", "jobId": "se-1002" }
{ "action": "revokeKey" } | { "action": "disableReconcile" } | { "action": "stats" } | { "action": "reset" }
→ 200 { "ok": true | false, "stats": { ... } }      400 { "error": "invalid_request" }
```

| control                                           | effect                                                                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `failNext('timeout_after_accept')`                | the next application is processed and stored, then the response is never sent (the caller times out; the lookup finds it)                                |
| `failNext('accept_without_signal')`               | the next application is processed and stored, the answer is `200 { message }` without `status: 'accepted'`                                               |
| `failNext('http_500')`                            | the next POST answers `500`; nothing is processed                                                                                                        |
| `failNext('drop_connection_before_processing')`   | the connection of the next POST is cut; nothing is processed                                                                                             |
| `failNext('rate_limited', { retryAfterSeconds })` | the next POST answers `429` (default 30 seconds); nothing is processed                                                                                   |
| `setFormRevision(jobId, revision)`                | changes the form revision; applications with the old one answer `409`                                                                                    |
| `closeJob(jobId)`                                 | the listing shows `closed`; form and applications answer `410`                                                                                           |
| `revokeKey()`                                     | every authenticated request answers `403 grant_revoked`                                                                                                  |
| `disableReconcile()`                              | the lookup answers `503`                                                                                                                                 |
| `stats()`                                         | `{ totalPosts, acceptedTotal, acceptedByKey, replays, listings, formReads, lookups, manualSubmissions, pendingFailures, keyRevoked, reconcileDisabled }` |
| `applications()`                                  | the stored records (in-process only)                                                                                                                     |
| `reset()`                                         | back to the seeded state                                                                                                                                 |

- `failNext(mode, { times })` affects the next `times` application POSTs (default 1); several calls queue up
  in order. A mode is consumed by the POST it meets, whatever that POST's outcome.
- `timeout_after_accept` and `accept_without_signal` only bend an answer that is an acceptance (new or
  replayed); a `401`, `409`, `410` or `422` is sent as usual.
- `stats().acceptedByKey` maps each accepted idempotency key to the number of applications created for it.
  "Exactly one acceptance" is `acceptedByKey[key] === 1` and `acceptedTotal === 1`, however many POSTs
  (`totalPosts`) it took.

The failure modes map onto the outcomes of the provider contract like this:

| situation                                                 | `SubmitResult` the adapter should report | what reconciliation then finds   |
| --------------------------------------------------------- | ---------------------------------------- | -------------------------------- |
| `201` or `200` with `status: 'accepted'` and `receipt.id` | `accepted`                               |                                  |
| `timeout_after_accept`                                    | `ambiguous / timeout`                    | `accepted`                       |
| `accept_without_signal`                                   | `ambiguous / no_acceptance_signal`       | `accepted`                       |
| `drop_connection_before_processing`                       | `ambiguous / connection_lost`            | `not_found` (safe to send again) |
| `http_500`                                                | `rejected / other`, retryable            | `not_found`                      |
| `rate_limited`                                            | `rejected / rate_limited`, retryable     | `not_found`                      |
| `409`                                                     | `rejected / form_changed`                |                                  |
| `410`                                                     | `rejected / job_closed`                  |                                  |
| `422`                                                     | `rejected / validation_failed`           |                                  |
| `401`, `403`                                              | `rejected / unauthorized`                |                                  |
| lookup `503` (`disableReconcile`)                         |                                          | `unavailable`                    |

## In-process API

```ts
import { SAMPLE_EMPLOYER_DEV_API_KEY, startSampleEmployer } from '@jaa/fixtures/sample-employer';

const employer = await startSampleEmployer({
  port: 0, // default: a free port
  host: '127.0.0.1', // default
  publicBaseUrl: undefined, // default: employer.url; used for jobUrl, applyUrl and page links
  tenants: undefined, // default: [ACME_DEMO_TENANT]
  apiKey: SAMPLE_EMPLOYER_DEV_API_KEY, // default; at least 16 characters
  enableControl: false, // default; true adds POST /__control
  now: () => new Date(), // default; the clock behind acceptedAt and generatedAt
});
employer.url; // 'http://127.0.0.1:<port>'
employer.control; // see above
await employer.close();
```

`createSampleEmployerHandler({ prefix, publicBaseUrl, ... })` returns the same service as a `node:http` request
handler for mounting under a path prefix; the standalone fixtures server (`@jaa/fixtures/server`) uses it.
