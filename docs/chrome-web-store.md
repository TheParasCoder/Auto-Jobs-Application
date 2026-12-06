# Chrome Web Store submission notes

Text and facts for the developer dashboard. Nothing has been submitted: this repository contains no store
account, no item id and no approval. Replace every `<placeholder>`. Until the store item exists, production
users run the self-hosted build (see [release-runbook.md](release-runbook.md)).

## Package

Upload only a release build, **without** `--self-hosted` (the store assigns its own id, and the artifact check
refuses a store build whose manifest carries a `key`):

```sh
JAA_PRODUCTION_API_ORIGIN=https://<your-domain> pnpm --filter @jaa/extension build:release
```

File: `apps/extension/release/job-application-assistant-production-<version>.zip` (manifest at the ZIP root).
The ZIP from a plain `pnpm build` points at a placeholder API origin and must not be uploaded. The code is not
minified, so a reviewer can read it.

## Listing fields

| field                          | value                                                                                         |
| ------------------------------ | --------------------------------------------------------------------------------------------- |
| Name                           | Job Application Assistant                                                                     |
| Summary (manifest description) | Find jobs on public job boards and prepare applications from your own CV, in the side panel.  |
| Category                       | `<Workflow & Planning, or the closest current category>`                                      |
| Language                       | English                                                                                       |
| Icon                           | `apps/extension/public/icons/` (16, 32, 48, 128 px)                                           |
| Screenshots                    | `<1280×800: Sign In, Review CV with evidence, Find Jobs with results, Review Queue, History>` |
| Homepage URL                   | `<operator website>`                                                                          |
| Support URL or e-mail          | `<support contact>`                                                                           |
| Privacy policy URL             | `<public HTTPS URL of the completed privacy notice>`                                          |
| Visibility                     | `<unlisted or trusted testers for the first validation, then public>`                         |
| Regions                        | `<regions the operator has legal review for>`                                                 |

Suggested detailed description:

```
Job Application Assistant works in Chrome's side panel.

- Sign in with Google.
- Upload your CV (PDF or DOCX). The extracted facts are shown with the text they came from, and you correct and approve them.
- Answer common application questions once, with clear units for pay (currency, period, gross or net).
- Search job listings from employer job boards and see why each job matches.
- Prepare an application, copy your approved answers, open the employer's page yourself and record that you applied.
- Keep one history of your applications.

For LinkedIn, Indeed, Naukri and Naukrigulf the extension only opens a link when you click it and lets you add a
job by hand. It does not read, change or submit anything on those websites, and it does not access any web page
you visit.

An account is required. Your data is stored on our servers; see the privacy policy.
```

Do not claim integrations, partnerships or automatic applying to real employers in the listing. No such
integration exists in this build.

## Single purpose

```
Help a job seeker manage their own job applications from the side panel: build a verified profile from their CV,
find matching job listings from employer job boards, prepare application answers, and track application status.
```

## Permission justifications

The manifest requests exactly these. The build fails if anything else appears.

| permission                                | justification text                                                                                                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `identity`                                | Used for `chrome.identity.launchWebAuthFlow` and `getRedirectURL` to sign the user in through our backend with Google. The extension does not request Google tokens and does not read the Chrome profile's e-mail. |
| `sidePanel`                               | The whole user interface is a side panel that opens when the user clicks the toolbar icon.                                                                                                                         |
| `storage`                                 | `chrome.storage.session` holds the short-lived sign-in tokens for the browser session. `chrome.storage.local` holds non-sensitive display preferences such as the last selected tab.                               |
| Host permission `https://<your-domain>/*` | The extension's own backend API. It is the only host the extension contacts. It is needed to send authenticated requests, including CV upload and download.                                                        |

Not requested: `tabs`, `activeTab`, `scripting`, `cookies`, `history`, `webRequest`, `downloads`, content
scripts, `externally_connectable`, `web_accessible_resources`, and any host permission for a job portal or an
employer website. New tabs are opened with `chrome.tabs.create` from a user click, which needs no permission.

## Remote code

Answer: **No, I am not using remote code.**

```
All JavaScript and CSS is included in the package. The extension loads no scripts, styles or fonts from a server,
uses no eval or inline scripts, and contains no analytics. The Content Security Policy for extension pages is
default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src <API origin>;
object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'. The backend returns JSON data
only, which is rendered as text.
```

## Data usage disclosures

Tick the categories that match the completed privacy notice. Based on what the software stores:

| category                            | collected  | notes                                                                                                                                          |
| ----------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Personally identifiable information | yes        | name, e-mail, phone and location from the CV and the Google account                                                                            |
| Authentication information          | yes        | session tokens issued by our backend (no passwords)                                                                                            |
| Personal communications             | no         |                                                                                                                                                |
| Financial and payment information   | `<review>` | expected and optionally current pay are stored as application answers; no payment data. Decide with legal review whether this category applies |
| Health information                  | no         |                                                                                                                                                |
| Location                            | no         | no device location; target cities are typed preferences                                                                                        |
| Web history                         | no         |                                                                                                                                                |
| User activity                       | no         | no click, keystroke or page monitoring                                                                                                         |
| Website content                     | no         | the extension reads no page content; job links the user pastes are typed input                                                                 |

Certifications to make, all true for this code:

- The data is not sold or transferred to third parties outside the approved use cases.
- The data is not used or transferred for purposes unrelated to the item's single purpose.
- The data is not used or transferred to determine creditworthiness or for lending purposes.

## Limited Use statement

Publish this sentence in the privacy notice and on the homepage:

```
The use of information received from Google APIs will adhere to the Chrome Web Store User Data Policy, including
the Limited Use requirements.
```

How the product meets Limited Use: user data is used only to provide the user-facing features described in the
listing; it is transferred only to provide those features (to an employer's system in a run the user approved),
for security, or to comply with law; it is not used for advertising; people do not read user data except with
the user's consent, for security, to comply with law, or in aggregated form for internal operations. The
operator must confirm that its staff access rules match the last point.

## Reviewer sign-in path

The extension requires sign-in before any feature works, so the reviewer needs an account. The production build
has no demo sign-in: that code is removed at build time and the server routes do not exist in production.
Provide a real Google account.

1. Create a Google account for review: `<reviewer account e-mail>`. Switch off 2-step verification for it or
   provide a way to pass it, because a reviewer cannot receive codes. Do not use a personal account.
2. Sign in once with that account in the released build and upload the synthetic CV
   `fixtures/cv/asha-verma-single-column.pdf`, approve the profile and complete the questionnaire, so the
   reviewer finds a working account. The CV is invented data.
3. Make sure at least one approved employer board is enabled in production, otherwise a search returns nothing.
   If none is enabled yet, say so in the instructions and point the reviewer to the manual import path.
4. Put the user name and password in the dashboard's **Test instructions** tab, not in the description.

Test instructions text:

```
The extension requires sign-in.

1. Click the extension icon. The side panel opens.
2. Click "Continue with Google" and sign in with the test account given above. A Google window opens and closes.
3. The account already has a CV and a completed questionnaire. "Review CV" shows the extracted facts with their
   evidence. "Preferences & Answers" shows the saved answers.
4. Open "Find Jobs" and click "Start Search". Results appear with a score and reasons.
   <If no employer board is enabled yet: use "Add a job from this portal" on any portal card to add a job by hand.>
5. On a result click "Manual Apply". "Review Queue" shows the prepared answers with Copy buttons.
   "Open application page" opens the employer's page in a new tab; the extension does not interact with that page.
6. "History" lists applications. "Account" (top right) offers sign out, data export and account deletion.

The four portal cards (LinkedIn, Indeed, Naukri, Naukrigulf) only open a link in a new tab. The extension has no
host permission for those sites and no content scripts.
Automatic submission is switched off in production: no provider has a grant.
```

## Before submitting

- [ ] The ZIP was built with `build:release` and the artifact check passed.
- [ ] The signed-in validation in [release-runbook.md](release-runbook.md) was done with that ZIP.
- [ ] The privacy notice is complete and public; its URL is in the listing.
- [ ] The Google OAuth consent screen is in production status with the scopes `openid`, `email`, `profile` only.
- [ ] The reviewer account works and has data.
- [ ] After the first upload, the item id is in `ALLOWED_EXTENSION_IDS` on the production server.
- [ ] The listing makes no claim that is not true for this build.
