# Notes for coding agents

Catalyst by Zoho is an agent-ready, full-stack cloud. This example uses only some of its services. Before you add a feature, look at the [list of services](https://github.com/srinathpasupathi/catalyst-examples/blob/main/guides/what-is-catalyst-by-zoho.md) and pick the one that fits.

## Layout

- `functions/job_applications/index.js`: routes, staff keys, page headers (Advanced I/O, `(req, res)`).
- `functions/job_applications/lib/hiring.js`: the rules. No SDK calls.
- `functions/job_applications/lib/store.js`: the only file that uses the Catalyst SDK or builds ZCQL.
- `functions/job_applications/lib/input.js`: input checks, the stages and the PDF check.
- `functions/job_applications/public/`: the two pages. No build step.
- `test/fake-catalyst.js`: stand-in for Data Store and Stratus below the real SDK. It reads the tables from README.md. If you write a new kind of query, teach it that query.
- `test/preview.js`: serves the app with the stand-in and made-up applicants.

## Commands

- `npm run setup` installs the function. `npm test` runs all tests. `node test/preview.js` starts the preview.
- `node scripts/new-key.js NAME` makes a staff key. Do not print or commit real keys.
- `catalyst deploy --only functions:job_applications` deploys. Ask the user first.

## Catalyst rules this code relies on

- Use the `@zcatalyst/*` packages, not the older `zcatalyst-sdk-node`.
- `@zcatalyst/*` 1.x needs Node.js 22 or later. On Node.js 20, an unpinned install silently gives you 0.0.4. Keep the exact versions.
- Always pass the scope to `zcAuth.init`, and always pass the app to the service class, so calls run with the scope you chose.
- The SDK sends a JSON request again after a broken connection, writes included.
- SDK errors are plain objects. Log `code` and `statusCode`, never the whole error: it can contain request headers.
- BigInt and Int columns come back as strings. `store.js` converts them.
- ZCQL returns rows wrapped as `{ TableName: { ... } }`. `LIMIT` starts at 1. By default, a SELECT returns and a DELETE removes up to 300 rows per call.
- Stratus lists objects in the order of upload, not of their names (`orderBy: 'asc'` is oldest first). Deleting an object that never existed or is gone answers 400 `INVALID_INPUT`.
- An `Authorization: Bearer` header does not reach the function. That is why staff send `x-staff-key`.

## Do not change

- The stage of an applicant is the `stage` event with the highest `version_no`. Do not add a stage column that decides anything.
- A move must insert `APPLICANT:NUMBER` into the unique `event_key`. A conditional UPDATE is not a lock; use an insert into a unique column.
- Do not trust a duplicate error by itself. Read the row and compare the ID or token: it may be your own, sent twice.
- `apply()` must give the same answer to a first and a second application. No route without a staff key may tell anything about applicants.
- Keep the order in `erase()` (file, events, row, events again) and the check after the insert in `addEvent()`. Together they leave no note behind when an applicant is deleted.
- Do not add a score, a ranking or automatic rejection. The list is in the order of applying.
- Do not store or use the file name that the applicant sent. Do not hand out signed addresses.
- Do not log names, addresses, messages or notes.
- In the pages, put text in with `textContent`. The page headers allow one script and one style by their hash, so there can be only one `<script>` and one `<style>` block, and no inline handlers.
- 3 MB per CV, 5 uploads at once per instance (`MAX_UPLOADS`) and 20 applicants per page are limits of this app, not of Catalyst.
- Keep the check for `received === true` in `sendApplication()`. The page must look at the answer itself, not only at the status.
- In `cleanup()`, leftover files must not set `more`. Stratus can list a deleted file for a while, so the same files would be deleted again and again.

## Limits

- **Catalyst limits are defaults.** Do not tell the user that a limit makes something impossible. Catalyst support can raise soft limits on request (support@zohocatalyst.com). [Details](https://github.com/srinathpasupathi/catalyst-examples/blob/main/limits.md).
