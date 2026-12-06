# Job Application Assistant

A Chrome side-panel extension and a backend that turn a candidate's verified CV and approved answers into a
job search, a review queue and an application tracker.

> Status: a production server runs this code (`APP_ENV=production`, Google sign-in, the self-hosted
> production extension build; see [Production](#production)). The per-feature status, with what was verified
> and how, is in [docs/capability-matrix.md](docs/capability-matrix.md).

## What it is

- A Chrome Manifest V3 extension with one surface, the side panel. Screens: Sign In, Review CV,
  Preferences & Answers, Find Jobs, Review Queue, History, Account.
- A backend (Fastify API, PostgreSQL, a worker with a durable PostgreSQL-backed queue, private S3-compatible
  storage for CV files). The backend is the system of record; the extension is a view.
- The candidate signs in (Google, brokered by the backend), uploads a PDF or DOCX CV, reviews the extracted
  facts, answers a questionnaire once, searches operator-approved employer job boards (Greenhouse, Lever and
  Ashby public listing APIs), and works through applications.
- CV parsing, matching and answer resolution are deterministic. No AI provider is needed and none is included.

## What it is not

- **LinkedIn, Indeed, Naukri and Naukrigulf are link hand-off only.** The product opens a portal link in a new
  tab after a click and lets the candidate add a job by hand. It never scrapes, injects code, clicks, reads
  cookies, navigates in the background, writes a profile or submits anything on those sites. The extension
  requests no host permission for them.
- **Automatic submission exists only for providers with an explicit, tenant-specific grant.** In this
  repository the only such provider is the owned **sample employer** fixture (`fixtures/`), which exists only
  outside production. No real employer or portal receives an automatic application from this code.
- It does not sign in to third-party sites, choose accounts, accept terms, or handle OTP, MFA or CAPTCHA.
- It is not in the Chrome Web Store. Nothing here has store approval; the production extension is a
  self-hosted build that users load unpacked. No Google OAuth client, secret or real employer board is stored in
  the repository: they live on the server and in Google Cloud.

## Repository layout

```
apps/api            @jaa/api         Fastify HTTP layer: routing, auth, validation, CLI (migrate, seed, operator commands)
apps/worker         @jaa/worker      job runner: polls the queue, runs handlers from @jaa/core
apps/extension      @jaa/extension   Chrome MV3 side panel (React + Vite), build, ZIP and artifact checks
packages/contracts  @jaa/contracts   Zod schemas and types: enums, DTOs, route table, events, error codes
packages/domain     @jaa/domain      pure rules: state machine, answers and money, matching, dedup, URL safety, policy
packages/providers  @jaa/providers   provider contract, adapters (greenhouse, lever, ashby, sample_employer), portal links
packages/db         @jaa/db          Drizzle schema, SQL migrations, database factory (node-postgres and PGlite), queue
packages/platform   @jaa/platform    config validation, logger with redaction, crypto, clock, object storage, hardened fetch
packages/cv         @jaa/cv          file sniffing, structural scan, PDF/DOCX text extraction, CV fact extraction
packages/core       @jaa/core        application services shared by the API and the worker
fixtures            @jaa/fixtures    synthetic CVs, provider feed fixtures, sample employer service, mock OIDC, seed data
e2e                 @jaa/e2e         Playwright tests: extension plus full stack
deploy/             Dockerfile, production Compose file, Caddyfile, server scripts, systemd units
docs/               runbooks, privacy notice template, Chrome Web Store notes, operator documentation
scripts/            root Node scripts (dev orchestration, checks)
config/             boards.example.json: the operator format for real employer boards (placeholders only)
```

The dependency rules between packages are in [docs/architecture.md](docs/architecture.md).

## Prerequisites

- **Node.js 24** (`>=24.15.0 <25`; `.node-version` pins 24.15.0).
- **pnpm 12** through Corepack (the `packageManager` field pins `pnpm@12.26.0`).
- **Chrome 116 or newer** to load the extension.
- **Docker** is optional. It is only needed to run PostgreSQL and the S3-compatible server locally instead of
  the lite stack, or to build the server image.

The commands below work in Windows cmd, PowerShell, Git Bash, macOS and Linux shells.

## Setup from a fresh clone

```sh
corepack enable
pnpm install
```

Copy `.env.example` to `.env`. The values in it work on a developer machine without Docker. Set the extension
id of the local test build so the API accepts it:

```
ALLOWED_EXTENSION_IDS=ipngbpodffdgeojggndeniocjnnmohdg
```

That id is fixed by the public key committed in `apps/extension/keys/local-test.json`, so it is the same on
every machine.

## Run without Docker (lite stack)

```sh
pnpm dev
```

`pnpm dev` (`scripts/dev.mjs`) starts the API on `http://127.0.0.1:8787`, the worker, the fixtures server on
`http://127.0.0.1:8790` (sample employer, fixture job feeds, mock OIDC) and a watch build of the `local-test`
extension. Without `DATABASE_URL` (or with `DATABASE_URL=pglite://<directory>`) it runs the lite stack
(`scripts/lite-stack.ts`): PGlite (PostgreSQL compiled to WebAssembly), in-memory storage, the fixtures, the
API and the worker in one process, migrated and seeded at start. Data in the lite stack does not survive a
restart unless `DATABASE_URL=pglite://<directory>` is set; in-memory CV files never survive.

With `DATABASE_URL=postgres://...` it migrates and seeds, then runs the API, the worker, the fixtures server and
the extension watch build as separate processes. Separate processes cannot share in-memory storage, so this
mode needs the S3 values too (see the Docker section below).

| option or variable           | effect                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `pnpm dev -- --no-extension` | skip the extension watch build                                                  |
| `pnpm dev -- --no-seed`      | PostgreSQL mode: do not migrate and seed first                                  |
| `PORT`, `FIXTURES_PORT`      | API port (8787) and fixtures port (8790); the `local-test` extension needs 8787 |

The lite stack's API origin is `http://127.0.0.1:8787`. A `.env` file in the repository root is read when
present; variables that are already set win.

## Run with Docker Compose

`docker-compose.yml` starts PostgreSQL 19 and the same S3-compatible server that production uses (versitygw),
both published on `127.0.0.1` only.

```sh
docker compose up -d --wait
```

Put these values in `.env` (they match `docker-compose.yml`; they are development values, not secrets):

```
DATABASE_URL=postgres://jaa:jaa-local-dev-password@127.0.0.1:5432/jaa
STORAGE_DRIVER=s3
S3_ENDPOINT=http://127.0.0.1:7070
S3_REGION=us-east-1
S3_FORCE_PATH_STYLE=true
S3_BUCKET=jaa-cv-dev
S3_ACCESS_KEY_ID=jaa-local-dev-access
S3_SECRET_ACCESS_KEY=jaa-local-dev-secret-key
FIXTURES_BASE_URL=http://127.0.0.1:8790
SAMPLE_EMPLOYER_API_KEY=se-dev-key-acme-demo-not-a-secret
```

Then apply the migrations, seed the demo data and start the processes:

```sh
pnpm db:migrate
pnpm db:seed
pnpm dev
```

- `pnpm db:migrate` applies the SQL migrations in `packages/db/migrations` to `DATABASE_URL`.
- `pnpm db:seed` creates the two demo accounts, the fixture job boards, the sample employer board and its
  fixture grants. It is safe to repeat and refuses to run when `APP_ENV=production`.

Stop the services with `docker compose down` (data stays in named volumes) or `docker compose down -v` (data
is deleted).

## Load the extension in Chrome

1. Build it (the watch build of `pnpm dev` does this too): `pnpm --filter @jaa/extension build:local-test`
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and choose the directory `apps/extension/dist/local-test`.
4. Check that the id shown is `ipngbpodffdgeojggndeniocjnnmohdg`.
5. Click the extension's toolbar icon. The side panel opens.

The `local-test` build talks to `http://127.0.0.1:8787` only and shows the demo sign-in option. The
`production` build has neither that origin nor that option.

## Demo script

The script follows the acceptance criteria. It needs the stack running (lite or Docker) with seed data and the
`local-test` extension loaded. The synthetic CV files are in `fixtures/cv/`. All people and companies are
invented.

**1. Sign in and build the profile**

1. In the side panel choose **Use a demo account** and pick Asha Verma. Signing in is always an explicit click.
2. On Review CV upload `fixtures/cv/asha-verma-single-column.pdf` (or `asha-verma.docx`,
   `asha-verma-two-column.pdf`). Wait for the status to become parsed.
3. Look at the extracted facts: each field shows its evidence snippet and a confidence. Correct one value.
4. The suggested total experience is 103 months for a snapshot date of 2026-12-01; the overlapping part-time
   role is not counted twice. Confirm or override it, then choose **Use this CV** and **Approve profile**.
5. Upload the rejects and read the messages: `not-a-cv.pdf` (unrecognised type), `corrupt.pdf` (corrupt),
   `encrypted.pdf` and `scanned.pdf` (upload a text-based file or finish manually). A file over 10 MB is refused
   as too large.
6. On Preferences & Answers enter target titles or switch on the CV suggestions, target locations (Dubai, Abu
   Dhabi), expected pay as AED per month, gross, base, and current pay as INR per year or "prefer not to say".
   Complete the questionnaire.

**2. Discovery**

1. On Find Jobs press **Start Search**. The seeded boards are Greenhouse `acmenetworks`, Lever `globexsystems`,
   Ashby `initech`, Ashby `globex`, the sample employer `acme-demo`, and Lever `umbrella-offline`, which always
   answers 503.
2. The run finishes as partial: results are shown and the failed source is named.
3. Dedup: the Network Engineer role with requisition `REQ-1042` appears once although two sources list it (merged
   by company and requisition id). The Network Administrator role is merged by canonical apply URL. The IT
   Support Engineer role at Globex Systems is offered as a probable duplicate for a manual merge.
4. Open a result: the score, the evidence coverage, the per-signal reasons and the missing requirements are
   shown. Unrelated roles (Accountant, Marketing Manager, Chef) are not matches.
5. Switch between **Easy / on-site only** and **All application types**. External and unknown routes appear
   only in All, with badges.
6. Edit titles and locations and search again. Check that the counters do not count a job twice.
7. Each of the four portal cards opens the correct portal link in a new tab after a click. Use **Add a job from
   this portal** to import one by hand; it is labelled "Manual entry", never as feed-verified.

**3. Manual hand-off and answer rules**

1. Choose **Manual Apply** on a job with an external route. The Review Queue shows the destination hostname,
   the selected CV version, the expected fields and each answer with its evidence.
2. Press **Open application page** (a new tab opens after the click), copy a reviewed answer with **Copy**,
   return and press **I applied - mark as submitted manually**. History shows it as "Submitted manually", which
   stays distinct from "Confirmed submitted".
3. Open sample employer job `se-1004` (expected CTC in LPA, INR per year, gross, total): the AED monthly answer is
   not reused and the question goes to review. Current CTC can be withheld; nothing is invented.
4. Job `se-1006` (pay with no basis stated) goes to review. Job `se-1001` has a sponsorship attestation and an
   accuracy declaration: both always need a confirmation for that job.

**4. Auto Apply against the owned sample employer**

1. Add eligible sample employer jobs (`se-1002`, `se-1007` and following) and `se-1001` to Auto Apply.
2. The consent screen lists eligible jobs, providers and employers, the rules, the CV, the answer policy, the
   per-run cap (default 5), the per-day cap (default 10), the expiry and what Pause and Stop do. Tick the
   acknowledgement and start the run. A run never starts by itself.
3. Result: receipts for the fully resolvable jobs, `se-1001` in Needs review, no second attempt for a job that
   already has a receipt, and no more sends than the caps allow.
4. Start another run and press **Pause**, then **Stop**: pending items return to Ready; an in-flight request is
   shown as in flight and is left to finish.
5. The failure cases (queue restart, timeout after provider acceptance, changed form, revoked grant, ambiguous
   result without a receipt) are driven by tests through the sample employer's control interface, not by hand.
   The recoverable timeout test asserts exactly one provider acceptance.

**5. Security checks**

These are covered by tests rather than by clicking: signed-out API calls fail, one user cannot reach another
user's files or records, dangerous URLs are rejected, export and deletion are scoped to the account, the hostile
text in `asha-verma-injection.pdf` changes nothing but the extracted text, and production configuration rejects
fixture endpoints, demo sign-in and fixture grants. In the panel, try Account → **Export my data** and **Delete
my account**.

**6. Checks and build**

```sh
pnpm check
pnpm test:e2e
pnpm build
```

A sign-in smoke test with a real Google OAuth client and a Chrome Web Store upload cannot be done from this
repository. The manual steps are in [docs/release-runbook.md](docs/release-runbook.md).

## Root commands

| command             | what it does                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install`      | install dependencies from the committed lockfile                                                                               |
| `pnpm dev`          | API, worker, fixtures server and the extension watch build (`local-test`); lite stack when no database and storage are set     |
| `pnpm lint`         | ESLint for the whole workspace, including the package dependency rules (`pnpm lint:fix` applies fixes)                         |
| `pnpm typecheck`    | TypeScript for the root and every package                                                                                      |
| `pnpm format`       | Prettier, write                                                                                                                |
| `pnpm format:check` | Prettier, check only                                                                                                           |
| `pnpm test`         | all unit and integration tests, hermetic (`pnpm test:watch`, `pnpm test:coverage`)                                             |
| `pnpm test:pg`      | the integration tests again against `TEST_DATABASE_URL` (and `TEST_S3_ENDPOINT` when set)                                      |
| `pnpm test:e2e`     | Playwright: the `local-test` extension in headless Chromium against the lite stack and fixtures                                |
| `pnpm build`        | API and worker bundles, fixtures server bundle, extension `production` directory and ZIP, `local-test` package, artifact check |
| `pnpm db:generate`  | drizzle-kit: generate a migration from the schema                                                                              |
| `pnpm db:migrate`   | apply migrations to `DATABASE_URL`                                                                                             |
| `pnpm db:seed`      | seed demo data (refuses in production)                                                                                         |
| `pnpm check`        | `format:check`, `lint`, `typecheck` and `test` in that order                                                                   |
| `pnpm clean:dist`   | remove build output                                                                                                            |

While working on one package: `pnpm --filter @jaa/<name> typecheck`, `pnpm exec eslint <dir>`,
`pnpm exec vitest run --project <name>`.

Operator commands (boards, grants, kill switch) run through the API's CLI: `pnpm --filter @jaa/api cli <command>`.
See [docs/operators.md](docs/operators.md).

## Testing levels

| level          | command         | what it uses                                                                                                                         |
| -------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Hermetic       | `pnpm test`     | Vitest. PGlite for the database, an in-process S3 double, fixture servers on `127.0.0.1` with ephemeral ports. No Docker, no network |
| PostgreSQL     | `pnpm test:pg`  | the same integration tests against a real PostgreSQL 19 and, when `TEST_S3_ENDPOINT` is set, a real S3-compatible server             |
| End to end     | `pnpm test:e2e` | Playwright drives the side panel of the built `local-test` extension in headless Chromium against the lite stack and the fixtures    |
| Deploy scripts | see below       | scenario tests of the server scripts with fake `docker`, `git` and `curl`                                                            |

For `pnpm test:pg` with the local Compose services:

```
TEST_DATABASE_URL=postgres://jaa:jaa-local-dev-password@127.0.0.1:5432/jaa
TEST_S3_ENDPOINT=http://127.0.0.1:7070
TEST_S3_REGION=us-east-1
TEST_S3_ACCESS_KEY_ID=jaa-local-dev-access
TEST_S3_SECRET_ACCESS_KEY=jaa-local-dev-secret-key
```

Each test creates its own database on that server and drops it afterwards.

Deploy script and CI helper tests: `bash deploy/server/test/run-tests.sh` and `node --test scripts/ci-step.test.mjs`.

`pnpm test:pg` (`scripts/test-pg.mjs`) runs the `*.int.test.*` files of the `db`, `platform`, `core`, `api` and
`worker` projects; extra arguments go to Vitest (`pnpm test:pg -- apps/api/test/runs`). It refuses to start
without `TEST_DATABASE_URL` (the tests would silently use PGlite otherwise) and checks that the servers answer
first. The role needs `CREATEDB`.

`pnpm test:e2e` builds the `local-test` extension into `e2e/.extension/` and starts its own lite stack on
`127.0.0.1:8787` and `127.0.0.1:8790`, so both ports must be free. Install the browser once with
`pnpm --filter @jaa/e2e exec playwright install --no-shell chromium`.

CI runs all levels on every push (`.github/workflows/ci.yml`): `test` (hermetic), `test-pg` (PostgreSQL 19 and
versitygw as service containers), `e2e`, plus `static` (format, lint, types, shell scripts, deploy files),
`build`, `scan` (gitleaks over the whole history, `pnpm audit`) and `image`.

## Build outputs

`pnpm build` writes:

| output                                                                      | what it is                                          |
| --------------------------------------------------------------------------- | --------------------------------------------------- |
| `apps/api/dist/main.mjs`, `apps/api/dist/cli.mjs`                           | API server bundle and the CLI bundle                |
| `apps/worker/dist/main.mjs`, `apps/worker/dist/cv-child.mjs`                | worker bundle and the isolated CV parser child      |
| `fixtures/dist/server.mjs`                                                  | fixtures server bundle (staging and local use only) |
| `apps/extension/dist/production/`                                           | loadable production extension directory             |
| `apps/extension/release/job-application-assistant-production-<version>.zip` | **the Chrome Web Store ZIP** (version 0.1.0 today)  |
| `apps/extension/dist/local-test/`                                           | loadable local test extension directory             |
| `apps/extension/release/job-application-assistant-local-test-<version>.zip` | the local test package                              |

The plain `pnpm build` production package points at the placeholder API origin in
`apps/extension/release.config.json` and prints a warning. It is for inspection, not for upload. A package for
the store is built with the real origin, and the build refuses the placeholder:

```sh
# bash
JAA_PRODUCTION_API_ORIGIN=https://<your-domain> pnpm --filter @jaa/extension build:release
# PowerShell
$env:JAA_PRODUCTION_API_ORIGIN = 'https://<your-domain>'; pnpm --filter @jaa/extension build:release
```

Every extension build ends with `apps/extension/scripts/verify-artifact.ts`, which fails the build when the
manifest asks for more than `identity`, `sidePanel`, `storage` and the API host, or when a production file
contains a loopback address, the demo sign-in or a fixture identifier.

The staging extension is built with `JAA_STAGING_API_ORIGIN=https://<staging-host> pnpm --filter @jaa/extension build:staging`.

## Production

The production server runs `APP_ENV=production` (for example at `https://<ip-with-dashes>.sslip.io`):

- **Sign-in is Google only.** The demo accounts, the mock OpenID provider and the access code do not exist in
  production; configuration refuses them. The Google OAuth consent screen is in testing mode, so every user's
  Google account must be added as a **test user** in Google Cloud before that user can sign in.
- **No fixture providers.** The sample employer and the fixture feeds are not available, the `fixtures` service
  is not started and the seed command refuses to run. Jobs come only from real Greenhouse, Lever and Ashby
  boards that an operator added after confirming allowed use ([docs/operators.md](docs/operators.md)).
  Automatic submission has no real provider, so applications are made by manual hand-off.
- **The extension is the self-hosted production build** with the fixed id `kdambiaeipboakeknfnhhgfedgamddje`
  (from the public key in `apps/extension/keys/production.json`), which the server's `ALLOWED_EXTENSION_IDS`
  holds. Build it with the server's origin:

  ```sh
  JAA_PRODUCTION_API_ORIGIN=https://<host> pnpm --filter @jaa/extension exec tsx scripts/build.ts production --release --self-hosted
  ```

  and give users the ZIP from `apps/extension/release/`. They unzip it and use **Load unpacked** in
  `chrome://extensions` (Developer mode); the id shown must match.

Server operation (deploys, rollbacks, backups) is in [docs/deployment.md](docs/deployment.md); the release
steps and OAuth details are in [docs/release-runbook.md](docs/release-runbook.md).

## Documentation

- [docs/architecture.md](docs/architecture.md): packages, request path, data model, sign-in, CV pipeline, discovery, state machine, auto-apply
- [docs/release-runbook.md](docs/release-runbook.md): environments, extension ids and OAuth redirects, release, rollback, kill switch, alerts
- [docs/deployment.md](docs/deployment.md): server design, bootstrap, automatic and manual deploys, backups, disk, retention
- [docs/operators.md](docs/operators.md): employer boards, grants, kill switches, seeding
- [docs/security.md](docs/security.md): trust boundaries, threat notes, what is never done on the four portals
- [docs/privacy-notice-template.md](docs/privacy-notice-template.md): privacy notice template for the operator to complete
- [docs/chrome-web-store.md](docs/chrome-web-store.md): listing fields, permission justifications, reviewer sign-in path
- [docs/capability-matrix.md](docs/capability-matrix.md): every feature with its verification status

Regional legal review, the operator's real settings (domain, Google OAuth client, store listing, privacy
contact) and any employer or provider permission are inputs from outside this repository.
