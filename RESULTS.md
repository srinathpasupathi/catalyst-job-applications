# Test results

What happened when this app ran on a live Catalyst project, with made-up jobs and people.

I work on Catalyst at Zoho. This is my own example, not an official Zoho product.

## Setup

| | |
|---|---|
| Test date | 25 December 2026 |
| Catalyst environment | Development, shared with other tests |
| Data centre | India (`.in`) |
| Function | Advanced I/O, stack `node24`, 512 MB in the final version |
| Tables | Columns as in the README. All permissions of `App User` were cleared with an API call, and the reply showed them as empty |
| Bucket | A private bucket shared with another test, so the test copy put its own prefix in front of each file name |

These are observations from one morning, not guarantees.

## Overlapping calls inside one function

A temporary function called the same code with `Promise.all`, so that no request was refused on the way in. It is not part of this repo.

| Test | Rounds | Result |
|---|---|---|
| One person applies for one job 20 times | 5 | 1 application, 1 "applied again" entry, all 20 got the same answer. The CV belonged to the application that was kept |
| Two staff members move one applicant | 20 | 1 move saved, the other one got 409. The stage was that of the saved move |
| Six moves of one applicant | 6 | 1 move saved, 5 got 409 |
| An applicant is deleted twice while 8 notes and a move arrive within 0.9 seconds | 10 | No application and no history left |
| A person applies again after the retention period, once and 5 times at once | 2 | The old application was gone, 1 new one was there |
| 45 people, 9 at a time, then three pages | 1 | 20, 20 and 5 applicants, nobody twice, in the order they applied |

Over the internet, with the first version, 20 applications of one person at once: 13 were accepted and 7 got 429.

## CVs

| Test | Result |
|---|---|
| Exactly 3 MB (3,145,728 bytes) | Accepted in about 0.6 seconds. The download had the same bytes |
| One byte more, and 5 MB | 413 |
| A PNG file, an HTML page with `%PDF-1.4` further down | 415 |
| `%PDF-1.4` without the end mark | 422 |
| Ten CVs of 3 MB at once, 23 rounds one after another, before the final change to cleanup and after it | 5 were usually accepted per round, the others got 429. In one round the 5 that had started failed as well. Every application that was answered with `received` was saved, and no other one |

The first version had no limit for uploads at once and the default memory. There, ten CVs of 3 MB at once worked in the first round and mostly failed in a later one, and the page would not have noticed. That is why the limit, the larger memory and the check in the page exist.

## Stratus

| Test | Result |
|---|---|
| Listing a prefix without files | An empty list, no error |
| `orderBy: 'asc'` and `'desc'` | In the order of upload, not of the names. Without `orderBy` the same as `asc`. Writing a file again did not change its place |
| Deleting a file again straight away | Accepted |
| Deleting a file that is gone, or that never existed | 400 `INVALID_INPUT`. The app treats it as deleted |
| Reading a deleted file from the bucket | Still possible for 5 seconds in one try and about 30 in another. After many deletions some files were still listed after 45 seconds |

## Deleting and retention

- After a deletion, the applicant and the CV answered 404 at once, and the tables held nothing about the person.
- 12 applications older than the retention period were not in the list, and their pages and CVs answered 404 before cleanup ran.
- Cleanup deleted them in two calls, with their history, and the leftover files in the third. A leftover file from the last day that still counts was kept.
- In the first version, cleanup took 25 calls and 30 seconds for the same data, because deleted files were still listed. It was changed for that reason.

## Access and hostile input

- The 10 staff routes, one staff address that does not exist and 6 other spellings of the CV address were called without a key, with a wrong key, a short key, the hash of an empty key and two right keys in one header. All answered 401, or 404 for one spelling that is not a route. No answer held a name or a CV.
- Names, messages, notes and job texts with HTML, a script tag, quotes and SQL came back unchanged as text, except for the mark that turns the reading direction, which is removed. On the pages they were shown as plain text and nothing ran.
- A file name with HTML or a path was not stored anywhere.
- Names of 80, messages of 2,000 and job texts of 5,000 characters, also with accents, Chinese characters and emoji, came back complete.
- The application log of the function was read twice, 100 lines each. It held only lines about the start of a call, and nothing about applicants.

## Pages

Opened at 1280 and 375 pixels width, light and dark: the careers page from the live function and on a local server, the form and the staff page on a local server only. Nothing was wider than the screen. The page sent an application again after a 429 and after an answer without `received`. That was tried with made-up answers in the browser.

## Not tested

- A connection that breaks during a write (local tests only)
- A scheduler that calls cleanup
- More than 300 history entries for one page of applicants
- The Production environment, other data centres and real traffic
