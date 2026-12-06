# Privacy notice template

**For the operator.** This is a template, not legal advice. Replace every `<placeholder>`, remove this box, and
have the result reviewed for each region you serve (for example India, the UAE, the EU and the UK) before
launch. The data lists below describe what this software stores when it runs with the default settings. If you
change retention values, add an AI provider, a malware scanner, a monitoring service or a real provider
integration, update the notice first. Check the lists against [capability-matrix.md](capability-matrix.md) for
the build you release.

---

# Privacy notice for Job Application Assistant

Last updated: `<date>`

## Who we are

Job Application Assistant is operated by `<operator legal name>`, `<operator postal address>` ("we").
Contact for privacy questions and requests: `<privacy contact e-mail>`.
`<If you have a data protection officer or a local representative, name them here.>`

## What the product does

Job Application Assistant is a Chrome extension with a side panel. You sign in, upload your CV, check the facts
we extracted from it, answer a set of questions once, search job listings from employer job boards that we are
permitted to read, and keep track of your applications. For LinkedIn, Indeed, Naukri and Naukrigulf the
extension only opens a link when you click it. It does not read, change or submit anything on those websites.

## Data we store

| data                          | details                                                                                                                                                                                                                     | where it comes from                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Account                       | your Google account identifier (issuer and subject), e-mail address, whether Google verified it, display name, time of last sign-in                                                                                         | Google, when you sign in             |
| Sessions                      | hashed session and refresh tokens, expiry times, the extension origin that signed in                                                                                                                                        | created by us                        |
| CV files                      | the original PDF or DOCX file of each version you upload, its file name, size, type, checksum and page count                                                                                                                | you                                  |
| Extracted CV facts            | contact details, location, links, roles, employers, dates, skills, education, certifications and languages found in your CV, each with the text it was found in                                                             | derived from your CV by our software |
| Profile                       | the profile you reviewed and approved, including your corrections                                                                                                                                                           | you                                  |
| Search preferences            | target job titles, locations, work mode, employment type, relocation preferences, excluded companies or keywords                                                                                                            | you                                  |
| Answers                       | your answers to application questions: experience, expected pay, current pay if you choose to give it, notice period, earliest start date, work authorisation and sponsorship by country, with the reuse permission you set | you                                  |
| Jobs you added by hand        | the link, title, company, location and description you entered                                                                                                                                                              | you                                  |
| Searches                      | the settings of each search and its results and scores                                                                                                                                                                      | created by us                        |
| Applications                  | the jobs you saved, drafts with the answers selected for each, their status, a history of events, and your reports that you applied yourself                                                                                | you and our software                 |
| Automatic application records | the consent you gave for a run (what was shown and agreed), the run's limits, each attempt, and the receipt returned by the employer's system                                                                               | you and the employer's system        |
| Audit records                 | security events such as sign-in, sign-out and account deletion, with identifiers and codes only                                                                                                                             | created by us                        |

Some of this may be sensitive, for example pay, work authorisation and sponsorship needs. You can answer
"prefer not to say" to current pay and to other optional questions. We do not make up an answer you did not give.

We do **not** collect: passwords for any website, cookies or browsing history, the content of web pages you
visit, your Chrome profile e-mail (it is not used to identify you), payment details, or your location from the
device.

Job listings from employer job boards are stored once for all users and contain no data about you.

## What stays in your browser

The extension keeps your sign-in tokens in Chrome's session storage. They are removed when you close the
browser, so you sign in again after a restart. It keeps a few display preferences (for example the last tab you
used) in Chrome's local storage. It stores no CV, profile or answer data in the browser.

## How we use your data

| purpose                                                                  | legal basis `<adjust per region>`         |
| ------------------------------------------------------------------------ | ----------------------------------------- |
| To create your account and keep you signed in                            | `<performance of our agreement with you>` |
| To read your CV, build your profile, match jobs and prepare applications | `<performance of our agreement with you>` |
| To send an application to an employer's system automatically             | `<your consent, given for each run>`      |
| To keep the service secure and to prevent misuse                         | `<our legitimate interests>`              |
| To meet legal obligations                                                | `<legal obligation>`                      |

We do not sell your data. We do not use it for advertising. We do not use it to assess creditworthiness or for
lending. Matching and ranking are done by fixed rules that are shown to you with each result. No decision with
legal effect is made about you by this software.

## Automated processing and AI

Reading your CV, ranking jobs and choosing answers are done by deterministic software on our servers. **This
service does not send your data to an AI provider.**

`<Keep the following paragraph only if you add an optional AI provider. Otherwise delete it.>`

`<If you switch on the optional AI feature: we ask for your consent first and tell you which provider is used.
With your consent we send the minimum text needed (for example a section of your CV) to <AI provider name>,
<country>, to suggest extracted facts or a draft answer. We never send your current pay or answers to sensitive
questions (legal declarations, background checks, self-identification, work authorisation and sponsorship
attestations). The AI output is only a suggestion that you review; it cannot submit, confirm or change anything
by itself. You can withdraw consent at any time in <location in the product>; the feature then stops and the
rest of the service keeps working.>`

## When data leaves our systems

| recipient                            | what                                                                                                                         | when                                                                                                                                                        |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google                               | the sign-in request. Google tells us who you are; we send Google none of your CV, profile or application data                | when you sign in                                                                                                                                            |
| An employer's application system     | your name, e-mail, phone, the answers shown in the draft and your selected CV file                                           | only in an automatic run that you approved, and only to a system we are authorised to use. `<List the providers and employers, or state: none at present.>` |
| Job boards we read                   | nothing about you. We only download public job listings                                                                      |                                                                                                                                                             |
| Our hosting provider                 | all stored data, as our processor: `<hosting provider>`, `<region>`                                                          | continuously                                                                                                                                                |
| Websites you open from the extension | nothing from us. When you click a link, the website opens in a new tab and what you do there is between you and that website | when you click                                                                                                                                              |

`<State international transfers and the safeguards you rely on, if any.>`

Our operational logs contain identifiers, counts, error codes and timings. They do not contain your name,
e-mail, phone number, pay, CV text, answers or file names.

## How long we keep data

| data                                                 | kept for                                                               |
| ---------------------------------------------------- | ---------------------------------------------------------------------- |
| Account, profile, answers, preferences, applications | until you delete them or your account                                  |
| CV files                                             | until you delete the CV or your account                                |
| Searches and their results                           | `<30>` days                                                            |
| Replaced application drafts                          | `<180>` days                                                           |
| Expired or revoked sessions                          | `<30>` days                                                            |
| Unfinished sign-in attempts                          | `<1>` day                                                              |
| Audit records                                        | `<365>` days                                                           |
| Backups of the database                              | `<7>` days. `<State whether CV files are backed up and for how long.>` |

The numbers in angle brackets are the software defaults. Set them to the values you actually run.

## Your choices and rights

In the extension, under Account:

- **Export my data** downloads one file with everything stored for your account: profile versions, answers,
  preferences, CV details, searches, applications, drafts, events, consents, receipts and session details. Your
  original CV files can be downloaded from the Review CV screen.
- **Delete my account** stops any running automatic application, deletes your account and all data linked to
  it, and removes your CV files from storage. We keep a record that a deletion took place, without any personal
  data. Copies in backups are overwritten within the backup period stated above.
- **Sign out** and **Sign out everywhere** end one or all of your sessions.
- You can delete a single CV, change or remove any answer, and stop an automatic run at any time.

Deleting your account does not withdraw applications that were already sent. Contact the employer for that.

Depending on where you live you may also have the right to access, correct, delete, restrict or object to the
processing of your data, to data portability, to withdraw consent, and to complain to an authority:
`<name and contact of the supervisory authority, per region>`. To use these rights write to
`<privacy contact e-mail>`. We answer within `<period>`.

## Security

Data is sent over HTTPS. CV files are kept in private storage and are served only to you after sign-in. Session
tokens are stored as hashes. Each account can reach only its own data. `<Describe any additional measures you
operate, for example disk encryption and off-site encrypted backups.>`

## Children

The service is not intended for people under `<age>`.

## Use of Google user data

Our use of information received from Google APIs follows the Chrome Web Store User Data Policy, including the
Limited Use requirements. We use Google sign-in data only to identify your account.

## Changes

We will post changes here and change the date at the top. `<State how you notify users of material changes.>`

---

## Operator checklist before publishing this notice

- [ ] Every `<placeholder>` is replaced.
- [ ] Retention values match the `RETENTION_*_DAYS` settings and the backup setup on your server.
- [ ] The backup statement is true: by default only the database is dumped, 7 nightly files, on the same server.
- [ ] The list of employer systems that can receive automatic applications is correct (by default: none in production).
- [ ] The AI section matches reality (by default: no AI provider).
- [ ] Hosting provider and region are named.
- [ ] The notice is reachable at a public HTTPS URL and that URL is in the Chrome Web Store listing.
- [ ] A lawyer reviewed it for each region served.
