# Security notes

Trust boundaries, the threats considered and how the design answers them. The status of each control (tested,
planned) is in [capability-matrix.md](capability-matrix.md). This is an engineering description, not an audit.

## Trust boundaries

```
 candidate's browser                         server                                   outside
┌────────────────────┐   HTTPS, bearer    ┌───────────────┐   fixed host allowlist   ┌─────────────────────────────┐
│ side panel (React) │ ─────────────────► │ Caddy ► API   │ ───────────────────────► │ Google OIDC                 │
│ service worker     │                    │   │           │                          │ Greenhouse / Lever / Ashby  │
└────────────────────┘                    │   ▼           │                          │   public listing APIs       │
        │ click                           │ PostgreSQL    │                          │ granted provider (here: the │
        ▼                                 │ object storage│                          │   owned sample employer)    │
 a new tab on a portal or                 │   ▲           │                          └─────────────────────────────┘
 employer site (no access                 │ worker ─► CV parser child (no credentials)
 from the extension)                      └───────────────┘
```

| boundary                          | what is untrusted                           | controls                                                                                                                                                                                                       |
| --------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Extension → API                   | every request                               | `Origin` must be an allowed `chrome-extension://<id>`; in staging and production every non-GET `/v1` request must carry one; bearer session; Zod validation with strict objects; size caps; rate limits        |
| Browser redirect → API (sign-in)  | query parameters, the returning browser     | exact redirect allowlist; one-time hashed OAuth state; nonce; binding cookie; errors are a plain page, never a redirect to an unvalidated address                                                              |
| API → extension (sign-in)         | the redirect URL can be observed            | it carries only a 60-second single-use handoff code and the state; the code is bound to the extension's PKCE verifier                                                                                          |
| Upload → storage → parser         | CV bytes and text                           | streamed size cap, magic-byte sniffing, quarantine key, structural scan, parsing in a child process with no credentials, memory and time limits                                                                |
| Server → providers                | provider responses, redirects, posting text | hardened fetch: fixed host allowlist per adapter, timeouts, response size cap, manual redirect checks, private addresses refused at connect time; responses parsed with Zod; rich text converted to plain text |
| Server → granted provider (write) | everything that leaves                      | effective policy checked by the API and again by the worker immediately before sending; destination host from the adapter's fixed list; consent receipt; caps; idempotency key                                 |
| Extension → other sites           | URLs from postings and manual imports       | `assessUrl` before a tab is opened; the hostname is shown first; a tab opens only as the direct result of a click                                                                                              |
| Operator → server                 | configuration                               | Zod-validated at start-up; production fails closed; operator actions are CLI commands on the server, not HTTP endpoints                                                                                        |

## Rules that apply everywhere

1. Data access is scoped by the user id from the session, never from the body, query or headers. Service and
   repository functions take `userId` and put it in every `WHERE`. A resource of another user answers
   `not_found`.
2. SQL is parameterised (Drizzle). Uniqueness and foreign keys are in the schema.
3. Outbound HTTP goes only through the hardened fetch. User-supplied links are stored and shown, never fetched.
4. Secrets come from validated configuration only. None are in code, fixtures, logs, URLs or the extension.
5. `APP_ENV=production` rejects demo sign-in, fixture providers, fixture endpoints, fixture grants and insecure
   origins at start-up, and their routes are not registered.
6. Posting and CV text is rendered as text. The extension never uses `dangerouslySetInnerHTML`.
7. Logs hold ids, counts, codes and durations. Names, e-mail addresses, phone numbers, pay, CV text, answers,
   tokens, file names and query strings are not logged; the logger also redacts by key name.

## The four restricted portals

For LinkedIn, Indeed, Naukri and Naukrigulf the product does exactly two things: it shows a card with a link,
instructions and a policy note, and it lets the candidate type or paste a job in by hand.

It never does any of the following on those sites, in any environment:

- fetch pages or call public or private endpoints from the server or from the extension;
- inject scripts or styles, read the DOM, or run a content script;
- click, fill or submit anything;
- read cookies, sessions or saved credentials, or choose an account;
- navigate in the background or open a tab without a click;
- write to a profile or send an application.

How this is held in place:

- The manifest's `permissions` are exactly `identity`, `sidePanel`, `storage`; `host_permissions` is exactly the
  API origin. There are no content scripts and no `tabs`, `activeTab`, `scripting`, `cookies`, `history`,
  `webRequest` or `downloads` permission. The artifact check fails the build otherwise.
- The portals are a data list (`PORTALS`: name, home URL, search URL, instructions, policy note). There is no
  adapter and no I/O code path for them, and their hosts are in no fetch allowlist.
- The Content Security Policy of the extension pages allows connections to the API origin only.
- A manually imported job is stored from what the candidate typed. The server does not fetch its URL. It is
  labelled "Manual entry" and is never eligible for automatic submission.
- Naukri stays hand-off only until its terms and permission are verified by the operator.

On any site the product does not handle sign-in, registration, OTP, MFA or CAPTCHA, does not accept terms for
the candidate, and does not inject files or interact with frames.

## Threat notes

| threat                                                    | answer                                                                                                                                                                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stolen or guessed session                                 | opaque 256-bit tokens, stored only as SHA-256 hashes; access tokens last 10 minutes; refresh tokens rotate; reuse of a refresh token revokes the session; sign out and sign out everywhere                                      |
| Token leakage through the browser                         | tokens only in `chrome.storage.session`; never in URLs, the DOM, `localStorage`, `chrome.storage.local` or logs; no content scripts; requests use `credentials: 'omit'`                                                         |
| Sign-in interception (code injection, CSRF, mix-up)       | one-time state, nonce, PKCE on the Google leg, binding cookie, exact redirect URIs, PKCE-bound handoff code; ID token checks: signature, issuer, audience, expiry, nonce, verified e-mail; accounts keyed by issuer and subject |
| Another extension or a web page calling the API           | origin allowlist with exact extension ids; CORS answers only for those origins; bearer tokens instead of cookies, so a web page has nothing to ride on                                                                          |
| One user reading another user's data                      | owner scoping in every query; `not_found` for foreign ids; CV download through an authorised route with `Content-Disposition: attachment`, `nosniff`, `no-store`                                                                |
| Malicious CV file (parser exploit, zip bomb, macros)      | size cap while streaming; structural scan (ZIP entry count, sizes, compression ratio, macros, external relationships, PDF JavaScript and launch actions); isolated child with no credentials, memory cap and timeout            |
| Instructions hidden in a CV or a posting                  | text is only data. Extraction is deterministic and writes a proposal that the candidate reviews. No code path lets text choose a host, a file path, an SQL fragment or an action. No AI model is used                           |
| Server-side request forgery                               | no arbitrary URL fetching; fixed host allowlists; IP literals and private addresses refused; redirects re-validated; only operator-approved board ids are read                                                                  |
| Dangerous links (`javascript:`, credentials, look-alikes) | `assessUrl`: HTTPS only; other schemes, embedded credentials, IP hosts, single-label and internal names, non-default ports and control characters are rejected; IDN hosts are shown in punycode                                 |
| Double submission                                         | unique application per user and job; one open attempt; stable idempotency key; state written before sending; reconciliation before any retry; unknown outcomes go to the candidate. See [architecture.md](architecture.md)      |
| Submission without authority                              | bounded run with a consent receipt, caps and expiry; tenant grants with expiry and revocation; re-check before every send; sensitive questions always need a confirmation for that job; kill switches                           |
| Wrong answer reused (pay in another currency or basis)    | compensation is reused only when kind, currency, period, basis and component match and reuse was approved; no currency conversion; withheld and unknown answers go to review; nothing is invented                               |
| Development shortcuts reaching production                 | config validation fails closed; dev routes are not registered; the production extension build is scanned for loopback addresses, demo sign-in and fixture identifiers                                                           |
| Remote code in the extension                              | everything executable is in the package; CSP `script-src 'self'`; no `eval`, inline scripts, CDN scripts or analytics; builds are not minified so they can be reviewed                                                          |
| Replay of a write                                         | `Idempotency-Key` per user and route; a key reused with a different request is refused                                                                                                                                          |
| Abuse and overload                                        | rate limits per session or address, stricter on sign-in, uploads and search starts; JSON bodies capped at 256 KB; Caddy caps bodies at 11 MB                                                                                    |
| Server compromise through a container                     | app containers run non-root with a read-only root file system and no capabilities; database and object store are not published; only Caddy listens publicly                                                                     |
| Supply chain                                              | committed lockfile; build scripts allowlisted (`allowBuilds`); CI runs a secret scan, `pnpm audit --prod`, dependency review and CodeQL; action permissions are least-privilege                                                 |

## Known limits

- Malware scanning is structural only. A hook for an external scanner (for example clamd) exists but none is
  configured.
- Backups are on the same disk, cover the database only and are not encrypted separately. See
  [deployment.md](deployment.md).
- Object storage and the database rely on disk-level protection of the server; there is no application-level
  encryption of CV files.
- API responses are not schema-validated inside the extension (Zod is not bundled). The server validates its own
  responses before sending.
- The worker container has no health check; the release script only verifies that it is running and did not
  restart.
- The fixtures service in staging accepts public form posts on its demo careers pages and is not rate limited.
  It stores no submitted content. It does not exist in production.
- The real Google sign-in and the store-installed extension have not been exercised from this repository.

## Reporting

Put the operator's security contact here before launch: `<security-contact>`.
