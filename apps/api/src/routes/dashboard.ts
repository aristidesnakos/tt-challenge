import { Hono } from 'hono';
import { one, query } from '@brain/core';
import { scopeFrom } from '../lib/scope.ts';

export const dashboard = new Hono();

type Attention = { kind: string; label: string; detail: string; org_id: string };

/**
 * The morning question: "what's new, what needs me?" (SPEC Pillar 4).
 *
 * The counts are context. `attention` is the surface — and it deliberately
 * answers a question no green/green status board can: *is the output true?*
 * (context-brain/05-talent-review.md). So it flags three things Dana would act
 * on today, not three things that are easy to count:
 *
 *   - ingest_failed        — a document silently missing from every answer
 *   - thin_evidence        — a profile resting on one source, or on nothing
 *                            independent (self-supplied evidence wearing the
 *                            same clothes as back-channeled evidence)
 *   - contradiction        — stakeholders who disagree, kept side by side
 *
 * A profile built on one un-corroborated reference is the failure mode this
 * product exists to prevent, so it earns a tile; "documents processed today"
 * does not.
 */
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
