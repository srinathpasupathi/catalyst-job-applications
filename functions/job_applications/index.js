'use strict';
const { createHash, timingSafeEqual } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { ApiError } = require('./lib/errors');
const { readJob, readApplication, readMove, readNote, readOpen, readPage } = require('./lib/input');
const { connect } = require('./lib/store');
const { createHiring } = require('./lib/hiring');

// CVs are held in memory while they are checked. More than this at once in one instance get 429.
const MAX_UPLOADS = 5;
let uploads = 0;

const PAGES = { '/': page('index.html'), '/staff': page('staff.html') };

// Only the script and the style in our own file may run, so text that somebody typed never can.
function page(name) {
  const html = fs.readFileSync(path.join(__dirname, 'public', name), 'utf8');
  const allow = (tag) => `'sha256-${createHash('sha256').update(html.split(`<${tag}>`)[1].split(`</${tag}>`)[0]).digest('base64')}'`;
  return {
    html,
    csp: `default-src 'none'; script-src ${allow('script')}; style-src ${allow('style')}; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'`,
  };
}

module.exports = async (req, res) => {
  try {
    await route(req, res);
  } catch (err) {
    if (err instanceof ApiError) return json(res, err.status, { error: { code: err.code, message: err.message } });
    if (err?.statusCode === 429) return json(res, 429, { error: { code: 'busy', message: 'Too many requests. Try again shortly' } });
    // Chosen fields only. SDK errors can carry request headers or a raw reply.
    console.error('job_applications failed', { status: err?.statusCode, code: err?.code, name: err?.name });
    return json(res, 500, { error: { code: 'internal', message: 'Something went wrong' } });
  }
};

async function route(req, res) {
  const url = new URL(`http://local${req.url}`);
  const where = url.pathname.replace(/\/+$/, '') || '/';
  const at = (method, pattern) => (req.method === method ? pattern.exec(where) : null);
  const hiring = async () => {
    const days = Number(process.env.JA_RETENTION_DAYS);
    if (!process.env.JA_BUCKET) throw new ApiError(500, 'not_configured', 'JA_BUCKET is not set');
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new ApiError(500, 'not_configured', 'JA_RETENTION_DAYS must be from 1 to 3650');
    return createHiring({ store: await connect(req, process.env.JA_BUCKET), retentionDays: days });
  };
  const small = () => body(req, 32 * 1024);
  let m;

  if (req.method === 'GET' && Object.hasOwn(PAGES, where)) {
    return send(res, 200, 'text/html; charset=utf-8', PAGES[where].html, { 'Content-Security-Policy': PAGES[where].csp, 'Referrer-Policy': 'no-referrer' });
  }
  if (at('GET', /^\/jobs$/)) return json(res, 200, await (await hiring()).openJobs());
  if ((m = at('POST', /^\/jobs\/([0-9a-f]{32})\/applications$/))) {
    if (uploads >= MAX_UPLOADS) throw new ApiError(429, 'busy', 'Too many applications at this moment. Try again shortly');
    uploads += 1;
    try {
      const input = readApplication(await body(req, 4.2 * 1024 * 1024));
      return json(res, 201, await (await hiring()).apply(m[1], input));
    } finally { uploads -= 1; }
  }

  if (where.startsWith('/staff/')) {
    const staff = staffName(req);
    if (at('GET', /^\/staff\/jobs$/)) return json(res, 200, await (await hiring()).allJobs());
    if (at('POST', /^\/staff\/jobs$/)) {
      const input = readJob(await small());
      return json(res, 201, await (await hiring()).addJob(input));
    }
    if ((m = at('POST', /^\/staff\/jobs\/([0-9a-f]{32})\/state$/))) {
      const open = readOpen(await small());
      return json(res, 200, await (await hiring()).setOpen(m[1], open));
    }
    if ((m = at('GET', /^\/staff\/jobs\/([0-9a-f]{32})\/applicants$/))) {
      const page = readPage(url.searchParams);
      return json(res, 200, await (await hiring()).applicants(m[1], page));
    }
    if ((m = at('GET', /^\/staff\/applicants\/([0-9a-f]{32})$/))) return json(res, 200, await (await hiring()).applicant(m[1]));
    if ((m = at('GET', /^\/staff\/applicants\/([0-9a-f]{32})\/cv$/))) {
      // Always a download with a name of our own, never shown inside this site.
      return send(res, 200, 'application/pdf', await (await hiring()).cv(m[1]), {
        'Content-Disposition': `attachment; filename="cv-${m[1].slice(0, 8)}.pdf"`, 'Content-Security-Policy': "default-src 'none'; sandbox",
      });
    }
    if ((m = at('POST', /^\/staff\/applicants\/([0-9a-f]{32})\/move$/))) {
      const input = readMove(await small());
      return json(res, 200, await (await hiring()).move(m[1], input, staff));
    }
    if ((m = at('POST', /^\/staff\/applicants\/([0-9a-f]{32})\/notes$/))) {
      const note = readNote(await small());
      return json(res, 201, await (await hiring()).note(m[1], note, staff));
    }
    if ((m = at('POST', /^\/staff\/applicants\/([0-9a-f]{32})\/delete$/))) return json(res, 200, await (await hiring()).remove(m[1]));
    if (at('POST', /^\/staff\/cleanup$/)) return json(res, 200, await (await hiring()).cleanup());
  }
  throw new ApiError(404, 'no_route', 'No such address');
}

// JA_STAFF_KEYS is "name:sha256,name:sha256". If it is missing, the staff routes stay closed.
function staffName(req) {
  const key = String(req.headers['x-staff-key'] || '');
  const given = createHash('sha256').update(key).digest();
  let found;
  for (const entry of (process.env.JA_STAFF_KEYS || '').split(',')) {
    const [, name, hash] = /^([a-z]{1,30}):([0-9a-f]{64})$/.exec(entry.trim()) || [];
    if (hash && timingSafeEqual(given, Buffer.from(hash, 'hex'))) found = name;
  }
  // The length check keeps the hash of an empty or very short key from opening this page.
  if (!found || key.length < 24) throw new ApiError(401, 'unauthorized', 'Send a valid x-staff-key header');
  return found;
}

async function body(req, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= max) chunks.push(chunk); else chunks.length = 0;
  }
  if (size > max) throw new ApiError(413, 'too_large', 'The request is too large');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ApiError(400, 'bad_json', 'The body is not valid JSON'); }
}
function send(res, status, type, content, more = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(content), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...more });
  res.end(content);
}
const json = (res, status, value) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
