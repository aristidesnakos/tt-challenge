/**
 * seed-corpus.ts — walk data/, put each source in object storage, register it
 * as a document, and hand it to the queue.
 *
 * This script does NOT chunk or embed. That is the worker's job, off the queue
 * (STACK.md: "a pipeline that skips the queue and does everything inline misses
 * the point"). Seeding is: bytes -> MinIO, row -> Postgres (status='queued'),
 * id -> SQS. Everything downstream is async and its status is visible.
 *
 * ---------------------------------------------------------------------------
 * What gets ingested, and why (the calls from DECISIONS.md)
 * ---------------------------------------------------------------------------
 *  * Markdown is canonical. Every .md under data/ goes in — including the two
 *    strays that sit outside inbox/markdown/ (PC1's 2025 360, PC2's Q2 board
 *    update). They're loose because that's how documents actually arrive; the
 *    2025 360 is also the only prior-year 360 we have, so it's the one source
 *    that can show a trend rather than a snapshot. Walking the tree — rather
 *    than globbing inbox/markdown/ — is what picks them up.
 *
 *  * .pptx / .xlsx are SKIPPED. Every office file here has a markdown twin, so
 *    parsing them buys zero new knowledge and costs OCR/table-extraction time
 *    we'd rather spend on evals. (Skipped loudly, not silently — see the log.)
 *
 *  * Exactly ONE .docx is converted (PC2's value-creation-plan-v3) to prove the
 *    capability is real, and its markdown twin is skipped so the same content
 *    cannot be ingested twice. Double-ingest is not a cosmetic bug: it puts two
 *    citations behind one fact, which reads as corroboration to Hema when it is
 *    actually one source counted twice. That is the brain lying quietly, so the
 *    guard against it is belt-and-braces (see isDuplicateContent below).
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import matter from 'gray-matter';
import mammoth from 'mammoth';

import { pool, query, one, putObject, enqueueIngest, ensureBucket, ensureQueue } from '@brain/core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');

/** The one docx we convert, to demonstrate binary ingestion works. */
const DOCX_TO_CONVERT = 'portcos/PC2/inbox/office/value-creation-plan-v3.docx';

/** Its markdown twin — skipped so the same plan isn't ingested from both sides. */
const DOCX_TWIN_TO_SKIP = 'portcos/PC2/inbox/markdown/value-creation-plan-v3.md';

const SKIPPED_BINARY_EXTS = new Set(['.pptx', '.xlsx']);

/**
 * Two documents are seeded to FAIL, on purpose. Pillar 1's must is "a bad file
 * fails *that document*, visibly — not the pipeline", and a claim like that has
 * to be demonstrable on a stranger's machine, not narrated. One doc points at
 * an object that was never written (fails at fetch); one is whitespace-only
 * (fails at "nothing to index"). DECISIONS.md tells whoever runs this to
 * expect exactly these two `failed` rows with readable reasons.
 */
const DELIBERATE_FAILURES = [
  {
    title: 'Corrupted upload (demo)',
    sourcePath: 'demo-failures/missing-object.md',
    objectKey: 'uploads/missing-object-demo.md',
    body: null as string | null, // nothing at that key — the worker fails on fetch
  },
  {
    title: 'Empty upload (demo)',
    sourcePath: 'demo-failures/empty.md',
    objectKey: 'uploads/empty-demo.md',
    body: '   \n\n  \n', // whitespace-only — fails at the empty-content guard
  },
];

type Decision =
  | { action: 'ingest'; kind: 'markdown' | 'docx' }
  | { action: 'skip'; reason: string };

type Result = 'inserted' | 'updated' | 'unchanged' | 'duplicate';

/** data/fund/** -> the fund. data/portcos/PC1/** -> that portco. Provenance is
 *  decided by where the file lives, once, here — never re-derived downstream. */
function orgForPath(rel: string): string | null {
  const parts = rel.split(path.sep);
  if (parts[0] === 'fund') return 'fund:daw';
  if (parts[0] === 'portcos' && parts[1]) return `portco:${parts[1]}`;
  return null;
}

function decide(rel: string): Decision {
  const ext = path.extname(rel).toLowerCase();

  if (SKIPPED_BINARY_EXTS.has(ext)) {
    return { action: 'skip', reason: `${ext} — markdown twin is canonical` };
  }
  if (ext === '.docx') {
    return rel === DOCX_TO_CONVERT
      ? { action: 'ingest', kind: 'docx' }
      : { action: 'skip', reason: '.docx — markdown twin is canonical' };
  }
  if (ext === '.md') {
    return rel === DOCX_TWIN_TO_SKIP
      ? { action: 'skip', reason: 'twin of the converted .docx — would double-ingest' }
      : { action: 'ingest', kind: 'markdown' };
  }
  return { action: 'skip', reason: `unsupported extension ${ext || '(none)'}` };
}

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(full)));
    else if (e.isFile()) out.push(full);
  }
  return out;
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** First `#` heading, else the filename. The heading is what a human calls the
 *  doc; the filename is the honest fallback, never an invented title. */
function titleFrom(body: string, rel: string): string {
  const m = /^#\s+(.+)$/m.exec(body);
  return m ? m[1].trim() : path.basename(rel, path.extname(rel));
}

/**
 * mammoth escapes markdown punctuation aggressively — "off\-track", "~$14M\.",
 * "\(entry\)". Left in, those backslashes end up inside chunk text, which means
 * they end up inside the quote we show as a citation. A citation a reader has to
 * mentally de-escape is a worse citation. This only undoes escaping of markdown
 * punctuation, which mammoth added; it does not touch the document's own words.
 */
function unescapeMarkdown(md: string): string {
  return md.replace(/\\([\\`*_{}\[\]()#+\-.!~|>])/g, '$1');
}

async function loadContent(abs: string, kind: 'markdown' | 'docx'): Promise<string> {
  if (kind === 'markdown') return readFile(abs, 'utf8');
  // mammoth implements convertToMarkdown at runtime, but its bundled typings
  // stop at convertToHtml — hence the cast, not a different API.
  const { value } = await (mammoth as unknown as {
    convertToMarkdown: (input: { path: string }) => Promise<{ value: string }>;
  }).convertToMarkdown({ path: abs });
  return unescapeMarkdown(value).trim() + '\n';
}

/**
 * Object key mirrors the source path, so anyone staring at the MinIO console can
 * map an object back to a file in data/ without a lookup. The converted docx
 * keeps its .docx in the key and gains .md — the key itself says "this is
 * derived from a binary", which is exactly what provenance should do.
 */
const objectKeyFor = (rel: string, kind: 'markdown' | 'docx') =>
  `seed/${rel.split(path.sep).join('/')}${kind === 'docx' ? '.md' : ''}`;

/**
 * Second guard against double-ingest, independent of the skip list above.
 *
 * The skip list is a decision; this is a fact check. If two paths in the same
 * org ever carry byte-identical content, only the first becomes a document —
 * even if someone later edits the skip list and gets it wrong. Cheap insurance
 * against the one failure mode that makes the brain quietly overstate evidence.
 */
async function isDuplicateContent(orgId: string, sha: string) {
  return one<{ source_path: string }>(
    'select source_path from documents where org_id = $1 and content_sha = $2 limit 1',
    [orgId, sha],
  );
}

/**
 * Idempotency: (org_id, source_path) is the identity of a seeded document.
 *
 * Chose path-identity over sha-identity as the primary key because a seed file
 * is a *place* the fund keeps a document; editing it should update that document
 * and re-queue it, not create a second one. sha then answers a different
 * question — "has this content already arrived under another name?" — which is
 * the duplicate check above. Re-running seed on an unchanged corpus writes
 * nothing and enqueues nothing.
 */
/** Derivations we made rather than read straight off the front-matter. Printed,
 *  so nothing about a document's provenance is invented off-screen. */
const derivations: string[] = [];

async function ingest(rel: string, abs: string, kind: 'markdown' | 'docx'): Promise<Result> {
  const orgId = orgForPath(rel);
  if (!orgId) throw new Error(`No org for ${rel} — expected data/fund/** or data/portcos/PCn/**`);

  const raw = await loadContent(abs, kind);
  const sha = sha256(raw);
  const fm = matter(raw);

  const docType = (fm.data.doc_type as string) ?? deriveDocType(rel, kind);
  // No date is better than a guessed date: source_date drives staleness, and an
  // invented one would silently make a stale doc look fresh.
  let sourceDate = toIsoDate(fm.data.date);
  if (!sourceDate && fm.data.date_range) {
    sourceDate = endOfDateRange(fm.data.date_range);
    if (sourceDate) {
      derivations.push(`${rel}\n      source_date ${sourceDate} ← end of date_range "${fm.data.date_range}" (no date: field)`);
    }
  }
  if (!sourceDate) {
    derivations.push(`${rel}\n      source_date left NULL — no date in source (not guessed)`);
  }
  const title = titleFrom(fm.content, rel);
  const objectKey = objectKeyFor(rel, kind);

  const existing = await one<{ id: string; content_sha: string }>(
    'select id, content_sha from documents where org_id = $1 and source_path = $2',
    [orgId, rel],
  );

  if (existing && existing.content_sha === sha) return 'unchanged';

  if (!existing) {
    const dup = await isDuplicateContent(orgId, sha);
    if (dup) return 'duplicate';
  }

  // Object first: a document row must never point at bytes that aren't there.
  // (The one row that deliberately does is DELIBERATE_FAILURES — that's the point.)
  await putObject(objectKey, raw);

  if (existing) {
    // The file changed on disk -> reset it to the front of the pipeline. Old
    // chunks are the worker's to replace; status/error are reset so a
    // previously-failed doc gets an honest second life.
    await query(
      `update documents
          set doc_type = $2, title = $3, object_key = $4, source_date = $5,
              content_sha = $6, status = 'queued', error_message = null,
              chunk_count = 0, updated_at = now()
        where id = $1`,
      [existing.id, docType, title, objectKey, sourceDate, sha],
    );
    await enqueueIngest({ documentId: existing.id });
    return 'updated';
  }

  const row = await one<{ id: string }>(
    `insert into documents
       (org_id, doc_type, title, source_path, object_key, source_date, content_sha, origin, status)
     values ($1, $2, $3, $4, $5, $6, $7, 'seed', 'queued')
     returning id`,
    [orgId, docType, title, rel, objectKey, sourceDate, sha],
  );
  await enqueueIngest({ documentId: row!.id });
  return 'inserted';
}

/**
 * YAML resolves an unquoted `date: 2026-03-15` to a JS Date (UTC midnight) but
 * leaves an unparseable one as a string. Normalise both to YYYY-MM-DD, and
 * return null rather than let a malformed date through — source_date drives
 * staleness, so a wrong date is worse than a missing one.
 */
function toIsoDate(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

/**
 * Three docs — the exec interview panels, one per portco — carry no `date:`.
 * They record a span instead: `date_range: 2023-08 to 2025-04`. That's honest
 * (they ARE consolidated over a hiring window), but it left them with a null
 * source_date, and the interview panel is one of the four sources behind an exec
 * profile. An undated source can't be aged, so Hema can't tell whether a panel
 * score is from last quarter or three years ago — exactly the judgement the
 * profile exists to support.
 *
 * So: take the END of the range — the most recent evidence in the doc, which is
 * what staleness asks about. The year and month come from the corpus; only the
 * day is a convention (first of month), because the corpus doesn't record one.
 * Logged on every run rather than applied silently.
 */
function endOfDateRange(value: unknown): string | null {
  if (!value) return null;
  const matches = String(value).match(/\d{4}-\d{2}(-\d{2})?/g);
  if (!matches?.length) return null;
  const last = matches[matches.length - 1];
  return last.length === 7 ? `${last}-01` : last;
}

/** Only reached for the converted docx, which has no front-matter to read.
 *  Derived from the filename (traceable), not from the content (a guess). */
function deriveDocType(rel: string, kind: 'markdown' | 'docx'): string | null {
  if (kind !== 'docx') return null;
  return path.basename(rel, '.docx').replace(/-v\d+(\.\d+)*$/i, '');
}

/**
 * Insert the DELIBERATE_FAILURES rows and enqueue them. Idempotent the same way
 * the corpus is — keyed on (org, source_path). A doc that already exists is left
 * alone: it has already failed once, visibly, and re-queueing it every seed run
 * would turn a demonstration into noise.
 */
async function seedDeliberateFailures(): Promise<number> {
  let enqueued = 0;
  for (const f of DELIBERATE_FAILURES) {
    const existing = await one<{ id: string }>(
      `select id from documents where org_id = 'portco:PC1' and source_path = $1`,
      [f.sourcePath],
    );
    if (existing) continue;

    if (f.body !== null) await putObject(f.objectKey, f.body);
    const row = await one<{ id: string }>(
      `insert into documents
         (org_id, doc_type, title, source_path, object_key, content_sha, origin, status)
       values ('portco:PC1', 'upload', $1, $2, $3, $4, 'upload', 'queued')
       returning id`,
      [f.title, f.sourcePath, f.objectKey, sha256(f.body ?? f.objectKey)],
    );
    await enqueueIngest({ documentId: row!.id });
    enqueued++;
  }
  return enqueued;
}

async function main() {
  console.log('\n  Second Brain — seeding the DAW corpus from data/\n');

  // Seeding can be the first thing a stranger runs after `make up`; don't make
  // it depend on setup having created the bucket/queue in this session.
  await ensureBucket();
  await ensureQueue();

  const files = await walk(DATA_DIR);
  const byOrg = new Map<string, { inserted: number; updated: number; unchanged: number }>();
  const skipped: { rel: string; reason: string }[] = [];
  const duplicates: string[] = [];
  let queued = 0;

  for (const abs of files) {
    const rel = path.relative(DATA_DIR, abs);
    const d = decide(rel);

    if (d.action === 'skip') {
      skipped.push({ rel, reason: d.reason });
      continue;
    }

    const result = await ingest(rel, abs, d.kind);
    const orgId = orgForPath(rel)!;

    if (result === 'duplicate') {
      duplicates.push(rel);
      console.log(`  dup      ${rel}  — identical content already ingested; not re-registered`);
      continue;
    }

    const c = byOrg.get(orgId) ?? { inserted: 0, updated: 0, unchanged: 0 };
    c[result]++;
    byOrg.set(orgId, c);
    if (result !== 'unchanged') queued++;

    const label = result === 'inserted' ? 'ingest ' : result === 'updated' ? 'requeue' : 'same   ';
    console.log(`  ${label}  ${rel}${d.kind === 'docx' ? '  (docx → markdown)' : ''}`);
  }

  console.log('\n  Skipped:');
  for (const s of skipped) console.log(`    ${s.rel}\n      ↳ ${s.reason}`);

  if (derivations.length) {
    console.log('\n  Provenance derived (not read straight off front-matter):');
    for (const d of derivations) console.log(`    ${d}`);
  }

  console.log('\n  Per-org documents in the knowledge base:');
  const counts = await query<{ org_id: string; name: string; n: string; queued: string }>(
    `select d.org_id, o.name, count(*)::text as n,
            count(*) filter (where d.status = 'queued')::text as queued
       from documents d join orgs o on o.id = d.org_id
      where d.origin = 'seed'
      group by d.org_id, o.name
      order by d.org_id`,
  );
  for (const c of counts) {
    const s = byOrg.get(c.org_id) ?? { inserted: 0, updated: 0, unchanged: 0 };
    console.log(
      `    ${c.org_id.padEnd(12)} ${String(c.n).padStart(2)} docs  ` +
        `(+${s.inserted} new, ${s.updated} requeued, ${s.unchanged} unchanged)  — ${c.name}`,
    );
  }

  // The claim this script has to be able to prove, printed every run.
  const vcp = await query<{ source_path: string; org_id: string }>(
    `select source_path, org_id from documents
      where org_id = 'portco:PC2' and source_path ilike '%value-creation-plan-v3%'`,
  );
  console.log('\n  No double-ingest check (PC2 value-creation-plan-v3):');
  console.log(`    ${DOCX_TO_CONVERT}  → ingested (converted via mammoth)`);
  console.log(`    ${DOCX_TWIN_TO_SKIP}  → SKIPPED (twin of the docx)`);
  console.log(
    `    documents rows matching 'value-creation-plan-v3' in portco:PC2: ${vcp.length}` +
      (vcp.length === 1 ? '  ✓ exactly one' : '  ✗ EXPECTED EXACTLY ONE'),
  );
  if (duplicates.length) {
    console.log(`    content-sha duplicate guard also caught: ${duplicates.join(', ')}`);
  }

  const failures = await seedDeliberateFailures();
  console.log(`\n  Deliberate failures: ${DELIBERATE_FAILURES.length} documents are seeded to FAIL (${failures} newly enqueued).`);
  console.log("    Expect them to land as status='failed' with a readable reason — a bad file");
  console.log('    fails itself, visibly; the pipeline survives and the next document ingests clean.');

  console.log(`\n  ${queued + failures} document(s) enqueued for ingestion. The worker chunks and embeds.`);
  console.log('  Watch status: make psql → select status, count(*) from documents group by 1;\n');

  if (vcp.length !== 1) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('\n  seed failed:', err.message, '\n');
    process.exitCode = 1;
  })
  .finally(() => pool.end());
