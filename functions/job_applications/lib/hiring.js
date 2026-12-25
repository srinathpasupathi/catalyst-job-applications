'use strict';
// The rules. No SDK calls.
const { createHash, randomBytes } = require('node:crypto');
const { ApiError } = require('./errors');
const DAY = 24 * 3600 * 1000;
const PAGE = 20;
const BATCH = 10;
const FILES = 50;
const newId = () => randomBytes(16).toString('hex');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const iso = (ms) => new Date(ms).toISOString();

function createHiring({ store, retentionDays, now = Date.now, log = console.error }) {
  const oldest = () => now() - retentionDays * DAY;
  const warn = (what, err) => log(what, err?.statusCode, err?.code);
  const publicJob = (j) => ({ id: j.id, title: j.title, place: j.place, description: j.description });
  const stageOf = (events) => events.filter((e) => e.kind === 'stage').reduce((last, e) => (e.version > last.version ? e : last), { version: 0, stage: 'new' });

  async function job(id) {
    const found = await store.getJob(id);
    if (!found) throw new ApiError(404, 'no_job', 'No such job');
    return found;
  }
  // An applicant past the retention period is gone for staff, also before the rows are deleted.
  async function applicant(id) {
    const found = await store.getApplication(id);
    if (!found || found.appliedAt < oldest()) throw new ApiError(404, 'no_applicant', 'No such applicant');
    return found;
  }
  // Saves an event, then checks that the applicant was not deleted in the meantime.
  async function addEvent(event) {
    const token = newId();
    const saved = await store.insertEvent({ version: 0, stage: '-', note: '', at: now(), token, ...event });
    if (!await store.getApplication(event.appId)) {
      await store.deleteEvents(event.appId);
      throw new ApiError(404, 'no_applicant', 'This applicant was deleted a moment ago');
    }
    if (saved) return true;
    // A duplicate can be our own row, sent twice by the SDK. The random token tells.
    return (await store.listEvents([event.appId])).some((e) => e.key === event.key && e.token === token);
  }
  // The row goes last, so a deletion that stops halfway can be repeated. The second pass over the
  // events catches a note that was saved while this ran.
  async function erase(app) {
    await store.deleteCv(app.cvKey);
    await store.deleteEvents(app.id);
    await store.deleteApplication(app.id);
    await store.deleteEvents(app.id);
  }

  return {
    async openJobs() { return { jobs: (await store.listJobs(true)).map(publicJob), retention_days: retentionDays }; },
    async allJobs() { return { jobs: (await store.listJobs(false)).map((j) => ({ ...publicJob(j), open: j.open })), retention_days: retentionDays }; },
    async addJob(input) {
      const row = { ...input, id: newId(), createdAt: now() };
      await store.insertJob(row);
      return { ...publicJob(row), open: true };
    },
    async setOpen(id, open) {
      await job(id);
      await store.setJobOpen(id, open);
      return { id, open };
    },

    async apply(jobId, input) {
      if (!(await job(jobId)).open) throw new ApiError(409, 'job_closed', 'This job is closed');
      const id = newId();
      const at = now();
      const personKey = sha(`${jobId}|${input.email}`);
      const cvKey = `cv/${iso(at).slice(0, 10)}/${newId()}.pdf`;
      // File first: a saved application always has its CV. A file without a row goes in cleanup().
      await store.putCv(cvKey, input.cv);
      const row = { ...input, id, jobId, personKey, cvKey, appliedAt: at };
      let first;
      try {
        for (let attempt = 1; ; attempt += 1) {
          first = await store.insertApplication(row) ? row : await store.getByPerson(personKey);
          // An application past the retention period does not count any more. Delete it and try again.
          if (first && first.appliedAt >= oldest()) break;
          if (attempt === 3) throw new ApiError(503, 'try_again', 'Please try again');
          if (first) await erase(first);
        }
      } catch (err) {
        // The answer may have been lost after the row was saved.
        if ((await store.getByPerson(personKey))?.id === id) return { received: true };
        await store.deleteCv(cvKey).catch((e) => warn('cv not deleted', e));
        throw err;
      }
      if (first.id !== id) {
        await store.deleteCv(cvKey).catch((e) => warn('cv not deleted', e));
        // One entry per day, so nobody can fill the history.
        await addEvent({ key: `${first.id}:again:${iso(at).slice(0, 10)}`, appId: first.id, kind: 'again', by: 'applicant' }).catch((e) => warn('history not written', e));
      }
      // Always the same answer. Otherwise anybody could find out who applied by trying addresses.
      return { received: true };
    },

    async applicants(jobId, page) {
      const found = await job(jobId);
      const rows = await store.listApplications({ jobId, since: oldest(), page, limit: PAGE });
      const shown = rows.slice(0, PAGE);
      const moves = await store.listEvents(shown.map((a) => a.id), 'stage');
      return {
        job: { ...publicJob(found), open: found.open },
        applicants: shown.map((a) => ({ id: a.id, name: a.name, stage: stageOf(moves.filter((e) => e.appId === a.id)).stage, applied_at: iso(a.appliedAt) })),
        page,
        has_more: rows.length > PAGE,
      };
    },
    async applicant(id) {
      const a = await applicant(id);
      const events = await store.listEvents([id]);
      const last = stageOf(events);
      return {
        id, job_id: a.jobId, name: a.name, email: a.email, message: a.message, stage: last.stage, version: last.version,
        applied_at: iso(a.appliedAt), deleted_after: iso(a.appliedAt + retentionDays * DAY),
        history: events.map((e) => ({ kind: e.kind, ...(e.kind === 'stage' && { stage: e.stage }), ...(e.note && { note: e.note }), by: e.by, at: iso(e.at) })),
      };
    },
    async cv(id) { return store.getCv((await applicant(id)).cvKey); },

    // The stage is the event with the highest number. Two people who saw the same number both try to
    // write the next one, and the unique event_key lets one through.
    async move(id, { stage, version }, staff) {
      await applicant(id);
      const last = stageOf(await store.listEvents([id]));
      const conflict = (now_) => new ApiError(409, 'moved_already', `Somebody else moved this applicant to "${now_.stage}". Look again before you move them`);
      if (last.version !== version) throw conflict(last);
      if (last.stage === stage) throw new ApiError(409, 'same_stage', `The applicant is already in "${stage}"`);
      const next = version + 1;
      if (!await addEvent({ key: `${id}:${next}`, appId: id, kind: 'stage', version: next, stage, by: staff })) throw conflict(stageOf(await store.listEvents([id])));
      return { id, stage, version: next };
    },
    async note(id, note, staff) {
      await applicant(id);
      await addEvent({ key: `${id}:n:${newId()}`, appId: id, kind: 'note', note, by: staff });
      return { id, note };
    },
    async remove(id) {
      const found = await store.getApplication(id);
      if (!found) throw new ApiError(404, 'no_applicant', 'No such applicant');
      await erase(found);
      return { id, deleted: true };
    },
    // Deletes a few applicants per call. Call it again while more is true. A deleted file can stay in the
    // listing for a while, so leftover files never set more: that would delete the same ones again and again.
    async cleanup() {
      const out = { deleted: 0, files_deleted: 0, failed: 0, more: false };
      const step = async (work) => { try { await work(); } catch (err) { out.failed += 1; warn('cleanup step failed', err); } };
      const rows = await store.listExpired(oldest(), BATCH);
      for (const row of rows) await step(async () => { await erase(row); out.deleted += 1; });
      // Files whose row was never saved. The whole day must be past the retention period.
      const lastDay = iso(oldest()).slice(0, 10);
      const files = rows.length ? [] : (await store.listOldestCvs(FILES)).filter((name) => /^cv\/\d{4}-\d\d-\d\d\//.test(name) && name.slice(3, 13) < lastDay);
      for (let i = 0; i < files.length; i += BATCH) {
        await Promise.all(files.slice(i, i + BATCH).map((name) => step(async () => { await store.deleteCv(name); out.files_deleted += 1; })));
      }
      // After a failure, stop. The next call tries again.
      out.more = out.failed === 0 && rows.length > 0;
      return out;
    },
  };
}
module.exports = { createHiring };
