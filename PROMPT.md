# The prompt

Open this folder in Claude Code, Codex or Cursor and paste this:

```text
Set up this repo in my own Catalyst project. Read README.md and AGENTS.md first.

1. Check that Node.js is 22 or later, the Catalyst CLI is installed and I'm logged in. If not, tell me what to run and wait.
2. Show me my Catalyst projects and ask which one to use. Don't pick one for me.
3. Run `catalyst init` for that project. Keep the existing catalyst.json and functions folder.
4. Create the JaJobs, JaApplications and JaEvents tables from the README, with the exact column names and types.
   The unique columns must be unique from the start. Clear every permission of App User on all three.
   If you can't create tables, give me the steps for the console and wait.
5. Help me create a private Stratus bucket (Authenticated, not Public). Ask me for its name.
6. Ask me how many days applications may be kept. Don't choose a number for me.
7. Copy functions/job_applications/catalyst-config.example.json to catalyst-config.json in the same folder
   and put the bucket name and the days in. Ask me for the first names of the staff.
   Tell me to run `node scripts/new-key.js NAME` for each one and to put the printed entries into
   JA_STAFF_KEYS myself, so the keys don't end up in this chat.
8. Run `npm run setup` and `npm test`. Stop if a test fails.
9. Show me what will be deployed and ask me. Then deploy job_applications.
10. Let me add a made-up job on the staff page and apply twice with the same made-up address and a small PDF.
    Check that staff see one applicant. Check that every /staff/ route answers 401 without a key.
    Let me move the applicant in two windows at the same time, and check that one of them gets a message.
    Then let me delete the applicant and the job's test data.

Don't add scoring or ranking of applicants, and don't change the order of steps in erase() in lib/hiring.js.
```
