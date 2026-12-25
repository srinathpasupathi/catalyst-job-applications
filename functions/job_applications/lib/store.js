'use strict';
// The only file that talks to Catalyst. All ZCQL is built here.
const { Readable } = require('node:stream');
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { Stratus } = require('@zcatalyst/stratus');

const JOBS = 'JaJobs';
const APPS = 'JaApplications';
const EVENTS = 'JaEvents';
// By default, one SELECT returns and one DELETE removes up to 300 rows.
const ROWS = 300;

const hex = (v) => { if (!/^([0-9a-f]{32}|[0-9a-f]{64})$/.test(v)) throw new Error('Unsafe key for ZCQL'); return `'${v}'`; };
const int = (v) => { if (!Number.isSafeInteger(v) || v < 0) throw new Error('Unsafe number for ZCQL'); return String(v); };

const toJob = (r) => ({ id: r.job_key, title: r.title, place: r.place, description: r.description, open: r.job_state === 'open', createdAt: Number(r.created_at_ms) });
const toApp = (r) => ({ id: r.app_key, personKey: r.person_key, jobId: r.job_key, name: r.applicant_name, email: r.email, message: r.message || '', cvKey: r.cv_key, appliedAt: Number(r.applied_at_ms) });
const toEvent = (r) => ({ key: r.event_key, appId: r.app_key, kind: r.kind, version: Number(r.version_no), stage: r.stage, note: r.note || '', by: r.done_by, at: Number(r.done_at_ms), token: r.event_token });

// Admin scope: applicants and staff have no Catalyst sign-in here. index.js checks the staff key first.
async function connect(req, bucketName) {
  const app = await zcAuth.init(req, { scope: 'admin' });
  const datastore = new Datastore(app);
  const bucket = new Stratus(app).bucket(bucketName);
  const query = async (table, zcql) => (await datastore.executeZCQLQuery(zcql) || []).map((row) => row[table]);
  // false: the unique value is taken. The caller finds out by whom.
  const insert = async (table, row) => {
    try { await datastore.table(table).insertRow(row); return true; } catch (err) {
      if (err?.code === 'DUPLICATE_VALUE') return false;
      throw err;
    }
  };
  const fileExists = async (name) => (await bucket.listPagedObjects({ prefix: name, maxKeys: 1 })).contents.length > 0;

  return {
    insertJob: (j) => insert(JOBS, { job_key: j.id, title: j.title, place: j.place, description: j.description, job_state: 'open', created_at_ms: j.createdAt }),
    getJob: async (id) => (await query(JOBS, `SELECT * FROM ${JOBS} WHERE job_key = ${hex(id)} LIMIT 1`)).map(toJob)[0],
    listJobs: async (openOnly) => (await query(JOBS, `SELECT * FROM ${JOBS}${openOnly ? " WHERE job_state = 'open'" : ''} ORDER BY created_at_ms DESC LIMIT ${ROWS}`)).map(toJob),
    setJobOpen: (id, open) => query(JOBS, `UPDATE ${JOBS} SET job_state = '${open ? 'open' : 'closed'}' WHERE job_key = ${hex(id)}`),

    // person_key is unique: one application per person and job.
    insertApplication: (a) => insert(APPS, {
      person_key: a.personKey, app_key: a.id, job_key: a.jobId, applicant_name: a.name, email: a.email,
      cv_key: a.cvKey, applied_at_ms: a.appliedAt, ...(a.message && { message: a.message }),
    }),
    getApplication: async (id) => (await query(APPS, `SELECT * FROM ${APPS} WHERE app_key = ${hex(id)} LIMIT 1`)).map(toApp)[0],
    getByPerson: async (personKey) => (await query(APPS, `SELECT * FROM ${APPS} WHERE person_key = ${hex(personKey)} LIMIT 1`)).map(toApp)[0],
    listApplications: async ({ jobId, since, page, limit }) => (await query(APPS, `SELECT * FROM ${APPS} WHERE job_key = ${hex(jobId)} AND applied_at_ms >= ${int(since)} ORDER BY applied_at_ms ASC, ROWID ASC LIMIT ${int((page - 1) * limit + 1)},${int(limit + 1)}`)).map(toApp),
    listExpired: async (before, limit) => (await query(APPS, `SELECT * FROM ${APPS} WHERE applied_at_ms < ${int(before)} LIMIT ${int(limit)}`)).map(toApp),
    deleteApplication: (id) => query(APPS, `DELETE FROM ${APPS} WHERE app_key = ${hex(id)}`),

    // event_key is unique: a stage change number exists once per applicant.
    insertEvent: (e) => insert(EVENTS, {
      event_key: e.key, app_key: e.appId, kind: e.kind, version_no: e.version, stage: e.stage,
      done_by: e.by, done_at_ms: e.at, event_token: e.token, ...(e.note && { note: e.note }),
    }),
    async listEvents(appIds, kind) {
      const all = [];
      if (!appIds.length) return all;
      for (let from = 1; ; from += ROWS) {
        const rows = await query(EVENTS, `SELECT * FROM ${EVENTS} WHERE app_key IN (${appIds.map(hex).join(',')})${kind === 'stage' ? " AND kind = 'stage'" : ''} ORDER BY done_at_ms ASC, ROWID ASC LIMIT ${from},${ROWS}`);
        all.push(...rows.map(toEvent));
        if (rows.length < ROWS) return all;
      }
    },
    async deleteEvents(appId) {
      for (;;) {
        const [row] = await query(EVENTS, `DELETE FROM ${EVENTS} WHERE app_key = ${hex(appId)}`);
        if (Number(row?.DELETED_ROWS_COUNT || 0) < ROWS) return;
      }
    },

    putCv: (name, body) => bucket.putObject(name, Readable.from([body]), { contentType: 'application/pdf', contentLength: String(body.length), overwrite: 'true' }),
    async getCv(name) {
      const chunks = [];
      for await (const chunk of await bucket.getObject(name)) chunks.push(chunk);
      return Buffer.concat(chunks);
    },
    // Safe to repeat. A missing file answers with an error, so the listing says if it is really gone.
    async deleteCv(name) {
      try { await bucket.deleteObject(name); } catch (err) {
        if (![400, 404].includes(err?.statusCode) || await fileExists(name)) throw err;
      }
    },
    // The listing is in the order of upload, not of the names. The name starts with the upload day,
    // so the oldest days come first all the same.
    listOldestCvs: async (limit) => (await bucket.listPagedObjects({ prefix: 'cv/', maxKeys: limit, orderBy: 'asc' })).contents.map((file) => file.toJSON().key),
  };
}
module.exports = { connect };
