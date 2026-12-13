import { describe, expect, it } from 'vitest';
import { parseSubmission, SubmissionParseError } from '../src/lib/parseSubmission';

function req(body: BodyInit, type: string | null, extra: Record<string, string> = {}): Request {
  const headers = new Headers(extra);
  if (type) headers.set('content-type', type);
  return new Request('https://x.test/f/abc', { method: 'POST', body, headers });
}

async function parseError(request: Request): Promise<SubmissionParseError> {
  try {
    await parseSubmission(request);
  } catch (err) {
    if (err instanceof SubmissionParseError) return err;
    throw err;
  }
  throw new Error('expected a parse error');
}

describe('parseSubmission', () => {
  it('parses url-encoded forms and extracts control fields', async () => {
    const body = new URLSearchParams({ name: 'Ana', interest: 'a', _next: 'https://site.com/ok', _subject: 'Hi', _gotcha: '' });
    body.append('interest', 'b');
    const { fields, meta } = await parseSubmission(req(body.toString(), 'application/x-www-form-urlencoded'));
    expect(fields).toEqual({ name: 'Ana', interest: 'a, b' });
    expect(meta).toEqual({ next: 'https://site.com/ok', subject: 'Hi', honeypot: '', turnstileToken: null });
  });

  it('parses JSON with mixed value types', async () => {
    const { fields } = await parseSubmission(req(JSON.stringify({ n: 3, ok: true, tags: ['a', 'b'], nested: { x: 1 }, nothing: null }), 'application/json'));
    expect(fields).toEqual({ n: '3', ok: 'true', tags: 'a, b', nested: '{"x":1}', nothing: '' });
  });

  it('parses multipart and records (but does not store) files', async () => {
    const form = new FormData();
    form.set('email', 'a@b.co');
    form.set('cv', new File(['data'], 'cv.pdf'));
    form.set('cf-turnstile-response', 'tok');
    const { fields, meta } = await parseSubmission(new Request('https://x.test', { method: 'POST', body: form }));
    expect(fields).toEqual({ email: 'a@b.co', cv: '[file not stored: cv.pdf]' });
    expect(meta.turnstileToken).toBe('tok');
  });

  it('captures honeypot values even when every visible field is empty', async () => {
    const { meta } = await parseSubmission(req('_gotcha=bot&name=', 'application/x-www-form-urlencoded'));
    expect(meta.honeypot).toBe('bot');
  });

  it('rejects empty, malformed, oversized and unsupported bodies', async () => {
    expect((await parseError(req('name=', 'application/x-www-form-urlencoded'))).code).toBe('empty');
    expect((await parseError(req('{bad', 'application/json'))).code).toBe('invalid_json');
    expect((await parseError(req('[1,2]', 'application/json'))).code).toBe('invalid_json');
    expect((await parseError(req('hello', 'text/plain'))).status).toBe(415);
    expect((await parseError(req('a=1', 'application/x-www-form-urlencoded', { 'content-length': '999999' }))).status).toBe(413);
    expect((await parseError(req(`a=${'x'.repeat(70_000)}`, 'application/x-www-form-urlencoded'))).code).toBe('too_large');
    const many = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`f${i}`, 'v']));
    expect((await parseError(req(JSON.stringify(many), 'application/json'))).code).toBe('too_many_fields');
  });

  it('truncates very long values and keys', async () => {
    const { fields } = await parseSubmission(req(JSON.stringify({ ['k'.repeat(150)]: 'v'.repeat(20_000) }), 'application/json'));
    const [key, value] = Object.entries(fields)[0]!;
    expect(key).toHaveLength(100);
    expect(value).toHaveLength(10_000);
  });
});
