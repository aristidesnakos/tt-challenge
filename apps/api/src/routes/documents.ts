import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { enqueueIngest, one, putObject, query } from '@brain/core';
import { requireScope, scopeFrom } from '../lib/scope.ts';

export const documents = new Hono();

/** Documents in scope, newest first. `status` and `error_message` are part of
 *  the payload because a failed document has to be visible to a user, not just
 *  to a log (SPEC Pillar 1 / STACK "async work fails visibly"). */
documents.get('/documents', async (c) => {
  const { orgIds } = await scopeFrom(c);
  const rows = await query(
    `select id, org_id, title, doc_type,
            to_char(source_date, 'YYYY-MM-DD') as source_date,
            status, error_message, chunk_count, origin, created_at
     from documents
     where org_id = any($1)
     order by created_at desc, title asc`,
    [orgIds],
  );
  return c.json(rows);
});

/**
 * Add a document through the product.
 *
 * The request path does storage + a row + an enqueue, and stops. Chunking and
 * embedding happen in the worker: the queue is the point of the pillar, and it
 * is also what makes the status field mean something — the user watches
 * queued → processing → ready because the work genuinely is elsewhere.
 */
documents.post('/documents', async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body) throw new HTTPException(400, { message: 'JSON body required' });

  const { org_id, title, content, doc_type, source_date } = body as Record<string, unknown>;
  if (typeof org_id !== 'string' || !org_id) {
    throw new HTTPException(400, { message: 'org_id is required' });
  }
  if (typeof title !== 'string' || !title.trim()) {
    throw new HTTPException(400, { message: 'title is required' });
  }
  if (typeof content !== 'string' || !content.trim()) {
    throw new HTTPException(400, { message: 'content is required' });
  }

  // A document is filed against exactly one org; validate it exists before we
  // put bytes in object storage under its name.
  await requireScope(org_id);

  const sha = createHash('sha256').update(content).digest('hex');
  const objectKey = `uploads/${org_id}/${sha}.md`;
  await putObject(objectKey, content);

  const row = await one<{ id: string }>(
    `insert into documents
       (org_id, doc_type, title, source_path, object_key, source_date, content_sha, origin, status)
     values ($1, $2, $3, $4, $5, $6, $7, 'upload', 'queued')
     returning id`,
    [
      org_id,
      typeof doc_type === 'string' && doc_type ? doc_type : null,
      title.trim(),
      'upload',
      objectKey,
      typeof source_date === 'string' && source_date ? source_date : null,
      sha,
    ],
  );

  await enqueueIngest({ documentId: row!.id });
  return c.json({ id: row!.id }, 201);
});
