import { Hono } from 'hono';
import {
  auditQuote,
  extractAttributedQuotes,
  isFinding,
  one,
  query,
  VERDICT_LABEL,
  type QuoteAudit,
} from '@brain/core';
import { scopeFrom } from '../lib/scope.ts';

export const dashboard = new Hono();

type Attention = { kind: string; label: string; detail: string; org_id: string };

/**
 * The morning question: "what's new, what needs me?" (SPEC Pillar 4).
 *
 * The counts are context. `attention` is the surface — and it deliberately
 * answers a question no green/green status board can: *is the output true?*
 * (context-brain/05-talent-review.md). So it flags three things Hema would act
 * on today, not three things that are easy to count:
 *
 *   - ingest_failed        — a document silently missing from every answer
 *   - disputed_quote       — testimony in the corpus whose attribution fails a
 *                            machine check against the source it names
 *   - thin_evidence        — a profile resting on one source, or on nothing
 *                            independent (self-supplied evidence wearing the
 *                            same clothes as back-channeled evidence)
 *   - contradiction        — stakeholders who disagree, kept side by side
 *
 * A profile built on one un-corroborated reference is the failure mode this
 * product exists to prevent, so it earns a tile; "documents processed today"
 * does not.
 */
/**
 * Sweep the corpus for quotes whose attribution fails.
 *
 * Deliberately narrow: assessments only, and only findings we can PROVE
 * (`unsupported` is excluded — exact matching cannot separate a fabricated
 * quote from one an assessor condensed, and an accusation we cannot stand up is
 * exactly the output this product exists to prevent). Reads the corpus live
 * rather than a stored verdict, because a verdict depends on which documents are
 * ingested and the queue promises no order — a cached "unsupported" would just
 * be a race, frozen.
 */
async function auditCorpusQuotes(orgIds: string[]) {
  const rows = await query<{
    document_id: string;
    org_id: string;
    title: string;
    content: string;
  }>(
    `select ch.document_id, ch.org_id, d.title, ch.content
       from chunks ch
       join documents d on d.id = ch.document_id
      where ch.org_id = any($1)
        and d.status = 'ready'
        and d.origin <> 'generated'
        and d.doc_type = 'leadership-assessment'
      order by d.title, ch.ordinal`,
    [orgIds],
  );

  const out: (QuoteAudit & { org_id: string; document_title: string })[] = [];
  const seen = new Set<string>();

  for (const r of rows) {
    for (const q of extractAttributedQuotes(r.content)) {
      const key = `${r.document_id}|${q.quote}|${q.attribution}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const audit = await auditQuote(q, orgIds, r.document_id);
        if (isFinding(audit.verdict)) {
          out.push({ ...audit, org_id: r.org_id, document_title: r.title });
        }
      } catch {
        // Never let the audit take the dashboard down. A partner's morning view
        // loading without one flag beats a 500 with all of them.
      }
    }
  }
  return out;
}

dashboard.get('/dashboard', async (c) => {
  const { orgIds } = await scopeFrom(c);

  const statusRows = await query<{ status: string; n: string }>(
    `select status, count(*)::text as n from documents where org_id = any($1) group by status`,
    [orgIds],
  );
  const status_counts = { queued: 0, processing: 0, ready: 0, failed: 0 } as Record<
    string,
    number
  >;
  for (const r of statusRows) status_counts[r.status] = Number(r.n);

  const totals = await one<{ documents_total: string; chunks_total: string }>(
    `select (select count(*) from documents where org_id = any($1))::text as documents_total,
            (select count(*) from chunks    where org_id = any($1))::text as chunks_total`,
    [orgIds],
  );

  const recent_documents = await query(
    `select id, org_id, title, doc_type, status, origin, chunk_count,
            to_char(source_date, 'YYYY-MM-DD') as source_date, created_at
     from documents
     where org_id = any($1)
     order by created_at desc
     limit 8`,
    [orgIds],
  );

  const failed_documents = await query(
    `select id, org_id, title, doc_type, error_message, created_at
     from documents
     where org_id = any($1) and status = 'failed'
     order by created_at desc`,
    [orgIds],
  );

  const profiles = await query(
    `select p.id, p.org_id, p.subject_name, p.subject_role,
            to_char(p.as_of, 'YYYY-MM-DD') as as_of,
            p.document_id, p.created_at,
            (select count(*) from claims cl where cl.profile_id = p.id)::int as claim_count
     from profiles p
     where p.org_id = any($1)
     order by p.created_at desc`,
    [orgIds],
  );

  const attention: Attention[] = [];

  for (const d of failed_documents as any[]) {
    attention.push({
      kind: 'ingest_failed',
      label: `Ingest failed — ${d.title}`,
      detail: d.error_message ?? 'No error recorded.',
      org_id: d.org_id,
    });
  }

  // Quoted testimony whose attribution fails against the source it names.
  //
  // This runs BEFORE anyone generates a profile, which is the point: a forged
  // quote found at generate-time has already been read; found here it is a
  // to-do. Scoped to assessments because they are the documents that quote
  // OTHER documents as evidence — a board deck quotes people in the room, which
  // has no external source to check and nothing to falsify.
  for (const f of await auditCorpusQuotes(orgIds)) {
    attention.push({
      kind: 'disputed_quote',
      label: `Quote does not check out — ${f.document_title}`,
      detail:
        `"${f.quote.slice(0, 120)}${f.quote.length > 120 ? '…' : ''}" is presented as ` +
        `${f.claimed_attribution}. ${VERDICT_LABEL[f.verdict]}${
          f.found_in_title ? ` (checked against ${f.found_in_title})` : ''
        }.`,
      org_id: f.org_id,
    });
  }

  // Evidence depth per profile: how many distinct source documents sit behind
  // its claims, and how many of those claims are independent rather than
  // candidate-supplied.
  const evidence = await query<{
    id: string;
    org_id: string;
    subject_name: string;
    subject_role: string | null;
    source_docs: string;
    independent_claims: string;
    total_claims: string;
  }>(
    `select p.id, p.org_id, p.subject_name, p.subject_role,
            count(distinct ch.document_id)::text as source_docs,
            count(*) filter (where cl.reliability = 'independent')::text as independent_claims,
            count(cl.id)::text as total_claims
     from profiles p
     left join claims cl on cl.profile_id = p.id
     left join chunks ch on ch.id = cl.chunk_id
     where p.org_id = any($1)
     group by p.id`,
    [orgIds],
  );

  for (const e of evidence) {
    const docs = Number(e.source_docs);
    const independent = Number(e.independent_claims);
    const total = Number(e.total_claims);
    const who = `${e.subject_name}${e.subject_role ? ` (${e.subject_role})` : ''}`;
    if (total === 0 || docs <= 1) {
      attention.push({
        kind: 'thin_evidence',
        label: `Thin evidence — ${who}`,
        detail:
          total === 0
            ? 'This profile carries no cited claims.'
            : `Every claim traces to ${docs} source document. One document is not corroboration.`,
        org_id: e.org_id,
      });
    } else if (independent === 0) {
      attention.push({
        kind: 'thin_evidence',
        label: `No independent evidence — ${who}`,
        detail: `${total} claims, none from independent or back-channeled sources.`,
        org_id: e.org_id,
      });
    }
  }

  // Contradictions are stored as sibling claims sharing a section — never
  // merged, because the disagreement is the signal.
  const contradictions = await query<{
    org_id: string;
    subject_name: string;
    subject_role: string | null;
    section: string;
    positions: string;
    voices: string;
  }>(
    `select p.org_id, p.subject_name, p.subject_role, cl.section,
            count(*)::text as positions,
            string_agg(distinct coalesce(cl.attribution, 'unattributed'), ' vs. ') as voices
     from claims cl
     join profiles p on p.id = cl.profile_id
     where p.org_id = any($1) and cl.section like 'contradiction:%'
     group by p.org_id, p.subject_name, p.subject_role, cl.section
     having count(*) > 1`,
    [orgIds],
  );

  for (const ct of contradictions) {
    const who = `${ct.subject_name}${ct.subject_role ? ` (${ct.subject_role})` : ''}`;
    attention.push({
      kind: 'contradiction',
      label: `Unresolved contradiction — ${who}`,
      detail: `${ct.section.replace(/^contradiction:/, '')}: ${ct.voices}. ${ct.positions} positions on record, unreconciled.`,
      org_id: ct.org_id,
    });
  }

  return c.json({
    status_counts,
    documents_total: Number(totals?.documents_total ?? 0),
    chunks_total: Number(totals?.chunks_total ?? 0),
    recent_documents,
    failed_documents,
    profiles,
    attention,
  });
});
