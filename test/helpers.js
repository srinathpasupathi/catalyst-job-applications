'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { installFakeHttps, CATALYST_HEADERS } = require('./fake-https');
const { createFake, schemaFromReadme } = require('./fake-catalyst');
const ANNA = 'test-key-of-anna-1234567890';
const BEN = 'test-key-of-ben-1234567890';
const hash = (t) => createHash('sha256').update(t).digest('hex');
const schema = schemaFromReadme(fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8'));
const pdf = (text = 'made-up') => Buffer.from(`%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n% ${text}\ntrailer<</Root 1 0 R>>\n%%EOF\n`);

async function start(port = 0) {
  process.env.JA_STAFF_KEYS = `anna:${hash(ANNA)},ben:${hash(BEN)},zoe:${hash('')},max:${hash('short')}`;
  process.env.JA_BUCKET = 'test-bucket';
  process.env.JA_RETENTION_DAYS = '180';
  const app = { fake: createFake(schema) };
  const net = installFakeHttps((c) => app.fake.respond(c));
  const handler = require('../functions/job_applications');
  // Catalyst adds these headers to each request. A browser does not send them.
  const server = http.createServer((req, res) => { Object.assign(req.headers, CATALYST_HEADERS); return handler(req, res); });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  app.url = `http://127.0.0.1:${server.address().port}`;
  app.net = net;
  app.reset = () => { app.fake = createFake(schema); net.calls.length = 0; };
  app.stop = () => { net.restore(); server.closeAllConnections(); server.close(); };
  app.call = async (method, where, { body, key, raw } = {}) => {
    const r = await fetch(app.url + where, { method, body: raw ?? (body && JSON.stringify(body)), headers: key ? { 'x-staff-key': key } : {} });
    const bytes = Buffer.from(await r.arrayBuffer());
    return { status: r.status, headers: r.headers, bytes, json: /json/.test(r.headers.get('content-type')) ? JSON.parse(bytes) : null };
  };
  return app;
}
module.exports = { start, pdf, schema, ANNA, BEN };
