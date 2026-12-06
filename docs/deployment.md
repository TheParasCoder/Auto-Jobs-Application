# Deployment

How the backend runs on one small server and how a push to `main` reaches it. Placeholders: `<owner>/<repo>`
is the GitHub repository, `<site-address>` the host name Caddy serves, `<your-domain>` the production domain.
Real addresses, host names and secrets are never written into the repository; they live only in `/opt/jaa/.env`
on the server.

> Current state: one server runs this design with `APP_ENV=production` and Google sign-in, behind an
> `sslip.io` site address (see "Bootstrap"). Bootstrap, the systemd units, the deploy timer, image pulls,
> migrations and the health check have run there for real. The server scripts also pass their scenario tests
> with fake `docker`, `git` and `curl` (`bash deploy/server/test/run-tests.sh`), and CI builds and smoke-tests
> the image and runs `docker compose config` and `caddy validate` (`.github/scripts/validate-deploy-files.sh`).
> A restore from a dump has not been tested yet.

## Server design

The target is a 2 vCPU machine with about 1 GB of RAM and an 8 GB disk, running Ubuntu with Docker Engine and
Compose v2. A swap file (1.5 GB, `vm.swappiness=20`) is required. Inbound ports 22, 80 and 443 are open.

### Layout (`/opt/jaa`)

```
/opt/jaa/.env                      secrets and site settings (root, 0600); created once by bootstrap
/opt/jaa/deploy.env                what to deploy: JAA_REPO_URL, JAA_DEPLOY_REF, JAA_IMAGE, JAA_DEPLOY_MODE
/opt/jaa/src                       extract of the verified source tarball of the commit being deployed (not a git checkout)
/opt/jaa/state/                    deployed-sha, previous-sha, failed-sha, held-sha, attempts, last-deploy.json
/opt/jaa/bin/                      jaa-deploy, jaa-backup, jaa-compose
/opt/jaa/caddy/{data,config,etc}   certificates and the Caddyfile at a fixed mount path
/opt/jaa/caddy/site                the public website (deploy/site of the running release), mounted read-only
/opt/jaa/downloads/                the extension ZIP and its checksum, mounted read-only (publish-extension.sh)
/opt/jaa/config/                   operator files, mounted read-only at /config in the containers (boards.json)
/opt/jaa/data/postgres             database files
/opt/jaa/data/objects              CV objects
/opt/jaa/backups/                  nightly database dumps (7 kept)
```

### Services

One Compose project named `jaa` (`deploy/compose.prod.yml`). One application image runs with different commands.

| service       | image and command                           | memory limit | notes                                                                                   |
| ------------- | ------------------------------------------- | ------------ | --------------------------------------------------------------------------------------- |
| `caddy`       | `caddy:2.11.9-alpine`, ports 80 and 443     | 96 MB        | TLS, API paths to `api:8787`, the website and `/download/*`; staging also `/fixtures/*` |
| `api`         | app image, `node apps/api/dist/main.mjs`    | 288 MB       | published on `127.0.0.1:8787` for the health check only                                 |
| `worker`      | app image, `node apps/worker/dist/main.mjs` | 384 MB       | includes the CV parser child                                                            |
| `postgres`    | `postgres:19.0-alpine`                      | 256 MB       | data mounted at `/var/lib/postgresql`; never published                                  |
| `objectstore` | `versity/versitygw:v1.11.0`                 | 128 MB       | S3-compatible server on `/opt/jaa/data/objects`; never published                        |
| `fixtures`    | app image, `node fixtures/dist/server.mjs`  | 128 MB       | Compose profile `staging` only: the sample employer and the fixture feeds               |
| `cli`         | app image, `node apps/api/dist/cli.mjs`     | 192 MB       | Compose profile `ops`: one-off commands (migrate, seed, operator commands)              |

All services restart unless stopped. The application containers run as a non-root user with a read-only root
file system and all capabilities dropped. Caddy has no access log on purpose, because request lines can carry
sign-in codes. Caddy cuts request bodies at `JAA_MAX_BODY` (11 MB by default); raise it together with
`MAX_CV_BYTES`.

### Image

`deploy/Dockerfile` is multi-stage on Node 24: install with the lockfile, build the bundles, then a slim runtime
with production dependencies for the bundle externals only, the migrations, and a non-root user. PGlite is a
development and test engine and is not in the image. Image name: `ghcr.io/<owner>/<repo>/app:<commit sha>`
(lower case).

## Bootstrap

Run once on a fresh server, and again at any time to update the installed scripts and units. It never
overwrites an existing `/opt/jaa/.env` or `/opt/jaa/deploy.env`.

```sh
git clone --depth 1 https://github.com/<owner>/<repo> /tmp/jaa-src
# staging (the default): demo sign-in behind an access code, fixture providers
sudo bash /tmp/jaa-src/deploy/server/bootstrap.sh \
  --site-address <site-address> \
  --repo-url https://github.com/<owner>/<repo> \
  --extension-ids gapckhedogopjbijepcnkcofcoldlehi
# production: Google sign-in only, no fixtures; the id is the self-hosted production extension build
sudo bash /tmp/jaa-src/deploy/server/bootstrap.sh \
  --env production \
  --site-address <site-address> \
  --repo-url https://github.com/<owner>/<repo> \
  --extension-ids kdambiaeipboakeknfnhhgfedgamddje
```

A production `.env` is written without the demo sign-in and fixture keys. Add `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` to `/opt/jaa/.env` before the first deploy: production refuses to start without them.

| option                  | variable            | meaning                                                    |
| ----------------------- | ------------------- | ---------------------------------------------------------- |
| `--site-address <host>` | `JAA_SITE_ADDRESS`  | what Caddy serves; required the first time                 |
| `--repo-url <url>`      | `JAA_REPO_URL`      | public repository URL; required the first time             |
| `--ref <branch>`        | `JAA_DEPLOY_REF`    | branch to follow (default `production`)                    |
| `--image <repository>`  | `JAA_IMAGE`         | image without a tag (default `ghcr.io/<owner>/<repo>/app`) |
| `--env <name>`          | `JAA_ENV`           | `staging` (default) or `production`                        |
| `--mode <mode>`         | `JAA_DEPLOY_MODE`   | `pull` (default), `build` or `auto`                        |
| `--extension-ids <ids>` | `JAA_EXTENSION_IDS` | comma-separated extension ids allowed to call the API      |
| `--no-start`            |                     | install everything but do not enable the timers            |

What it does: installs missing tools, adds swap when there is none, installs Docker from Ubuntu's packages
unless Docker is already present, creates the directories, writes `.env` with fresh random secrets and
`deploy.env`, installs the three commands and the systemd units, and enables the timers.

Things to know:

- **`ALLOWED_EXTENSION_IDS` must be set before the first deploy.** The API refuses to start with an empty list,
  and the first deploy would be recorded as failed. Pass `--extension-ids` or edit `/opt/jaa/.env`.
- Secrets are not printed. In staging the demo sign-in access code is read with
  `sudo grep '^AUTH_DEV_ACCESS_CODE=' /opt/jaa/.env`.
- A site address that is a host name gets a certificate automatically. While there is no domain, a
  wildcard-DNS name of the form `<ip-with-dashes>.sslip.io` works. The repository contains no contact e-mail
  for ACME; an operator may add one on their own fork.
- After the first image push, **make the GHCR package `<repo>/app` public** (the server has no registry
  credentials and cannot pull a private package), and add a ruleset on the `production` branch that blocks
  force pushes and deletions.

## Automatic deploy flow

```
push to main ─► GitHub Actions (ci.yml): static, test, test-pg, e2e, build, scan, image
                    │ all green
                    ├─► push ghcr.io/<owner>/<repo>/app:<sha>
                    └─► fast-forward branch `production` to <sha>
server, every minute (jaa-deploy.timer) ─► git ls-remote <repo> refs/heads/production
                    └─► new sha ─► fetch source, pull image, migrate, switch, health check, roll back on failure
```

The server pulls; GitHub holds no server credentials and the server holds no GitHub credentials.

- `/opt/jaa/bin/jaa-deploy` takes a lock, reads `deploy.env`, resolves the branch, and exits when the commit
  equals `deployed-sha` or `failed-sha`. Otherwise it downloads the source tarball of that commit, verifies it,
  extracts it to `/opt/jaa/src`, and runs **that commit's own** `deploy/server/release.sh` under a time limit.
- `release.sh` validates the Compose file, checks free disk (prunes old images when below `JAA_MIN_FREE_MB`,
  600 by default), obtains the image (pull with retries; `build` builds on the machine; `auto` tries pull then
  build), runs the migrations as a one-off container of the new image, runs `docker compose up -d
--remove-orphans`, and polls `http://127.0.0.1:8787/readyz` for up to `JAA_HEALTH_TIMEOUT` seconds (180) until
  it reports the new commit. It also checks that the worker container is running and did not restart.
- Success: `deployed-sha` is written and images not used by the current or previous release are pruned.
- Failure: the previous image is started again, `failed-sha` is written and the run exits non-zero. A failed
  commit is not retried until the branch moves or `--resume` is used.
- In staging with `JAA_SEED_ON_DEPLOY=1` the demo seed runs after the migrations of every deploy. The seed
  refuses to run in production.

Migrations are forward-only and must stay compatible with the previous release (expand, then contract in a
later release), so an image rollback is always possible.

## Manual deploy and rollback

| task                                              | command                                                 |
| ------------------------------------------------- | ------------------------------------------------------- |
| What is deployed                                  | `sudo /opt/jaa/bin/jaa-deploy --status`                 |
| Deploy one commit now                             | `sudo /opt/jaa/bin/jaa-deploy --sha <40-character sha>` |
| Roll back                                         | `sudo /opt/jaa/bin/jaa-deploy --sha <older sha>`        |
| Deploy a commit without running migrations        | `sudo /opt/jaa/bin/jaa-deploy --sha <sha> --no-migrate` |
| Restart the deployed release after editing `.env` | `sudo /opt/jaa/bin/jaa-deploy --reapply`                |
| Forget the failed and the held commit             | `sudo /opt/jaa/bin/jaa-deploy --resume`                 |
| Pause automatic deploys                           | `sudo systemctl stop jaa-deploy.timer`                  |
| Start them again                                  | `sudo systemctl start jaa-deploy.timer`                 |
| Follow deploy logs                                | `journalctl -u jaa-deploy -f`                           |
| Deploy errors only                                | `journalctl -u jaa-deploy -p err`                       |
| Container logs                                    | `sudo /opt/jaa/bin/jaa-compose logs -f api`             |
| One-off CLI command                               | `sudo /opt/jaa/bin/jaa-compose run --rm cli <command>`  |

A manual `--sha` deploy writes `held-sha`: the timer does not redeploy the branch head until the branch moves
to a new commit or `--resume` is run. This keeps a rollback in place.

Rolling back the image does not roll back the database. Use `--no-migrate` when deploying an older commit so
its older migration set is not applied to a newer schema.

## Switching staging to production

A server bootstrapped without `--env` starts as `APP_ENV=staging`: demo sign-in behind an access code, fixture
providers on, Google sign-in off until credentials exist. The running server was switched to production this
way. To switch, edit `/opt/jaa/.env`:

1. Point a host name at the server (a domain, or `<ip-with-dashes>.sslip.io`). Set `JAA_SITE_ADDRESS=<host>`
   and `PUBLIC_API_ORIGIN=https://<host>`.
2. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` of a **Web application** OAuth client whose authorized
   redirect URI is `https://<host>/v1/auth/google/callback` (details in [release-runbook.md](release-runbook.md)).
   While the consent screen is in testing mode, add each user's Google account as a test user.
3. Set `ALLOWED_EXTENSION_IDS=kdambiaeipboakeknfnhhgfedgamddje`, the id of the self-hosted production
   extension build (add a Chrome Web Store id next to it once there is one).
4. Delete `AUTH_DEV_ENABLED`, `AUTH_DEV_ACCESS_CODE`, `FIXTURES_BASE_URL`, `SAMPLE_EMPLOYER_API_KEY` and
   `OIDC_ISSUER_OVERRIDE`.
5. Set `APP_ENV=production`.
6. Run `sudo /opt/jaa/bin/jaa-deploy --reapply`.
7. Build the extension for that origin and give it to the users (steps in
   [release-runbook.md](release-runbook.md)):
   `JAA_PRODUCTION_API_ORIGIN=https://<host> pnpm --filter @jaa/extension exec tsx scripts/build.ts production --release --self-hosted`
8. Add the real employer boards ([operators.md](operators.md#add-a-real-board-on-the-server)). Production does
   not read fixture boards or the sample employer (the sample employer adapter is not registered there, and fixture boards are refused), so a
   search finds nothing until at least one real board is enabled.

The API and the worker refuse to start if anything insecure is left. Read the reason with
`sudo /opt/jaa/bin/jaa-compose logs --tail 50 api`. In production the `fixtures` service is not started and
Caddy does not route `/fixtures/*`.

Staging data (demo accounts, fixture boards, fixture grants) remains in the database after the switch. Fixture
grants are refused by the policy in production, but a clean database is the better start for a real launch:
either start production on a fresh server or drop and recreate the database before step 6.

## Website and extension download

Caddy also serves a small static website about the extension, on the same site address as the API:

| path                           | served from                             | notes                                                                        |
| ------------------------------ | --------------------------------------- | ---------------------------------------------------------------------------- |
| `/v1/*`, `/healthz`, `/readyz` | `api:8787`                              | unchanged; the API's default CSP `default-src 'none'`                        |
| `/fixtures/*`                  | `fixtures:8790`                         | staging only                                                                 |
| `/download/*`                  | `/opt/jaa/downloads` (`/srv/downloads`) | ZIP files as attachments, cached 5 minutes, no directory listing             |
| everything else                | `/opt/jaa/caddy/site` (`/srv/site`)     | `index.html`, `install.html`, `privacy.html`; `/install` works too; 404 page |

The pages are plain HTML with one stylesheet (`site.css`), one small script (`site.js`) and WebP screenshots in
`img/`. Nothing is loaded from another host, so the site's Content-Security-Policy is strict:
`default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none';
base-uri 'none'; form-action 'none'`. There are no cookies, analytics or access logs. Pages are sent with
`Cache-Control: no-cache` (revalidated through ETag), the stylesheet, script and images with one hour.

**The website is part of every release.** `release.sh` copies `deploy/site` of the release into
`/opt/jaa/caddy/site` before `compose up`. The copy is made in place (the directory is a bind mount and must
stay the same directory) and files the release no longer has are removed. Caddy reads the files on each
request, so a website change needs no Caddy restart. To change the site, edit `deploy/site/` and deploy as
usual. The privacy page is `deploy/site/privacy.html`: it follows [privacy-notice-template.md](privacy-notice-template.md)
with generic operator wording; replace the operator details before launch.

**The extension ZIP is published separately**, because it is built on a workstation with the server's origin.
The "Add to Chrome" buttons link to `/download/job-application-assistant.zip`, a stable name, and then open the
install guide. Until a ZIP is published that link answers with the website's 404 page.

1. Build the self-hosted production extension for this server (`<host>` is `JAA_SITE_ADDRESS`):

   ```sh
   JAA_PRODUCTION_API_ORIGIN=https://<host> pnpm --filter @jaa/extension exec tsx scripts/build.ts production --release --self-hosted
   ```

2. Copy the ZIP to the server and publish it:

   ```sh
   scp apps/extension/release/job-application-assistant-production-<version>.zip <server>:/tmp/jaa-extension.zip
   ssh <server> 'sudo bash /opt/jaa/releases/$(cat /opt/jaa/state/deployed-sha)/server/publish-extension.sh /tmp/jaa-extension.zip && rm /tmp/jaa-extension.zip'
   ```

   `publish-extension.sh` checks that the file is a ZIP with `manifest.json` at its root (Manifest V3, no
   absolute or `..` entry names), then installs it atomically as `/opt/jaa/downloads/job-application-assistant.zip`
   with `job-application-assistant.zip.sha256` beside it. It prints the version and the checksum.

3. Check: `curl -sI https://<host>/download/job-application-assistant.zip` shows `200` and
   `Content-Disposition: attachment`; `https://<host>/` shows the website.

Users install the ZIP with Load unpacked (steps on `/install.html`). The extension id must stay
`kdambiaeipboakeknfnhhgfedgamddje` (the key in the manifest fixes it), which `ALLOWED_EXTENSION_IDS` holds.
While the Google OAuth consent screen is in testing mode, every user's Google account must be added as a test
user first, otherwise Google answers "Access blocked"; the install guide tells users to ask the operator.

Rolling back a release does not roll back the website copy or the published ZIP. The first deploy that
contains this change needs nothing extra: the Compose file mounts both directories and `release.sh` creates
them.

## Backups and restore

`jaa-backup.timer` runs `/opt/jaa/bin/jaa-backup` every night at 02:30 UTC: `pg_dump | gzip` to
`/opt/jaa/backups/jaa-<UTC time>.sql.gz`, mode 0600. The newest 7 files are kept (`JAA_BACKUP_KEEP`).

Limits of this backup, to be decided on by the operator:

- It covers the database only. **CV files under `/opt/jaa/data/objects` are not backed up.** Copy them with a
  tool that keeps extended attributes, for example `sudo tar --xattrs -czf objects.tar.gz -C /opt/jaa/data objects`.
- The dumps are on the same disk as the database. Copy them to another machine or bucket for real protection.
- The restore has not been tested on the server. Test it before relying on it.
- A deleted account is still present in older dumps for up to 7 days. The privacy notice must say so.

Run a backup by hand: `sudo systemctl start jaa-backup.service`.

Restore into the running database:

```sh
sudo systemctl stop jaa-deploy.timer
sudo /opt/jaa/bin/jaa-compose stop api worker
gunzip -c /opt/jaa/backups/jaa-<UTC time>.sql.gz | sudo docker exec -i <postgres container> psql -U jaa -d jaa
sudo /opt/jaa/bin/jaa-deploy --reapply
sudo systemctl start jaa-deploy.timer
```

The dump is plain SQL without `--clean`. Restore it into an empty database: drop and recreate the `jaa` database
first, or restore on a fresh server after bootstrap and before the first deploy. Find the container with
`sudo docker ps --filter label=com.docker.compose.service=postgres`.

## Growing the disk

The 8 GB disk is the tightest resource. Check it with `df -h /` and `sudo docker system df`.

1. Free space first: `sudo docker image prune -a` removes images that no container uses. The release script
   already prunes images other than the current and previous release.
2. To grow an EBS volume: enlarge the volume in the AWS console, then on the server:

   ```sh
   lsblk
   sudo growpart /dev/<disk> <partition number>
   sudo resize2fs /dev/<partition>
   df -h /
   ```

   The device names come from `lsblk`. No restart is needed.

3. With more disk, `JAA_MIN_FREE_MB` in `/opt/jaa/deploy.env` can be raised to 1024.

The public address of the server is not fixed unless an Elastic IP is attached. An `sslip.io` site address
contains the IP, so a changed IP means a new site address, a new `PUBLIC_API_ORIGIN` and a rebuilt staging
extension.

## Retention

Enforced by the worker's `maintenance.sweep` job. Defaults, each configurable through the `RETENTION_*_DAYS`
keys listed in `.env.example`:

| data                                           | kept for                                             |
| ---------------------------------------------- | ---------------------------------------------------- |
| finished or abandoned sign-in transactions     | 1 day                                                |
| expired or revoked sessions and refresh tokens | 30 days                                              |
| idempotency keys                               | 2 days                                               |
| finished queue jobs                            | 14 days                                              |
| search runs and results                        | 30 days                                              |
| superseded application drafts                  | 180 days                                             |
| expired job postings                           | 90 days (never while an application refers to them)  |
| audit events                                   | 365 days                                             |
| original CV files                              | until the candidate deletes the CV or the account    |
| database dumps                                 | 7 nightly files                                      |
| container logs                                 | Docker `local` driver, 10 MB × 3 files per container |
| images on GHCR                                 | newest 20 tags (weekly `ghcr-cleanup` workflow)      |

Deleting a CV or an account queues a `storage.purge` job that removes the objects from storage.
