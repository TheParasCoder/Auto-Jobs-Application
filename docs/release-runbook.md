# Release runbook

Concise steps for releasing the backend and the extension. Server details are in
[deployment.md](deployment.md).

Current state: the server runs with `APP_ENV=production` and Google sign-in. The extension is distributed as
the **self-hosted production build** (loaded unpacked, fixed id `kdambiaeipboakeknfnhhgfedgamddje`), not
through the Chrome Web Store: nothing has been submitted to or approved by the store. The Google OAuth consent
screen is in testing mode, so only the Google accounts added as **test users** in Google Cloud can sign in.
The OAuth client, its secret and the list of test users live in Google Cloud and in the server's
`/opt/jaa/.env`, never in this repository.

## Environments

| environment | `APP_ENV`     | where                     | sign-in                                              | providers                                       |
| ----------- | ------------- | ------------------------- | ---------------------------------------------------- | ----------------------------------------------- |
| Local       | `development` | developer machine         | demo accounts; Google through the mock OIDC in tests | fixture feeds and the sample employer           |
| Test        | `test`        | Vitest, Playwright, CI    | demo accounts, mock OIDC                             | fixtures on `127.0.0.1`                         |
| Staging     | `staging`     | the server, HTTPS         | demo accounts behind an access code; Google optional | fixtures; submissions only to fixture providers |
| Production  | `production`  | the server, HTTPS, domain | Google only                                          | operator-approved boards; no fixtures           |

Production fails closed. The API and worker exit at start-up when `PUBLIC_API_ORIGIN` is not HTTPS on a real
host name, the database is not PostgreSQL, storage is not S3, Google credentials are missing, demo sign-in is
on, `OIDC_ISSUER_OVERRIDE`, `FIXTURES_BASE_URL` or `SAMPLE_EMPLOYER_API_KEY` is set, or
`ALLOWED_EXTENSION_IDS` is empty or malformed.

## Extension ids and OAuth redirects

Each build has its own extension id. The API accepts only the ids in `ALLOWED_EXTENSION_IDS`; each id becomes
one allowed origin and one allowed sign-in redirect.

| build                              | extension id                                                  | where the id comes from                                                       | API origin of the build             |
| ---------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------- |
| `local-test`                       | `ipngbpodffdgeojggndeniocjnnmohdg`                            | public key in `apps/extension/keys/local-test.json`                           | `http://127.0.0.1:8787`             |
| `staging`                          | `gapckhedogopjbijepcnkcofcoldlehi`                            | public key in `apps/extension/keys/staging.json`                              | `JAA_STAGING_API_ORIGIN` (HTTPS)    |
| `production`, self-hosted (in use) | `kdambiaeipboakeknfnhhgfedgamddje`                            | public key in `apps/extension/keys/production.json`, added by `--self-hosted` | `JAA_PRODUCTION_API_ORIGIN` (HTTPS) |
| `production`, Chrome Web Store     | `<production-extension-id>`, assigned by the Chrome Web Store | the store item; the manifest has no `key`                                     | `JAA_PRODUCTION_API_ORIGIN` (HTTPS) |

The key files hold public keys only. The matching private keys are not in the repository and are not needed:
the local-test, staging and self-hosted production builds are loaded unpacked (Chrome derives the id from the
manifest `key`), and the store signs its own package.

Exact URIs per build:

| build                     | allowed origin (`Origin` header)                      | extension redirect (allowlisted by the API)                     | Google "Authorized redirect URI" (registered in Google Cloud) |
| ------------------------- | ----------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------- |
| `local-test`              | `chrome-extension://ipngbpodffdgeojggndeniocjnnmohdg` | `https://ipngbpodffdgeojggndeniocjnnmohdg.chromiumapp.org/auth` | none (demo sign-in; tests use the mock OIDC)                  |
| `staging`                 | `chrome-extension://gapckhedogopjbijepcnkcofcoldlehi` | `https://gapckhedogopjbijepcnkcofcoldlehi.chromiumapp.org/auth` | `https://<staging-host>/v1/auth/google/callback`              |
| `production`, self-hosted | `chrome-extension://kdambiaeipboakeknfnhhgfedgamddje` | `https://kdambiaeipboakeknfnhhgfedgamddje.chromiumapp.org/auth` | `https://<your-domain>/v1/auth/google/callback`               |
| `production`, store       | `chrome-extension://<production-extension-id>`        | `https://<production-extension-id>.chromiumapp.org/auth`        | `https://<your-domain>/v1/auth/google/callback`               |

Notes:

- The Google OAuth client is of type **Web application**. Only the backend callback is registered with Google.
  The `chromiumapp.org` address is never registered with Google: it is the second leg, from our backend to the
  extension, and it is allowlisted by the API through `ALLOWED_EXTENSION_IDS`.
- The redirect is what `chrome.identity.getRedirectURL('auth')` returns. The API compares it exactly.
- Use a separate Google OAuth client for staging and for production.
- Do not put the local-test or staging id into the production `ALLOWED_EXTENSION_IDS`.
- The self-hosted production id is fixed, so the production server's `ALLOWED_EXTENSION_IDS` holds
  `kdambiaeipboakeknfnhhgfedgamddje`. A store id is known only after the first upload to the Chrome Web Store
  (a draft item is enough); add it next to the self-hosted id before testing the store build.
- While the consent screen is in testing mode, a Google account that is not a test user gets Google's
  "access blocked" page. Add each user under Google Cloud → APIs & Services → OAuth consent screen → Test users
  (100 at most). Publishing the consent screen is a separate decision with Google's own review.

## Release steps

### Backend

1. Merge to `main`. CI (`.github/workflows/ci.yml`) runs `static`, `test`, `test-pg`, `e2e`, `build`, `scan` and
   `image`.
2. When all are green, `promote` fast-forwards the `production` branch to the commit and the image
   `ghcr.io/<owner>/<repo>/app:<sha>` is on GHCR.
3. Within about a minute the server deploys it: pull, migrate, switch, health check, automatic rollback on
   failure.
4. Check: `sudo /opt/jaa/bin/jaa-deploy --status`, and `curl -fsS https://<host>/readyz` must report the new
   commit.

Rules:

- Migrations must work with the previous release still running (expand first, contract in a later release).
- `ALLOWED_EXTENSION_IDS` must hold the id of the extension build used with that server (staging:
  `gapckhedogopjbijepcnkcofcoldlehi`; production: `kdambiaeipboakeknfnhhgfedgamddje`) before the first deploy,
  or the API does not start.
- Keep CodeQL "default setup" switched off in the repository settings: `security.yml` runs CodeQL itself, and
  default setup disables that workflow.
- A new advisory in a production dependency fails the `scan` job and blocks promotion until it is fixed.

### Extension, self-hosted (the build in use)

1. Set the version in `apps/extension/package.json`.
2. Build with the production API origin (the build refuses the placeholder origin):

   ```sh
   JAA_PRODUCTION_API_ORIGIN=https://<your-domain> pnpm --filter @jaa/extension exec tsx scripts/build.ts production --release --self-hosted
   ```

   (`pnpm --filter @jaa/extension build:self-hosted` is the same command.) The manifest then carries the public
   key of `apps/extension/keys/production.json`, so the id is `kdambiaeipboakeknfnhhgfedgamddje` on every
   machine. Outputs: `apps/extension/dist/production/` and the ZIP in `apps/extension/release/`.

3. The artifact check runs as for the store build (see below) and must pass.
4. Give the ZIP to the users. Each user unzips it into a folder that stays in place, opens
   `chrome://extensions`, switches on **Developer mode**, clicks **Load unpacked** and chooses the folder.
   The id shown must be `kdambiaeipboakeknfnhhgfedgamddje`. An update is the same: replace the folder's
   contents and click the reload button on the extension card.
5. Each user's Google account must be a test user of the OAuth consent screen (see above).

### Extension, Chrome Web Store (not done yet)

1. Set the version in `apps/extension/package.json`.
2. Build the store package with the real API origin. The build refuses the placeholder origin.

   ```sh
   JAA_PRODUCTION_API_ORIGIN=https://<your-domain> pnpm --filter @jaa/extension build:release
   ```

3. Outputs: the directory `apps/extension/dist/production/` and the ZIP
   `apps/extension/release/job-application-assistant-production-<version>.zip`.
4. The build runs the artifact check. It must pass: permissions are exactly `identity`, `sidePanel`, `storage`;
   the only host permission is the API origin; no loopback address, demo sign-in, fixture identifier or remote
   script is in any file.
5. Upload the ZIP in the Chrome Web Store developer dashboard. Listing text and justifications are in
   [chrome-web-store.md](chrome-web-store.md).
6. After the first upload, copy the item id into `ALLOWED_EXTENSION_IDS` on the production server and run
   `sudo /opt/jaa/bin/jaa-deploy --reapply`.

The ZIP produced by a plain `pnpm build` points at a placeholder origin. Do not upload it.

Staging extension: `JAA_STAGING_API_ORIGIN=https://<staging-host> pnpm --filter @jaa/extension build:staging`,
then Load unpacked from `apps/extension/dist/staging`.

## Validating the signed-in release artifact

Do this with the exact ZIP that will be uploaded, against the production API, before submitting for review.
It needs real Google credentials, so it is a manual test.

1. Unzip the release ZIP into an empty directory and load that directory with **Load unpacked**. An unpacked
   production build has no `key`, so Chrome derives a temporary id from the directory path. Add that temporary
   id to `ALLOWED_EXTENSION_IDS` for the duration of the test, or test the item installed from the store
   (trusted testers or unlisted), which has the real id.
2. On `chrome://extensions` open the details. Check the permissions shown: no site access other than the API
   host.
3. Open the side panel. The Sign In screen shows **Continue with Google** only. There is no demo account option.
4. Sign in with a real Google account. Expected: Google's account chooser, then the panel shows the signed-in
   state. Cancel once on purpose: the panel says the sign-in was cancelled.
5. In the panel's developer tools check: no tokens in `localStorage` or `chrome.storage.local`; tokens only in
   `chrome.storage.session`; the Network tab shows requests to the API origin only; the Console shows no CSP
   errors.
6. Restart the browser. The panel asks for sign-in again.
7. Upload a CV, wait for the parse result, run a search, open Account and use **Sign out**. A request with the
   old token must fail.
8. From a second machine call `GET https://<your-domain>/v1/auth/dev/start`. Expected: 404. Call
   `GET https://<your-domain>/fixtures/`. Expected: 404.
9. Remove the temporary id from `ALLOWED_EXTENSION_IDS` and run `--reapply`.

Record the date, the ZIP's SHA-256 and the result. This test and the store review are the two checks this
repository cannot run by itself.

## Rollback

| what            | how                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend         | `sudo /opt/jaa/bin/jaa-deploy --sha <previous sha> --no-migrate`. Automatic deploys are held until `production` moves or `--resume` is run |
| A bad commit    | revert it on `main`; CI promotes the revert and the server deploys it                                                                      |
| Database        | forward-only. Fix with a new migration. Restore from a dump only for data loss (see [deployment.md](deployment.md))                        |
| Extension       | the Chrome Web Store has no instant rollback. Upload the previous code with a higher version number, or unpublish the item                 |
| Stop writes now | the kill switch below. It works without a deploy of new code                                                                               |

`previous-sha` in `/opt/jaa/state/` holds the commit that ran before the current one.

## Kill switch

Three levels, all enforced on the server by the same policy that the API and the worker use. The worker
re-checks immediately before every outbound write, so a queued submission is stopped too.

| level                                 | how                                                                                             | effect                                                                |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| All outbound writes, by configuration | set `WRITES_KILL_SWITCH=true` in `/opt/jaa/.env`, then `sudo /opt/jaa/bin/jaa-deploy --reapply` | every submission and profile write is refused (`kill_switch_engaged`) |
| All outbound writes, by database      | `sudo /opt/jaa/bin/jaa-compose run --rm cli kill-switch:set global on`                          | same, without a restart                                               |
| One provider                          | `sudo /opt/jaa/bin/jaa-compose run --rm cli kill-switch:set provider:<id> on`                   | writes to that provider are refused                                   |
| Submissions as a feature              | `SUBMISSIONS_ENABLED=false` (the default on the server), then `--reapply`                       | no automatic submission is prepared or sent                           |

Release a database switch with `... kill-switch:set global off`. Items that were stopped go to Needs review with
the reason; nothing is retried by itself. The panel shows a banner while a switch is engaged.

Add `--reason "<why>"` when engaging a database switch. `sudo /opt/jaa/bin/jaa-compose run --rm cli --help`
lists every operator command; see [operators.md](operators.md).

## Alerts

No alerting service is wired up. These are the signals to watch and where they are; connect them to the
operator's own monitoring. Logs contain ids, counts, codes and durations only, never applicant data.

| signal                            | where                                                           | meaning and action                                                   |
| --------------------------------- | --------------------------------------------------------------- | -------------------------------------------------------------------- |
| `GET /readyz` not 200             | `https://<host>/readyz` from an external uptime check           | database or storage unreachable, or migrations not applied           |
| Deploy failed                     | `journalctl -u jaa-deploy -p err`; `/opt/jaa/state/failed-sha`  | the previous release is running; read the log, fix forward           |
| Backup failed                     | `journalctl -u jaa-backup -p err`                               | no dump was written that night                                       |
| Applications in `unknown_outcome` | count logged by the worker's maintenance sweep                  | a submission could not be confirmed; the candidate must reconcile it |
| Oldest queued job age             | logged by the maintenance sweep                                 | the worker is stuck or overloaded; check `jaa-compose logs worker`   |
| `refresh_reuse` audit events      | `audit_events`                                                  | a refresh token was used twice; the session was revoked              |
| Boards with consecutive failures  | `source_boards.consecutive_failures`, the Find Jobs source list | a provider is failing or a board was removed                         |
| Free disk below 1 GB              | `df -h /`                                                       | prune images or grow the disk                                        |
| Certificate renewal errors        | `sudo /opt/jaa/bin/jaa-compose logs caddy`                      | check DNS and ports 80 and 443                                       |
| CI `scan` job red                 | GitHub Actions                                                  | a secret or a vulnerable dependency; promotion is blocked            |

## External launch inputs

Not provided by this repository: a domain, a Google OAuth client and consent screen (the running server has
one, configured outside the repository), the Chrome Web Store developer account and listing, the completed
privacy notice and its contact, regional legal review (the template is not legal advice), written permission
for each real employer board, and any grant for a real provider.
