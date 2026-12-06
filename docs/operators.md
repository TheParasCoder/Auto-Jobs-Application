# Operator guide

How to add employer boards, record grants, use the kill switches and seed demo data.

Operator actions are CLI commands of the API, not HTTP endpoints.

| where             | how to run a command                                   |
| ----------------- | ------------------------------------------------------ |
| Developer machine | `pnpm --filter @jaa/api cli <command>`                 |
| Server            | `sudo /opt/jaa/bin/jaa-compose run --rm cli <command>` |

The commands are `migrate`, `seed`, `boards:sync`, `grants:add`, `grants:revoke`, `grants:list` and
`kill-switch:set` (`apps/api/src/cli/commands.ts`, `apps/api/src/cli/ops.ts`). `--help` lists them with their
arguments. Every change is recorded in the audit log with the operator's name: pass `--by <name>`, or set
`JAA_OPERATOR=<name>` for the shell (`cli` is recorded otherwise).

## Employer boards

A board is one employer's public job listing at Greenhouse, Lever or Ashby. The product reads only boards that
an operator approved. It uses the documented public listing endpoints of those providers and never fetches an
arbitrary URL.

The repository ships no real board. `config/boards.example.json` shows the format with placeholders.

### Confirm allowed use first

Before a board is enabled, check that reading it is permitted:

1. The provider's terms for its public listing API allow this use.
2. The employer permits its listing to be read and shown by this product. Written confirmation from the
   employer is the safest basis.
3. Record the date of the confirmation and where the evidence is kept (ticket, e-mail reference).

A board without a confirmation date must stay disabled. The loader refuses `enabled: true` when
`allowedUse.confirmedAt` is null, and the worker checks "enabled and allowed use confirmed" again before every
refresh.

### Add a board

1. Copy the example: `config/boards.example.json` → `config/boards.json` (on the server:
   `/opt/jaa/config/boards.json`, which the containers see as `/config/boards.json`). The file lists every
   operator board: `{ "boards": [ ... ] }`, plus an optional `_comment`. Unknown keys are refused.
2. Add an entry:

   ```json
   {
     "provider": "greenhouse",
     "tenant": "<board token>",
     "companyName": "<employer name>",
     "region": null,
     "enabled": true,
     "allowedUse": {
       "confirmedAt": "<ISO-8601 UTC time of the confirmation>",
       "note": "<who confirmed it and where the evidence is kept>"
     },
     "refreshIntervalSeconds": 21600
   }
   ```

   | field                    | value                                                                       |
   | ------------------------ | --------------------------------------------------------------------------- |
   | `provider`               | `greenhouse`, `lever` or `ashby`                                            |
   | `tenant`                 | the Greenhouse board token, the Lever site name or the Ashby job-board name |
   | `region`                 | Lever only: `us` or `eu`; otherwise `null`                                  |
   | `enabled`                | `true` only with a confirmation date                                        |
   | `refreshIntervalSeconds` | at least 3600; the default is 21600 (six hours)                             |

   The `tenant` is the name in the provider's public board address: `boards.greenhouse.io/<tenant>` (or
   `job-boards.greenhouse.io/<tenant>`), `jobs.lever.co/<tenant>` (`jobs.eu.lever.co/<tenant>` for region
   `eu`), `jobs.ashbyhq.com/<tenant>`. Only letters, digits, `.`, `_` and `-` are accepted.

3. Load it into the database with `boards:sync`, giving the path or setting `OPERATOR_BOARDS_FILE`. Locally:
   `pnpm --filter @jaa/api cli boards:sync ./config/boards.json --by <your name>`.
4. Check the result in the panel: Find Jobs → source list shows the board with its coverage (fresh, stale,
   failed, never), the last update and any error.

`boards:sync` makes the database match the file in one transaction: listed boards are created or updated,
operator boards that are no longer listed are disabled (never deleted), and the built-in fixture boards are not
touched. A board that becomes enabled gets a refresh job at once; after that the worker refreshes it every
`refreshIntervalSeconds`. The command prints how many boards were created, updated, unchanged and disabled. When
the file is invalid it changes nothing and prints every problem with its place in the file, for example
`boards.0.allowedUse.confirmedAt: A board without a confirmation date must stay disabled.`

To stop reading a board, set `enabled` to `false` (or remove the entry) and run `boards:sync` again. Its
postings expire after the grace window; applications that refer to them keep their history.

### Add a real board on the server

The server runs with `APP_ENV=production`: no fixture provider and no fixture board exists there, so the boards
in this file are the only source of jobs. Confirm allowed use for each board first (see above). Then, on the
server:

```sh
# 1. Create or edit the file. /opt/jaa/config is mounted read-only at /config in the containers, which run as
#    uid 1000: the file must be readable by them (mode 644 is enough; it holds no secret).
sudo nano /opt/jaa/config/boards.json
sudo chmod 644 /opt/jaa/config/boards.json

# 2. Load it. The path is the one inside the container.
sudo /opt/jaa/bin/jaa-compose run --rm cli boards:sync /config/boards.json --by <your name>
```

Instead of passing the path every time, put `OPERATOR_BOARDS_FILE=/config/boards.json` into `/opt/jaa/.env`;
then `sudo /opt/jaa/bin/jaa-compose run --rm cli boards:sync` is enough. Only the CLI reads that key, so no
`--reapply` is needed for it.

A minimal file with one Greenhouse board:

```json
{
  "boards": [
    {
      "provider": "greenhouse",
      "tenant": "<board token>",
      "companyName": "<employer name>",
      "region": null,
      "enabled": true,
      "allowedUse": {
        "confirmedAt": "2026-12-01T09:00:00Z",
        "note": "<who confirmed it, on what basis, and where the evidence is kept>"
      },
      "refreshIntervalSeconds": 21600
    }
  ]
}
```

Then watch the first refresh: `sudo /opt/jaa/bin/jaa-compose logs --tail 50 worker` shows the `feed.refresh`
job, and Find Jobs lists the board as a source. A board that keeps failing (wrong token, board removed by the
employer) shows its error in the source list and counts up `source_boards.consecutive_failures`; fix the entry
and sync again.

Keep the server's `boards.json` out of the repository (it names real employers and evidence references); keep
a copy with the evidence instead.

The discovery adapters are read-only. A board entry does not allow any submission.

## Grants

A grant allows one capability for one provider and one tenant in one environment. Capabilities are `discover`,
`readQuestions`, `profileWrite`, `submit` and `reconcile`. A grant has a scope, an optional expiry and can be
revoked. Without a matching, unexpired, unrevoked grant the API does not prepare the action and the worker does
not send it.

Rules built into the policy:

- Greenhouse, Lever and Ashby adapters implement `discover` only. They need no database grant, only an enabled
  board with confirmed allowed use. A `submit` grant for them has no effect because the bundled code cannot
  submit there.
- The sample employer (`sample_employer`, tenant `acme-demo`) is the only provider with `readQuestions`, `submit`
  and `reconcile`. Its grants are fixture grants. Fixture grants and the sample employer are refused in
  production.
- No adapter implements `profileWrite`.
- All production submission and profile grants are off initially. Production contains no grant unless an
  operator records one.

Before recording a grant for a real provider, all of these must exist: credentials for that provider, written
permission from the employer or platform for that specific action, the provider's documented contract
(including its acceptance signal and whether it supports idempotency and status lookup), and an adapter for it
in the bundled code, released through review. This repository contains none of these for any real provider.

Record a grant (`--evidence` and `--by` are required):

```
grants:add --provider <id> --tenant <tenant> --capability <capability> --evidence <reference> --by <operator>
           [--expires <iso date>] [--max-per-run <n>] [--max-per-day <n>] [--note <text>] [--fixture]
```

Revoke a grant:

```
grants:revoke --provider <id> --tenant <tenant> --capability <capability> [--by <operator>]
```

List the grants of this environment (tab-separated: environment, provider, tenant, capability, live / expired /
revoked, fixture, expiry, granted by, evidence):

```
grants:list [--provider <id>] [--tenant <tenant>] [--include-revoked] [--all-environments]
```

A revoked grant takes effect at once: queued submissions for that tenant move to Needs review with
`grant_revoked` when the worker re-checks before sending. Keep the evidence reference for every grant (who
granted it and where the written permission is).

The panel's policy view (`GET /v1/policy`) shows what is currently allowed per provider and tenant, with the
reason when something is not.

## Kill switches

| switch                             | how                                                         | scope                                               |
| ---------------------------------- | ----------------------------------------------------------- | --------------------------------------------------- |
| `WRITES_KILL_SWITCH=true`          | environment; restart (`jaa-deploy --reapply` on the server) | every outbound write                                |
| `kill-switch:set global on`        | CLI; stored in the database, no restart                     | every outbound write                                |
| `kill-switch:set provider:<id> on` | CLI; stored in the database, no restart                     | writes to one provider; also stops its feed refresh |
| `SUBMISSIONS_ENABLED=false`        | environment; restart                                        | automatic submission as a feature                   |

Add `--reason <text>` when engaging a switch; it is shown with the switch and kept in the audit log. Release
with `kill-switch:set <scope> off`. While a switch is engaged the API answers `kill_switch_engaged`
for the affected actions and the panel shows a banner. Reading, searching, manual hand-off and tracking keep
working.

Use the global switch when a submission problem is suspected and the cause is not known yet. Stopped items go
to Needs review; nothing is sent later without the candidate starting a new run.

## Seeding

```sh
pnpm db:migrate
pnpm db:seed
```

On the server: `sudo /opt/jaa/bin/jaa-compose run --rm cli seed`. In staging the release script runs the seed
after every deploy when `JAA_SEED_ON_DEPLOY=1`.

The seed creates:

- two demo accounts for the demo sign-in, Asha Verma (`demo-candidate-1`) and Rohan Mehta (`demo-candidate-2`),
  both invented, issuer `https://dev-auth.jaa.invalid`;
- five fixture boards served by the fixtures server: Greenhouse `acmenetworks`, Lever `globexsystems`, Ashby
  `initech`, Ashby `globex`, and Lever `umbrella-offline`, which always fails;
- the sample employer board (`sample_employer`, `acme-demo`) and its four fixture grants (`discover`,
  `readQuestions`, `submit`, `reconcile`) for the current environment;
- kill switches off.

It creates no candidate profile: the demo starts with the CV upload. It is safe to repeat. It refuses to run
when `APP_ENV=production`.

The fixtures need `FIXTURES_BASE_URL` (locally `http://127.0.0.1:8790`) and `SAMPLE_EMPLOYER_API_KEY` (16
characters or more, equal on the API, the worker and the fixtures server). Both keys must be unset in production.

## Demo sign-in in staging

Staging can offer the demo accounts behind an access code (`AUTH_DEV_ACCESS_CODE`, 16 characters or more).
Read it with `sudo grep '^AUTH_DEV_ACCESS_CODE=' /opt/jaa/.env` and give it to testers out of band. Change the
value and run `sudo /opt/jaa/bin/jaa-deploy --reapply` to lock earlier testers out.

## What an operator must not do

- Enable a board without a recorded confirmation of allowed use.
- Record a grant without written permission for that action.
- Put real addresses, host names, keys or access codes into the repository.
- Copy staging values (`AUTH_DEV_*`, `FIXTURES_BASE_URL`, `SAMPLE_EMPLOYER_API_KEY`) into production. The server
  refuses to start with them.
