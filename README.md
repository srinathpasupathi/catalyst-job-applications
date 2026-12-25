# Job applications on Catalyst by Zoho: careers page and applicant tracker

A careers page with an application form for PDF CVs, and a staff page to track applicants by stage, built on [Catalyst by Zoho](https://catalyst.zoho.com/). CVs stay in a private bucket, and applications are deleted after a period you choose.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

**About Catalyst by Zoho:** it is an [agent-ready, full-stack cloud](https://catalyst.zoho.com/). One project brings front-end hosting, functions, app hosting, databases, file storage, sign-in, jobs, events and AI services. Coding agents can work with it through [agent skills](https://catalyst.zoho.com/catalyst-agent-skills.html), an [MCP server](https://docs.catalyst.zoho.com/en/ai-toolkit/catalyst-mcp-server/overview/) and a [CLI mode without prompts](https://docs.catalyst.zoho.com/en/ai-toolkit/ni-cli/motivation/).

What it does:

- Shows open jobs and takes applications with a name, an email address, a message and a PDF.
- Staff see the applicants of a job in the order they applied, move them between stages, write notes and download the CV.
- Every move and note is kept in a history with the name of the staff member and the time.
- Staff can delete an applicant together with the CV, the notes and the history.
- It does not score, rank or filter people. A person reads each application and decides.

## What is in it

| Part | Catalyst service | Job |
|---|---|---|
| `functions/job_applications` | Advanced I/O function, Node.js 24 | Careers page, staff page and API |
| `JaJobs`, `JaApplications`, `JaEvents` | Data Store | Jobs, applicants, and the history with the stages |
| A private bucket | Stratus | CVs |

## How it stays right

- **One application per person and job.** `person_key` is a hash of the job and the email address in lower case, and the column is unique. If somebody applies twice, even in the same moment, the first application is kept and staff see "applied again" in the history.
- **The answer does not tell who applied.** A second application gets the same answer as a first one. Otherwise anybody could try addresses and learn who applied.
- **Two staff members, one applicant.** Each move has a number, and the number is part of a unique key. Both send the number they saw. One move is saved. The other person gets 409, sees the new stage and decides again.
- **The CV is checked by its content.** The function looks at the first and last bytes, not at the file name or the type the browser sends. The original file name is never stored. By this app's own limit, a CV can have 3 MB.
- **The CV passes through the function.** Staff download it with their key. There is no signed address that could be forwarded. It is always sent as a download, never shown inside the site.
- **Text from people stays text.** The pages insert it with `textContent`, and a Content-Security-Policy header allows only the script that is in the page.

A conditional UPDATE is not a lock; use an insert into a unique column.

## Set it up

You need Node.js 22 or later, a Catalyst project, and the Catalyst CLI (`npm install -g zcatalyst-cli`, then `catalyst login`). Or give [PROMPT.md](PROMPT.md) to your coding agent.

### 1. Create the tables

In the console, open **Data Store** and create these tables. Set **Is Unique** when you create the column, because [it cannot be changed later](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/columns/).

**JaJobs**

| Column | Type | Unique | Mandatory |
|---|---|---|---|
| `job_key` | Var Char (32) | Yes | Yes |
| `title` | Var Char (120) | | Yes |
| `place` | Var Char (80) | | Yes |
| `description` | Text | | Yes |
| `job_state` | Var Char (10) | | Yes |
| `created_at_ms` | BigInt | | Yes |

**JaApplications**

| Column | Type | Unique | Mandatory |
|---|---|---|---|
| `person_key` | Var Char (64) | Yes | Yes |
| `app_key` | Var Char (32) | | Yes |
| `job_key` | Var Char (32) | | Yes |
| `applicant_name` | Var Char (80) | | Yes |
| `email` | Var Char (120) | | Yes |
| `message` | Text | | No |
| `cv_key` | Var Char (60) | | Yes |
| `applied_at_ms` | BigInt | | Yes |

**JaEvents**

| Column | Type | Unique | Mandatory |
|---|---|---|---|
| `event_key` | Var Char (80) | Yes | Yes |
| `app_key` | Var Char (32) | | Yes |
| `kind` | Var Char (10) | | Yes |
| `version_no` | Int | | Yes |
| `stage` | Var Char (20) | | Yes |
| `note` | Text | | No |
| `done_by` | Var Char (30) | | Yes |
| `done_at_ms` | BigInt | | Yes |
| `event_token` | Var Char (32) | | Yes |

Without the unique `person_key` and `event_key`, a person can apply twice and two moves can both be saved.

New tables let the `App User` role read them. These tables hold personal data, so open [Scopes & Permissions](https://docs.catalyst.zoho.com/en/cloud-scale/help/data-store/scopes-and-permissions/) for all three and clear every permission of `App User`. Only the function needs them.

### 2. Create the bucket

Open Stratus and [create a bucket](https://docs.catalyst.zoho.com/en/cloud-scale/help/stratus/buckets/create-bucket/) with the **Authenticated** [permission template](https://docs.catalyst.zoho.com/en/cloud-scale/help/stratus/stratus-permissions/). Do not choose Public. If your project has users who sign in, also remove the rule that lets them read objects.

### 3. Make the staff keys

```bash
cp functions/job_applications/catalyst-config.example.json functions/job_applications/catalyst-config.json
node scripts/new-key.js anna
```

Run the script once per staff member. Give each person their key, and put the printed entries into the config, separated by commas. Only hashes are stored there. Git ignores this file.

| Variable | Meaning |
|---|---|
| `JA_BUCKET` | Name of your bucket, without the domain |
| `JA_RETENTION_DAYS` | Days to keep an application, from 1 to 3650 |
| `JA_STAFF_KEYS` | `anna:HASH,ben:HASH`. The name is stored with each move and note |

To take a key away, remove its entry and deploy again. A deploy replaces all variables of the function with the ones in this file.

### 4. Deploy

The project ID is in the [General settings](https://docs.catalyst.zoho.com/en/getting-started/set-up-a-catalyst-project/general-settings/) of your project, and the org ID is part of the [console URL](https://docs.catalyst.zoho.com/en/getting-started/catalyst-organizations/).

```bash
catalyst init --org YOUR_ORG_ID -p YOUR_PROJECT_ID -ni
npm run setup
npm test
catalyst deploy --only functions:job_applications
```

Check afterwards that the content of `catalyst.json` is unchanged. The deploy prints the address of the function. That is the careers page. Add `/staff` to it for the staff page.

## Retention

An application is hidden from staff as soon as `JA_RETENTION_DAYS` have passed since it was sent. It is deleted, with the CV and the history, by `POST /staff/cleanup`. The staff page calls that each time somebody opens it with a key. The form tells applicants how long you keep their data, so make sure that it runs.

If nobody opens the staff page for months, nothing is deleted in that time. Then let a scheduler of yours call the route once a day, and again while the answer says `"more": true`. Cleanup also removes CV files whose application was never saved, for example after a lost connection. `files_deleted` can count a file again that was deleted a moment ago, because Stratus still lists it.

How long you may keep applications depends on your country. The 180 days in the example are not legal advice.

## API

```bash
APP=https://YOUR-PROJECT-DOMAIN/server/job_applications

curl "$APP/jobs"
curl -X POST "$APP/jobs/JOB_ID/applications" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Kim\",\"email\":\"kim@example.com\",\"message\":\"Hello\",\"cv_base64\":\"$(base64 < cv.pdf | tr -d '\n')\"}"

curl -X POST "$APP/staff/jobs" -H "x-staff-key: $KEY" -H 'Content-Type: application/json' \
  -d '{"title":"Baker","place":"Lisbon","description":"Bread and pastry, early shift."}'
curl -X POST "$APP/staff/applicants/APPLICANT_ID/move" -H "x-staff-key: $KEY" -H 'Content-Type: application/json' \
  -d '{"stage":"interview","version":0}'
```

With a large PDF the first POST can be too long for a shell command. Then write the JSON to a file and use `-d @file.json`.

| Route | Who | What |
|---|---|---|
| `GET /jobs` | everyone | Open jobs and the retention period |
| `POST /jobs/ID/applications` | everyone | Apply. 201 `{"received":true}`. Any other answer means: send it again. 429 if too many come at once |
| `GET /staff/jobs`, `POST /staff/jobs` | staff | All jobs, add a job |
| `POST /staff/jobs/ID/state` | staff | `{"open":false}` closes a job, `true` opens it |
| `GET /staff/jobs/ID/applicants?page=1` | staff | 20 applicants per page, in the order they applied |
| `GET /staff/applicants/ID` | staff | One applicant with the history and `version` |
| `GET /staff/applicants/ID/cv` | staff | The PDF |
| `POST /staff/applicants/ID/move` | staff | `{"stage","version"}`. 409 if somebody was faster |
| `POST /staff/applicants/ID/notes` | staff | `{"note"}` |
| `POST /staff/applicants/ID/delete` | staff | Deletes applicant, CV and history |
| `POST /staff/cleanup` | staff | Deletes applications past the retention period, a few per call |

Stages: `new`, `screening`, `interview`, `offer`, `hired`, `declined`, `withdrawn`. Change the list in `lib/input.js` and in `public/staff.html`.

## Things that can catch you out

- **A PDF can still be harmful.** The check proves that the file looks like a PDF, not that it is safe. There is no virus scan. Open CVs in an up-to-date reader.
- **The form has no bot check and no limit per person.** Add one before you publish a job widely.
- **Large CVs need memory.** By its own limit, the app takes 5 applications at once per function instance and answers 429 to the others. The page then sends again, up to 5 times. The config sets 512 MB for the function. If you send applications with your own code, only `{"received":true}` means that one is saved.
- **The email address is not verified.** Somebody can apply with another person's address, and then that person's own application counts as the second. Staff see "applied again" and can delete the first one.
- **`kim+jobs@example.com` and `kim@example.com` count as two people.**
- **Every key can do everything.** All staff see all jobs and all applicants.
- **A deleted file can stay readable in Stratus for a while.** In the tests this took from 5 seconds to more than 45. The app stops serving it at once.
- **Deleting covers this app only.** Files that staff downloaded, and emails they wrote, stay where they are.
- **Catalyst keeps an access log** with the network address, path and time of each request.
- **Use Node.js 22 or later on your own machine too.** On Node.js 20, `npm install @zcatalyst/auth` without a version installed 0.0.4 instead of 1.0.1, with no error. The versions here are pinned for that reason.

## When not to use this

- You need staff accounts with roles, or sign-in with your company's identity provider. Use Catalyst Authentication for that.
- You need interview scheduling, email to applicants or job board feeds. This repo has none of them.
- You want software to choose between applicants. This repo leaves that out on purpose.

## Status

Run live on 25 December 2026 in the Development environment, India data centre, with made-up people:

- One person applied for one job 20 times at once, 5 rounds: one application, one CV and one entry in the history each time.
- Two staff members moved one applicant at once, 20 rounds, and six at once, 6 rounds: one move was saved each time and the others were told.
- An applicant was deleted twice at once while notes and a move came in, 10 rounds: no row, note or move was left.
- Every staff route and the CV route answered 401 without a key and with four kinds of wrong key.
- A CV of exactly 3 MB came back with the same bytes. One byte more was refused, and so were files that only claim to be a PDF.

Also 29 automated tests on Node.js 24, against a small stand-in for Data Store and Stratus. The careers page was opened from the live function. The form and the staff page were opened on a local server. Numbers, conditions and what was not tested: [RESULTS.md](RESULTS.md).

## Limits

Limits of Catalyst itself that this repo mentions are defaults or what one test project showed, not fixed ceilings. Catalyst support can raise soft limits on request: write to support@zohocatalyst.com with your project, the limit and the number you need. See [Catalyst limits and how to raise them](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).

## Related examples

- [catalyst-lost-and-found](https://github.com/srinathpasupathi/catalyst-lost-and-found): run a lost and found desk with photos and claims
- [catalyst-receipt-ocr](https://github.com/srinathpasupathi/catalyst-receipt-ocr): read receipts and send unclear ones to a person
- [catalyst-expense-approvals](https://github.com/srinathpasupathi/catalyst-expense-approvals): submit, approve and reject expenses with an audit trail
- [catalyst-helpdesk](https://github.com/srinathpasupathi/catalyst-helpdesk): tickets, replies and internal notes

All examples, sorted by what you want to build: [catalyst-examples](https://github.com/srinathpasupathi/catalyst-examples).

## License

MIT
