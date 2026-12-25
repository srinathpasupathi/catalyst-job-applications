'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start, pdf, schema, ANNA, BEN } = require('./helpers');
const DAY = 86400000;
let app; let job;
before(async () => { app = await start(); });
after(() => app.stop());
beforeEach(async () => { app.reset(); job = (await staff('/staff/jobs', { title: 'Baker', place: 'Lisbon', description: 'Bread' })).json; });

const staff = (where, body, key = ANNA) => app.call(body ? 'POST' : 'GET', where, { key, body });
const apply = (extra = {}, id = job.id) => app.call('POST', `/jobs/${id}/applications`, { body: { name: 'Kim', email: 'kim@example.com', message: 'Hello', cv_base64: pdf().toString('base64'), ...extra } });
const list = async (page = 1) => (await staff(`/staff/jobs/${job.id}/applicants?page=${page}`)).json;
const first = async () => (await staff(`/staff/applicants/${(await list()).applicants[0].id}`)).json;
const rows = (table) => app.fake.rows[table];
const age = (row, days) => { row.applied_at_ms = String(Date.now() - days * DAY); };

test('every staff route needs a key, and an empty or short key never works', async () => {
  const id = 'a'.repeat(32);
  app.net.calls.length = 0;
  for (const key of [undefined, 'wrong', 'short', `${ANNA}x`]) {
    for (const [method, where] of [['GET', '/staff/jobs'], ['POST', '/staff/jobs'], ['POST', `/staff/jobs/${id}/state`], ['GET', `/staff/jobs/${id}/applicants`], ['GET', `/staff/applicants/${id}`],
      ['GET', `/staff/applicants/${id}/cv`], ['POST', `/staff/applicants/${id}/move`], ['POST', `/staff/applicants/${id}/notes`], ['POST', `/staff/applicants/${id}/delete`], ['POST', '/staff/cleanup']]) {
      assert.equal((await app.call(method, where, { key })).status, 401, `${where} with ${key}`);
    }
  }
  assert.equal(app.net.calls.length, 0);
});

test('apply, look, download the same bytes', async () => {
  assert.deepEqual((await apply()).json, { received: true });
  const person = await first();
  assert.equal(person.email, 'kim@example.com');
  assert.equal(person.stage, 'new');
  const file = await staff(`/staff/applicants/${person.id}/cv`);
  assert.deepEqual(file.bytes, pdf());
  assert.match(file.headers.get('content-disposition'), /^attachment; filename="cv-[0-9a-f]{8}\.pdf"$/);
  assert.equal(file.headers.get('x-content-type-options'), 'nosniff');
});

test('the public job list has nothing about applicants', async () => {
  await apply({ name: 'Secret Name' });
  const shown = await app.call('GET', '/jobs');
  assert.deepEqual(Object.keys(shown.json), ['jobs', 'retention_days']);
  assert.deepEqual(Object.keys(shown.json.jobs[0]), ['id', 'title', 'place', 'description']);
  for (const where of [`/jobs/${job.id}/applications`, `/jobs/${job.id}/applicants`]) assert.equal((await app.call('GET', where)).status, 404);
});

test('a closed job is not listed and takes no applications', async () => {
  await staff(`/staff/jobs/${job.id}/state`, { open: false });
  assert.equal((await app.call('GET', '/jobs')).json.jobs.length, 0);
  assert.equal((await apply()).status, 409);
  assert.equal(app.fake.objects.size, 0);
  await staff(`/staff/jobs/${job.id}/state`, { open: true });
  assert.equal((await apply()).status, 201);
});

test('the same person twice: one application, the same answer, the first CV stays', async () => {
  const one = await apply();
  const two = await apply({ email: ' KIM@Example.com ', name: 'Other', cv_base64: pdf('second').toString('base64') });
  assert.deepEqual([two.status, two.json], [one.status, one.json]);
  await apply();
  assert.equal(rows('JaApplications').length, 1);
  assert.equal(app.fake.objects.size, 1);
  const person = await first();
  assert.equal(person.name, 'Kim');
  assert.deepEqual(person.history.map((h) => h.kind), ['again']);
  assert.deepEqual((await staff(`/staff/applicants/${person.id}/cv`)).bytes, pdf());
});

test('20 applications of one person at once leave one application and one file', async () => {
  const all = await Promise.all(Array.from({ length: 20 }, () => apply()));
  assert.ok(all.every((r) => [201, 429].includes(r.status)) && all.some((r) => r.status === 201));
  assert.equal(rows('JaApplications').length, 1);
  assert.deepEqual([...app.fake.objects.keys()], [rows('JaApplications')[0].cv_key]);
});

test('one person can apply for two jobs', async () => {
  const other = (await staff('/staff/jobs', { title: 'Driver', place: 'Porto', description: 'Van' })).json;
  await apply(); await apply({}, other.id);
  assert.equal(rows('JaApplications').length, 2);
});

test('a lost answer after the row was saved is not a second application', async () => {
  let dropped = 0;
  app.fake.hook = (c) => (c.path.endsWith('/table/JaApplications/row') && dropped++ === 0 ? { dropAfter: true } : undefined);
  assert.equal((await apply()).status, 201);
  assert.ok(dropped > 1);
  assert.equal(app.fake.objects.size, 1);
  assert.deepEqual((await first()).history, []);
});

test('if the row cannot be saved, the file goes and the person can try again', async () => {
  app.fake.hook = (c) => (c.path.endsWith('/table/JaApplications/row') ? { status: 500, body: { status: 'failure', data: { error_code: 'INTERNAL_SERVER_ERROR', message: 'x' } } } : undefined);
  const log = console.error; console.error = () => {};
  try { assert.equal((await apply()).status, 500); } finally { console.error = log; }
  assert.equal(app.fake.objects.size, 0);
  app.fake.hook = () => undefined;
  assert.equal((await apply()).status, 201);
  assert.equal(rows('JaApplications').length, 1);
});

test('a CV is checked by its content and size', async () => {
  const send = async (bytes) => (await apply({ cv_base64: bytes.toString('base64') })).status;
  assert.equal(await send(Buffer.from('<html><script>alert(1)</script>%%EOF')), 415);
  assert.equal(await send(Buffer.concat([Buffer.from('MZ\0'), pdf()])), 415);
  assert.equal(await send(Buffer.from('%PDF-1.4 cut off')), 422);
  const big = (size) => { const b = Buffer.alloc(size, 32); b.write('%PDF-1.7\n'); b.write('%%EOF\n', size - 6); return b; };
  assert.equal(await send(big(3 * 1024 * 1024 + 1)), 413);
  assert.equal(await send(big(5 * 1024 * 1024)), 413);
  assert.equal((await apply({ cv_base64: 'not base64!' })).status, 400);
  assert.equal(app.fake.objects.size, 0);
  assert.equal(await send(big(3 * 1024 * 1024)), 201);
});

test('more than 5 uploads at once are sent away before they fill the memory', async () => {
  const http = require('node:http');
  const slow = Array.from({ length: 5 }, () => {
    const req = http.request(`${app.url}/jobs/${job.id}/applications`, { method: 'POST' });
    const answer = new Promise((done) => req.on('response', (r) => { r.resume(); done(r.statusCode); }));
    req.write('{');
    return { req, answer };
  });
  await new Promise((r) => setTimeout(r, 50));
  const sixth = await apply();
  assert.deepEqual([sixth.status, sixth.json.error.code], [429, 'busy']);
  slow.forEach(({ req }) => req.end());
  assert.deepEqual(await Promise.all(slow.map((x) => x.answer)), [400, 400, 400, 400, 400]);
  assert.equal((await apply()).status, 201);
});

test('hostile text stays text, and file names are never used', async () => {
  const name = '"><script>alert(1)</script>\u202Efdp.exe';
  await apply({ name, message: "'; DELETE FROM JaApplications\u0000", file_name: '../../etc/passwd' });
  const person = await first();
  assert.equal(person.name, '"><script>alert(1)</script>fdp.exe');
  assert.equal(person.message, "'; DELETE FROM JaApplications");
  assert.match(rows('JaApplications')[0].cv_key, /^cv\/\d{4}-\d\d-\d\d\/[0-9a-f]{32}\.pdf$/);
  assert.ok(!JSON.stringify(app.fake.rows).includes('passwd'));
});

test('bad input gets 400 and saves nothing', async () => {
  for (const extra of [{ name: '' }, { name: 5 }, { name: 'x'.repeat(81) }, { email: 'nobody' }, { email: 'a@b' }, { email: 'a@b.c, d@e.f' }, { message: 'x'.repeat(2001) }, { cv_base64: undefined }]) {
    assert.equal((await apply(extra)).status, 400, JSON.stringify(extra).slice(0, 40));
  }
  assert.equal((await app.call('POST', `/jobs/${job.id}/applications`, { raw: '{' })).status, 400);
  assert.equal((await app.call('POST', `/jobs/${job.id}/applications`, { raw: 'null' })).status, 400);
  assert.equal((await apply({}, 'b'.repeat(32))).status, 404);
  assert.equal(app.fake.objects.size, 0);
});

test('two staff members move one applicant at once: one wins, the other is told', async () => {
  await apply();
  const { id } = await first();
  for (let version = 0; version < 5; version += 1) {
    const stages = version % 2 ? ['offer', 'declined'] : ['screening', 'interview'];
    const both = await Promise.all([staff(`/staff/applicants/${id}/move`, { stage: stages[0], version }), staff(`/staff/applicants/${id}/move`, { stage: stages[1], version }, BEN)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    const winner = both.find((r) => r.status === 200).json;
    const now = await first();
    assert.deepEqual([now.stage, now.version], [winner.stage, version + 1]);
    assert.equal((await list()).applicants[0].stage, winner.stage);
  }
  assert.equal((await staff(`/staff/applicants/${id}/move`, { stage: 'hired', version: 2 })).status, 409);
  assert.equal((await staff(`/staff/applicants/${id}/move`, { stage: 'hired', version: 9 })).status, 409);
  assert.equal((await first()).history.length, 5);
});

test('a move that is saved between the check and the insert of another one wins', async () => {
  await apply();
  const { id } = await first();
  let done = false;
  app.fake.hook = (c) => {
    if (!done && c.path.endsWith('/table/JaEvents/row')) {
      done = true;
      rows('JaEvents').push({ ROWID: '1', event_key: `${id}:1`, app_key: id, kind: 'stage', version_no: '1', stage: 'declined', done_by: 'ben', done_at_ms: String(Date.now()), event_token: 'b'.repeat(32) });
    }
    return undefined;
  };
  const late = await staff(`/staff/applicants/${id}/move`, { stage: 'offer', version: 0 });
  assert.equal(late.status, 409);
  assert.match(late.json.error.message, /"declined"/);
  assert.deepEqual([(await first()).stage, rows('JaEvents').length], ['declined', 1]);
});

test('a move whose answer was lost still counts as mine', async () => {
  await apply();
  const { id } = await first();
  let dropped = 0;
  app.fake.hook = (c) => (c.path.endsWith('/table/JaEvents/row') && dropped++ === 0 ? { dropAfter: true } : undefined);
  assert.equal((await staff(`/staff/applicants/${id}/move`, { stage: 'offer', version: 0 })).status, 200);
  assert.ok(dropped > 1);
  assert.equal((await first()).history.length, 1);
});

test('notes and moves are in the history with name and order', async () => {
  await apply();
  const { id } = await first();
  await staff(`/staff/applicants/${id}/notes`, { note: 'Called.\nGood talk' });
  await staff(`/staff/applicants/${id}/move`, { stage: 'interview', version: 0 }, BEN);
  assert.deepEqual((await first()).history.map((h) => [h.kind, h.by, h.stage || h.note]), [['note', 'anna', 'Called.\nGood talk'], ['stage', 'ben', 'interview']]);
  assert.equal((await staff(`/staff/applicants/${id}/move`, { stage: 'best', version: 1 })).status, 400);
  assert.equal((await staff(`/staff/applicants/${id}/notes`, { note: ' ' })).status, 400);
});

test('deleting removes file, notes and row, and can be repeated after a failure', async () => {
  await apply();
  const { id } = await first();
  await staff(`/staff/applicants/${id}/notes`, { note: 'x' });
  let failed = false;
  app.fake.hook = (c) => { if (!failed && c.path.endsWith('/query') && /DELETE FROM JaEvents/.test(c.body)) { failed = true; return { status: 500, body: {} }; } return undefined; };
  const log = console.error; console.error = () => {};
  try { assert.equal((await staff(`/staff/applicants/${id}/delete`, { confirm: true })).status, 500); } finally { console.error = log; }
  assert.equal(rows('JaApplications').length, 1);
  assert.equal((await staff(`/staff/applicants/${id}/delete`, { confirm: true })).status, 200);
  assert.deepEqual([rows('JaApplications').length, rows('JaEvents').length, app.fake.objects.size], [0, 0, 0]);
  assert.equal((await staff(`/staff/applicants/${id}`)).status, 404);
  assert.equal((await apply()).status, 201);
});

test('a note that is saved during a deletion does not stay behind', async () => {
  await apply();
  const { id } = await first();
  // The applicant disappears between the check and the insert of the note.
  app.fake.hook = (c) => { if (c.path.endsWith('/table/JaEvents/row')) app.fake.rows.JaApplications.length = 0; return undefined; };
  assert.equal((await staff(`/staff/applicants/${id}/notes`, { note: 'late' })).status, 404);
  assert.equal(rows('JaEvents').length, 0);
});

test('a note that arrives between the two passes of a deletion goes too', async () => {
  await apply();
  const { id } = await first();
  app.fake.hook = (c) => {
    if (c.path.endsWith('/query') && /DELETE FROM JaApplications/.test(c.body)) rows('JaEvents').push({ ROWID: '1', event_key: 'late', app_key: id, kind: 'note' });
    return undefined;
  };
  await staff(`/staff/applicants/${id}/delete`, { confirm: true });
  assert.equal(rows('JaEvents').length, 0);
});

test('after the retention period applicants are hidden at once and deleted by cleanup', async () => {
  for (let i = 0; i < 13; i += 1) await apply({ email: `p${i}@example.com` });
  for (const row of rows('JaApplications').slice(0, 12)) age(row, 181);
  age(rows('JaApplications')[12], 179);
  const old = rows('JaApplications')[0].app_key;
  assert.equal((await list()).applicants.length, 1);
  assert.equal((await staff(`/staff/applicants/${old}`)).status, 404);
  assert.equal((await staff(`/staff/applicants/${old}/cv`)).status, 404);
  const a = (await staff('/staff/cleanup', {})).json;
  const b = (await staff('/staff/cleanup', {})).json;
  const c = (await staff('/staff/cleanup', {})).json;
  assert.deepEqual([a.deleted, a.more, b.deleted, b.more, c.deleted, c.more], [10, true, 2, true, 0, false]);
  assert.deepEqual([rows('JaApplications').length, app.fake.objects.size], [1, 1]);
});

test('an expired application does not block a new one', async () => {
  await apply();
  const old = rows('JaApplications')[0];
  age(old, 200);
  assert.equal((await apply({ name: 'Kim again' })).status, 201);
  assert.equal((await list()).applicants[0].name, 'Kim again');
  assert.deepEqual([...app.fake.objects.keys()], [rows('JaApplications')[0].cv_key]);
});

test('cleanup deletes files without a row only when their day is past the period', async () => {
  const name = (days) => `cv/${new Date(Date.now() - days * DAY).toISOString().slice(0, 10)}/${'c'.repeat(32)}.pdf`;
  for (const days of [182, 180, 1]) app.fake.objects.set(name(days), { body: pdf() });
  assert.equal((await staff('/staff/cleanup', {})).json.files_deleted, 1);
  assert.deepEqual([...app.fake.objects.keys()].sort(), [name(180), name(1)].sort());
});

test('an address with an apostrophe is accepted, one with quotes or brackets is not', async () => {
  assert.equal((await apply({ email: "Kim.O'Example@example.com" })).status, 201);
  assert.equal((await first()).email, "kim.o'example@example.com");
  for (const email of ['"kim"@example.com', '<kim@example.com>', "kim@exam'ple.com"]) assert.equal((await apply({ email })).status, 400, email);
});

test('files without a row go in one call, and files that are still listed do not cause more calls', async () => {
  const name = (i) => `cv/2020-01-${String(i + 10)}/${'c'.repeat(32)}.pdf`;
  for (let i = 0; i < 12; i += 1) app.fake.objects.set(name(i), { body: pdf() });
  await apply();
  const all = new Map(app.fake.objects);
  const a = (await staff('/staff/cleanup', {})).json;
  assert.deepEqual([a.files_deleted, a.more, app.fake.objects.size], [12, false, 1]);
  // Stratus can list a deleted file for a while.
  for (const [key, value] of all) app.fake.objects.set(key, value);
  assert.equal((await staff('/staff/cleanup', {})).json.more, false);
  assert.deepEqual([...app.fake.objects.keys()], [rows('JaApplications')[0].cv_key]);
});

test('pages of 20, in the order of applying, without any score', async () => {
  for (let i = 0; i < 21; i += 1) { await apply({ name: `P${i}`, email: `p${i}@example.com` }); rows('JaApplications')[i].applied_at_ms = String(Date.now() - 100000 + i); }
  const one = await list(1); const two = await list(2);
  assert.deepEqual([...one.applicants, ...two.applicants].map((a) => a.name), Array.from({ length: 21 }, (_, i) => `P${i}`));
  assert.deepEqual([one.has_more, two.has_more], [true, false]);
  assert.deepEqual(Object.keys(one.applicants[0]), ['id', 'name', 'stage', 'applied_at']);
});

test('a missing setting closes the app, and a busy Data Store gives 429', async () => {
  for (const days of ['', '0', 'abc']) {
    process.env.JA_RETENTION_DAYS = days;
    assert.equal((await app.call('GET', '/jobs')).json.error.code, 'not_configured');
  }
  process.env.JA_RETENTION_DAYS = '180';
  app.fake.hook = () => ({ status: 429, body: { status: 'failure', data: { error_code: 'TOO_MANY_REQUESTS', message: 'x' } } });
  assert.equal((await app.call('GET', '/jobs')).status, 429);
});

test('pages allow only their own script, and never write HTML from data', async () => {
  for (const where of ['/', '/staff']) {
    const r = await app.call('GET', where);
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'; script-src 'sha256-/);
    assert.doesNotMatch(r.bytes.toString(), /innerHTML|insertAdjacentHTML|document\.write| on\w+="/);
  }
});

test('the tables in the README fit the code, and the app is always passed on', () => {
  assert.deepEqual(Object.keys(schema), ['JaJobs', 'JaApplications', 'JaEvents']);
  assert.ok(schema.JaApplications.person_key.unique && schema.JaEvents.event_key.unique);
  const store = fs.readFileSync(path.join(__dirname, '../functions/job_applications/lib/store.js'), 'utf8');
  assert.match(store, /zcAuth\.init\(req, \{ scope: 'admin' \}\)/);
  assert.match(store, /new Datastore\(app\)/);
  assert.match(store, /new Stratus\(app\)/);
});
