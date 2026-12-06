# Operator guide

How to add employer boards, record grants, use the kill switches and seed demo data.

Operator actions are CLI commands of the API, not HTTP endpoints.

| where             | how to run a command                                   |
| ----------------- | ------------------------------------------------------ |
| Developer machine | `pnpm --filter @jaa/api cli <command>`                 |
| Server            | `sudo /opt/jaa/bin/jaa-compose run --rm cli <command>` |

> **Planned in this build:** when this was written only `migrate` was implemented. `seed`, `boards:sync`,
> `grants:add`, `grants:revoke` and `kill-switch:set` are registered in `apps/api/src/cli/commands.ts` and
> answer "not implemented". The names and arguments below are the registered ones.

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
   `/opt/jaa/config/boards.json`, which the containers see as `/config/boards.json`).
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

3. Point the server at the file: `OPERATOR_BOARDS_FILE=./config/boards.json` locally, or
   `OPERATOR_BOARDS_FILE=/config/boards.json` in `/opt/jaa/.env` followed by
   `sudo /opt/jaa/bin/jaa-deploy --reapply`.
4. Load it into the database: `boards:sync`.
5. Check the result in the panel: Find Jobs → source list shows the board with its coverage (fresh, stale,
   failed, never), the last update and any error.

To stop reading a board, set `enabled` to `false` and run `boards:sync` again. Its postings expire after the
grace window; applications that refer to them keep their history.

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

Record a grant:

```
grants:add --provider <id> --tenant <tenant> --capability <capability> [--expires <iso date>]
```

Revoke a grant:

```
grants:revoke --provider <id> --tenant <tenant> --capability <capability>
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

Release with `kill-switch:set <scope> off`. While a switch is engaged the API answers `kill_switch_engaged`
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
