import { Hono } from 'hono';
import { z } from 'zod';
import { audit } from '../db/audit';
import type { FormRow } from '../db/forms';
import { deleteSubmissions, getSubmission, iterateSubmissions, listSubmissions, setSpamFlag, toSubmissionDTO } from '../db/submissions';
import type { AppEnv } from '../env';
import { collectColumns, csvHeader, csvRow } from '../lib/csv';
import { HttpError, ok } from '../lib/http';
import { parseJson } from '../lib/validate';
import { requireSession } from '../middleware/auth';
import { ownedForm } from './forms';

const DEFAULT_PAGE = 25;
const MAX_PAGE = 100;

const spamSchema = z.object({ isSpam: z.boolean() });
const bulkDeleteSchema = z.object({ ids: z.array(z.string().min(1).max(40)).min(1).max(500) });

export function pageQuery(query: (key: string) => string | undefined) {
  const limit = Math.min(MAX_PAGE, Math.max(1, Number(query('limit') ?? DEFAULT_PAGE) || DEFAULT_PAGE));
  const q = query('q')?.trim().slice(0, 100) || null;
  return { spam: query('spam') === '1' || query('spam') === 'true', limit, cursor: query('cursor') ?? null, query: q };
}

function safeFilename(name: string): string {
  return name.replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'form';
}

/** Two passes over the rows: one for the column set, one to stream CSV lines. Memory stays flat. */
function csvStream(db: D1Database, form: FormRow, spam: boolean): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        const keys: { data: Record<string, string> }[] = [];
        for await (const row of iterateSubmissions(db, form.id, spam)) keys.push({ data: Object.fromEntries(Object.keys(toSubmissionDTO(row).data).map((k) => [k, ''])) });
        const columns = collectColumns(keys);
        controller.enqueue(encoder.encode('﻿' + csvHeader(columns))); // BOM so Excel reads UTF-8
        for await (const row of iterateSubmissions(db, form.id, spam)) controller.enqueue(encoder.encode(csvRow(columns, toSubmissionDTO(row))));
        controller.close();
      } catch (err) {
        console.error('csv_export_failed', { formId: form.id, error: err instanceof Error ? err.message : String(err) });
        controller.error(err);
      }
    },
  });
}

function jsonStream(db: D1Database, form: FormRow, spam: boolean): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        controller.enqueue(encoder.encode(`{"form":${JSON.stringify({ id: form.id, name: form.name })},"submissions":[`));
        let first = true;
        for await (const row of iterateSubmissions(db, form.id, spam)) {
          controller.enqueue(encoder.encode((first ? '' : ',') + JSON.stringify(toSubmissionDTO(row))));
          first = false;
        }
        controller.enqueue(encoder.encode(']}'));
        controller.close();
      } catch (err) {
        console.error('json_export_failed', { formId: form.id, error: err instanceof Error ? err.message : String(err) });
        controller.error(err);
      }
    },
  });
}

export const submissionRoutes = new Hono<AppEnv>();
submissionRoutes.use('*', requireSession);

submissionRoutes.get('/:formId/submissions', async (c) => {
  const form = await ownedForm(c.env.DB, c.get('user').id, c.req.param('formId'));
  const page = await listSubmissions(c.env.DB, form.id, pageQuery((k) => c.req.query(k)));
  return ok(c, { items: page.items.map(toSubmissionDTO), nextCursor: page.nextCursor });
});

submissionRoutes.get('/:formId/submissions/:submissionId', async (c) => {
  const form = await ownedForm(c.env.DB, c.get('user').id, c.req.param('formId'));
  const row = await getSubmission(c.env.DB, form.id, c.req.param('submissionId'));
  if (!row) throw new HttpError(404, 'not_found', 'Submission not found.');
  return ok(c, toSubmissionDTO(row));
});

submissionRoutes.patch('/:formId/submissions/:submissionId', async (c) => {
  const form = await ownedForm(c.env.DB, c.get('user').id, c.req.param('formId'));
  const { isSpam } = await parseJson(c, spamSchema);
  const changed = await setSpamFlag(c.env.DB, form.id, c.req.param('submissionId'), isSpam);
  if (!changed) throw new HttpError(404, 'not_found', 'Submission not found.');
  return ok(c, { id: c.req.param('submissionId'), isSpam });
});

submissionRoutes.post('/:formId/submissions/delete', async (c) => {
  const user = c.get('user');
  const form = await ownedForm(c.env.DB, user.id, c.req.param('formId'));
  const { ids } = await parseJson(c, bulkDeleteSchema);
  const deleted = await deleteSubmissions(c.env.DB, form.id, ids);
  await audit(c.env.DB, user.id, 'submissions.deleted', `${form.id}: ${deleted}`);
  return ok(c, { deleted });
});

submissionRoutes.get('/:formId/export', async (c) => {
  const user = c.get('user');
  const form = await ownedForm(c.env.DB, user.id, c.req.param('formId'));
  const format = c.req.query('format') === 'json' ? 'json' : 'csv';
  const spam = c.req.query('spam') === '1';
  await audit(c.env.DB, user.id, 'submissions.exported', `${form.id} as ${format}`);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `${safeFilename(form.name)}-${spam ? 'spam-' : ''}${stamp}.${format}`;
  const body = format === 'csv' ? csvStream(c.env.DB, form, spam) : jsonStream(c.env.DB, form, spam);
  return new Response(body, {
    headers: {
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
  });
});
