'use strict';
// Input checks. No Catalyst here.
const { ApiError } = require('./errors');
const MAX_CV_BYTES = 3 * 1024 * 1024;
const STAGES = ['new', 'screening', 'interview', 'offer', 'hired', 'declined', 'withdrawn'];
const bad = (code, message) => new ApiError(400, code, message);

// Marks that turn the reading direction around can make a name or an address look like another one.
const DIRECTION = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

function text(body, field, max, { optional = false, lines = false } = {}) {
  const value = body?.[field] ?? (optional ? '' : undefined);
  if (typeof value !== 'string') throw bad('bad_input', `${field} must be text`);
  let clean = value.toWellFormed().normalize('NFC').replace(DIRECTION, '');
  clean = lines
    ? clean.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n\t]/gu, ' ').trim()
    : clean.replace(/[\p{Cc}\s]+/gu, ' ').trim();
  if ((!clean && !optional) || clean.length > max) throw bad('bad_input', `${field} needs ${optional ? 0 : 1} to ${max} characters`);
  return clean;
}

function readJob(body) {
  return { title: text(body, 'title', 120), place: text(body, 'place', 80), description: text(body, 'description', 5000, { lines: true }) };
}

function readApplication(body) {
  const name = text(body, 'name', 80);
  // One case, so that Kim@... and kim@... are the same person.
  const email = text(body, 'email', 120).toLowerCase();
  if (email.length > 120 || !/^[^\s@<>",;:\\()[\]]+@[^\s@<>"',;:\\()[\]]+\.[^\s@<>"',;:\\()[\].]+$/u.test(email)) throw bad('bad_email', 'Check the email address');
  const message = text(body, 'message', 2000, { optional: true, lines: true });
  if (typeof body.cv_base64 !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.cv_base64)) throw bad('bad_cv', 'cv_base64 must be a PDF in base64');
  return { name, email, message, cv: readPdf(Buffer.from(body.cv_base64, 'base64')) };
}

// The bytes decide, not the name or the type that the browser sent.
function readPdf(file) {
  if (file.length > MAX_CV_BYTES) throw new ApiError(413, 'too_large', 'The CV can have 3 MB at most');
  if (!/^%PDF-[12]\.\d/.test(file.toString('latin1', 0, 8))) throw new ApiError(415, 'not_a_pdf', 'Send the CV as a PDF');
  if (!file.subarray(-1024).includes('%%EOF')) throw new ApiError(422, 'broken_pdf', 'The PDF is not complete');
  return file;
}

function readMove(body) {
  if (!STAGES.includes(body?.stage)) throw bad('bad_stage', `stage must be one of ${STAGES.join(', ')}`);
  if (!Number.isInteger(body.version) || body.version < 0 || body.version > 9999) throw bad('bad_version', 'version must be the number you got with the applicant');
  return { stage: body.stage, version: body.version };
}
const readNote = (body) => text(body, 'note', 1000, { lines: true });
function readOpen(body) {
  if (typeof body?.open !== 'boolean') throw bad('bad_input', 'open must be true or false');
  return body.open;
}
function readPage(params) {
  const page = Number(params.get('page') || 1);
  if (!Number.isInteger(page) || page < 1 || page > 1000) throw bad('bad_page', 'page must be from 1 to 1000');
  return page;
}
module.exports = { readJob, readApplication, readMove, readNote, readOpen, readPage, STAGES, MAX_CV_BYTES };
