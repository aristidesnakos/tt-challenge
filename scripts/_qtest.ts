import { readFileSync } from 'node:fs';
import { extractAttributedQuotes, auditQuote, VERDICT_LABEL } from '../packages/core/src/quote-audit.ts';
import { pool } from '../packages/core/src/db.ts';
const f = 'data/portcos/PC2/inbox/markdown/leadership-assessment-2026.md';
const qs = extractAttributedQuotes(readFileSync(f, 'utf8'));
for (const q of qs) {
  const a = await auditQuote(q, ['portco:PC2']);
  const mark = a.verdict === 'verified' ? 'ok  ' : '>>> ';
  console.log(`${mark}[${a.verdict}] "${q.quote.slice(0,50)}…"`);
  console.log(`      claimed: ${q.attribution}   |  at source: ${a.attribution_at_source ?? '(nobody — bare prose)'}`);
  console.log(`      found in: ${a.found_in_title ?? '(not found)'}`);
  if (a.verdict === 'manufactured_attribution' && a.context_at_source) console.log(`      context: ${a.context_at_source.slice(0,220)}`);
  console.log();
}
await pool.end();
