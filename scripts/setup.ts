/**
 * setup.ts — idempotent bootstrap of the backing services.
 *
 * `make up` gives you three EMPTY services. This turns them into something the
 * product can run against: schema, bucket, queue, orgs. It is safe to re-run —
 * every step is a no-op the second time — because "clean clone -> make up ->
 * documented steps" (STACK.md) has to work for a stranger, and a stranger will
 * inevitably run it twice.
 *
 * Deliberately NOT a docker-compose init hook: migrations are application code,
 * they belong in a script we can read, order, and re-run — not baked into an
 * image's entrypoint where a failure is invisible.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pool, query, ensureBucket, ensureQueue, env } from '@brain/core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = path.join(ROOT, 'migrations');

/**
 * The orgs from DECISIONS.md: a fund -> portco hierarchy. This is the spine of
 * isolation — every retrievable row hangs off one of these four ids, so scope
 * is a WHERE clause (see resolveScope) rather than an if-statement in a handler.
 */
const ORGS: { id: string; kind: 'fund' | 'portco'; name: string; parentFundId: string | null }[] = [
  { id: 'fund:daw', kind: 'fund', name: 'DAW Capital', parentFundId: null },
  { id: 'portco:PC1', kind: 'portco', name: 'Vantage Managed Services', parentFundId: 'fund:daw' },
  { id: 'portco:PC2', kind: 'portco', name: 'Cascade Care Group', parentFundId: 'fund:daw' },
  { id: 'portco:PC3', kind: 'portco', name: 'Ridgeline Industrial', parentFundId: 'fund:daw' },
];

async function ensureMigrationsTable(): Promise<void> {
  await query(`
    create table if not exists schema_migrations (
      filename   text primary key,
      applied_at timestamptz not null default now()
    )
  `);
}

/**
 * Apply every migrations/*.sql in filename order, skipping ones already applied.
 *
 * Each migration runs inside its own transaction together with the bookkeeping
 * insert, so a migration can never be half-applied-but-recorded (or applied but
 * unrecorded, which would break the next run). Postgres has transactional DDL —
 * we should use it.
 */
async function runMigrations(): Promise<{ applied: string[]; skipped: string[] }> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();

  const done = new Set(
    (await query<{ filename: string }>('select filename from schema_migrations')).map(
      (r) => r.filename,
    ),
  );

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    if (done.has(file)) {
      skipped.push(file);
      continue;
    }
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(sql);
      await client.query('insert into schema_migrations (filename) values ($1)', [file]);
      await client.query('commit');
      applied.push(file);
    } catch (err) {
      await client.query('rollback');
      throw new Error(`Migration ${file} failed (rolled back): ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
  return { applied, skipped };
}

/** Upsert, not insert — re-running setup must not explode on existing orgs.
 *  Fund first: the portcos carry an FK to it. */
async function seedOrgs(): Promise<void> {
  for (const org of ORGS) {
    await query(
      `insert into orgs (id, kind, name, parent_fund_id)
       values ($1, $2, $3, $4)
       on conflict (id) do update
         set kind = excluded.kind,
             name = excluded.name,
             parent_fund_id = excluded.parent_fund_id`,
      [org.id, org.kind, org.name, org.parentFundId],
    );
  }
}

async function main() {
  console.log('\n  Second Brain — setup\n');

  await ensureMigrationsTable();
  const { applied, skipped } = await runMigrations();
  for (const f of skipped) console.log(`  migration  ${f} — already applied, skipped`);
  for (const f of applied) console.log(`  migration  ${f} — applied`);
  if (!applied.length && !skipped.length) console.log('  migration  (none found)');

  await ensureBucket();
  console.log(`  bucket     ${env.s3Bucket} ready at ${env.s3Endpoint}`);

  const queueUrl = await ensureQueue();
  console.log(`  queue      ${env.sqsQueue} ready at ${queueUrl}`);

  await seedOrgs();
  const orgs = await query<{ id: string; kind: string; name: string; parent_fund_id: string }>(
    'select id, kind, name, parent_fund_id from orgs order by kind desc, id',
  );
  console.log(`  orgs       ${orgs.length} upserted`);
  for (const o of orgs) {
    const under = o.parent_fund_id ? ` (under ${o.parent_fund_id})` : '';
    console.log(`             ${o.id.padEnd(12)} ${o.kind.padEnd(7)} ${o.name}${under}`);
  }

  const { rows } = await pool.query<{ n: string }>('select count(*)::text as n from documents');
  console.log(`\n  Ready. ${rows[0].n} document(s) in the knowledge base.`);
  console.log('  Next: make seed   (ingest the DAW corpus in data/)\n');
}

main()
  .catch((err) => {
    console.error('\n  setup failed:', err.message, '\n');
    process.exitCode = 1;
  })
  .finally(() => pool.end());
