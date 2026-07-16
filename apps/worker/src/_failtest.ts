// TEMPORARY — exercises the worker's failure paths, then cleans up.
import { query, enqueueIngest, putObject } from '@brain/core';

const cases = [
  { title: 'Corrupted upload (demo)', key: 'uploads/missing-object-demo.md', body: null },
  { title: 'Empty upload (demo)', key: 'uploads/empty-demo.md', body: '   \n\n  \n' },
];

for (const c of cases) {
  if (c.body !== null) await putObject(c.key, c.body);
  const [row] = await query<{ id: string }>(
    `insert into documents (org_id, doc_type, title, source_path, object_key, content_sha, origin, status)
     values ('portco:PC1', 'upload', $1, 'failtest', $2, 'sha-failtest', 'upload', 'queued')
     returning id`,
    [c.title, c.key],
  );
  await enqueueIngest({ documentId: row.id });
  console.log('enqueued', c.title, row.id);
}
process.exit(0);
