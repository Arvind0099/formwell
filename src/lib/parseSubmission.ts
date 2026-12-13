import type { SubmissionData } from '../db/submissions';

export const SUBMISSION_LIMITS = Object.freeze({
  maxBodyBytes: 64 * 1024,
  maxFields: 100,
  maxKeyLength: 100,
  maxValueLength: 10_000,
});

export interface SubmissionMeta {
  next: string | null;
  subject: string | null;
  honeypot: string;
  turnstileToken: string | null;
}

export interface ParsedSubmission {
  fields: SubmissionData;
  meta: SubmissionMeta;
}

export class SubmissionParseError extends Error {
  constructor(
    readonly status: 400 | 413 | 415,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'SubmissionParseError';
  }
}

const HONEYPOT_FIELDS = ['_gotcha', '_honeypot'];
const DROPPED_FIELDS = new Set(['_next', '_subject', ...HONEYPOT_FIELDS, 'cf-turnstile-response', 'g-recaptcha-response', 'h-captcha-response']);

function stringify(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(stringify).join(', ');
  return JSON.stringify(value);
}

const tooLarge = () => new SubmissionParseError(413, 'too_large', 'Submission is too large (64 KB max).');

/** Reads the body as a stream and stops at the limit, so chunked uploads without Content-Length can't balloon memory. */
async function readBody(request: Request): Promise<Uint8Array> {
  const limit = SUBMISSION_LIMITS.maxBodyBytes;
  if (Number(request.headers.get('content-length') ?? '0') > limit) throw tooLarge();
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function rawEntries(request: Request): Promise<[string, string][]> {
  const type = (request.headers.get('content-type') ?? '').toLowerCase();
  const buffer = await readBody(request);
  if (type.includes('application/json')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      throw new SubmissionParseError(400, 'invalid_json', 'Body is not valid JSON.');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new SubmissionParseError(400, 'invalid_json', 'JSON body must be an object of fields.');
    }
    return Object.entries(parsed).map(([k, v]) => [k, stringify(v)]);
  }
  if (type.includes('application/x-www-form-urlencoded')) {
    return [...new URLSearchParams(new TextDecoder().decode(buffer)).entries()];
  }
  if (type.includes('multipart/form-data')) {
    const form = await new Response(buffer, { headers: { 'content-type': type } }).formData();
    const entries: [string, string][] = [];
    form.forEach((value, key) => {
      entries.push([key, typeof value === 'string' ? value : `[file not stored: ${(value as File).name}]`]);
    });
    return entries;
  }
  throw new SubmissionParseError(415, 'unsupported_type', 'Send the form as JSON, URL-encoded or multipart data.');
}

/** Parses any normal HTML form or JSON post into clean fields plus control metadata. */
export async function parseSubmission(request: Request): Promise<ParsedSubmission> {
  // Null-prototype object: field names like "constructor" or "__proto__" are stored as plain data.
  const fields: SubmissionData = Object.create(null) as SubmissionData;
  const meta: SubmissionMeta = { next: null, subject: null, honeypot: '', turnstileToken: null };
  let count = 0;
  for (const [rawKey, rawValue] of await rawEntries(request)) {
    const key = rawKey.trim().slice(0, SUBMISSION_LIMITS.maxKeyLength);
    const value = rawValue.slice(0, SUBMISSION_LIMITS.maxValueLength);
    if (!key) continue;
    if (key === '_next') meta.next = value.trim() || null;
    else if (key === '_subject') meta.subject = value.trim().slice(0, 200) || null;
    else if (HONEYPOT_FIELDS.includes(key)) meta.honeypot += value;
    else if (key === 'cf-turnstile-response') meta.turnstileToken = value || null;
    if (DROPPED_FIELDS.has(key)) continue;
    if (Object.hasOwn(fields, key)) {
      fields[key] = `${fields[key]}, ${value}`.slice(0, SUBMISSION_LIMITS.maxValueLength);
      continue;
    }
    if (++count > SUBMISSION_LIMITS.maxFields) throw new SubmissionParseError(413, 'too_many_fields', 'Too many fields (100 max).');
    fields[key] = value;
  }
  const hasContent = Object.values(fields).some((v) => v.trim() !== '');
  if (!hasContent && !meta.honeypot) throw new SubmissionParseError(400, 'empty', 'The submission has no fields.');
  return { fields, meta };
}
