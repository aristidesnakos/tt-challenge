import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  anthropic,
  anthropicModel,
  auditQuote,
  enqueueIngest,
  extractAttributedQuotes,
  hasAnthropicKey,
  isFinding,
  one,
  orgsNamingPerson,
  putObject,
  query,
  searchChunksForPerson,
  VERDICT_LABEL,
  type Passage,
  type QuoteAudit,
} from '@brain/core';
import { renderPassages } from '../lib/grounding.ts';
import { requireScope, scopeFrom } from '../lib/scope.ts';

export const profiles = new Hono();

const K = 16;
const RELIABILITY = ['independent', 'self_supplied', 'observed', 'unknown'] as const;
type Reliability = (typeof RELIABILITY)[number];

// ---------------------------------------------------------------------------
// The model's only permitted output shape.
// ---------------------------------------------------------------------------

type Score = { dimension: string; current: string; target: string; gap: string; citation_n: number };
type Claim = {
  section: string;
  claim_text: string;
  attribution: string;
  reliability: string;
  confidence: string;
  source_quote: string;
  citation_n: number;
};
type Position = { attribution: string; position: string; citation_n: number };
type Contradiction = { section: string; positions: Position[] };
type ProfileDraft = {
  summary: string;
  as_of: string;
  scores: Score[];
  claims: Claim[];
  contradictions: Contradiction[];
  gaps: string[];
  suggested_next_steps: string[];
};

const TOOL = {
  name: 'exec_profile',
  description:
    'Emit the structured executive profile. Every claim, score and position must carry citation_n pointing at the passage that supports it.',
  input_schema: {
    type: 'object' as const,
    properties: {
      summary: {
        type: 'string',
        description:
          'Two to four sentences a partner could read aloud. Every factual sentence carries a [n] marker.',
      },
      as_of: { type: 'string', description: 'YYYY-MM-DD — the latest source date used. "" if unknown.' },
      scores: {
        type: 'array',
        description:
          'Scores against role target, ONLY where a passage states them. Values are copied verbatim from the passage, never computed.',
        items: {
          type: 'object',
          properties: {
            dimension: { type: 'string' },
            current: { type: 'string', description: 'Verbatim from the passage, e.g. "3.6 (yellow)". "" if not stated.' },
            target: { type: 'string', description: 'Verbatim from the passage. "" if not stated.' },
            gap: { type: 'string', description: 'Only if a passage states it. "" otherwise. Never compute one.' },
            citation_n: { type: 'integer' },
          },
          required: ['dimension', 'current', 'target', 'gap', 'citation_n'],
        },
      },
      claims: {
        type: 'array',
        description: 'The evidence. One claim per assertion, each traceable to one passage.',
        items: {
          type: 'object',
          properties: {
            section: {
              type: 'string',
              description:
                'Short snake_case bucket, e.g. flight_risk, succession, bench, execution, stakeholder_trust.',
            },
            claim_text: { type: 'string' },
            attribution: {
              type: 'string',
              description: 'Who asserts it, per the passage: assessor / CEO / board chair / 360 peer / self.',
            },
            reliability: {
              type: 'string',
              enum: [...RELIABILITY],
              description:
                'independent = fund-sourced or back-channeled; self_supplied = the subject or their chosen reference; observed = the fund watched it happen; unknown = the passage does not say.',
            },
            confidence: {
              type: 'string',
              description:
                'ONLY a confidence/signal the passage states in its own words, e.g. "Medium (0.71)". "" if the passage states none. Never invent or compute one.',
            },
            source_quote: { type: 'string', description: 'The exact supporting sentence, copied from the passage.' },
            citation_n: { type: 'integer' },
          },
          required: ['section', 'claim_text', 'attribution', 'reliability', 'confidence', 'source_quote', 'citation_n'],
        },
      },
      contradictions: {
        type: 'array',
        description:
          'Where sources disagree about this person. Keep both positions. Never reconcile, average, or pick a winner.',
        items: {
          type: 'object',
          properties: {
            section: { type: 'string' },
            positions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  attribution: { type: 'string' },
                  position: { type: 'string' },
                  citation_n: { type: 'integer' },
                },
                required: ['attribution', 'position', 'citation_n'],
              },
            },
          },
          required: ['section', 'positions'],
        },
      },
      gaps: {
        type: 'array',
        description: 'What the corpus does NOT tell us about this person that a reader would want. Stated plainly.',
        items: { type: 'string' },
      },
      suggested_next_steps: {
        type: 'array',
        description: 'Only steps the passages themselves recommend or directly imply.',
        items: { type: 'string' },
      },
    },
    required: ['summary', 'as_of', 'scores', 'claims', 'contradictions', 'gaps', 'suggested_next_steps'],
  },
};

const SYSTEM = `You assemble executive profiles for DAW Capital's talent partner from the fund's own documents. The profile lands in a board or investment-committee room, where a partner will be asked "why is this a 3.6?" and must be able to unfold it into the evidence.

You are given numbered PASSAGES. They are the only thing you know.

Non-negotiable:
1. NO CITATION, NO CLAIM. Every score, claim and position carries citation_n naming the passage that supports it. If you cannot cite it, do not write it.
2. source_quote must be copied verbatim from the cited passage. Do not paraphrase it, tidy it, or stitch two passages together.
3. NEVER invent, compute, average or estimate a confidence number. The documents state their own signal (e.g. "Signal: Medium (0.71)") — copy that string or leave confidence empty. A fabricated number is the worst thing you can produce.
4. Scores are copied, not calculated. If a passage does not state a target or a gap, leave the field empty.
5. Contradictions go in \`contradictions\`, side by side, attributed — never merged into a single reconciled claim. Where the CEO and the assessor disagree, that disagreement IS the finding.
6. Reliability is a fact about the source, not a judgement about the content. Independent/back-channeled evidence must never be labelled the same as candidate-supplied or self-reported evidence. If the passage does not say, use "unknown".
7. State what is missing in \`gaps\`. "This rests on one un-corroborated reference" is more valuable than a clean-looking profile.
8. Everything must be about the named person. If a passage is about a different executive, do not use it.

Call the exec_profile tool exactly once. Do not write prose outside the tool call.`;

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

profiles.get('/profiles', async (c) => {
  const { orgIds } = await scopeFrom(c);
  const rows = await query(
    `select p.id, p.org_id, p.person_id, p.subject_name, p.subject_role,
            to_char(p.as_of, 'YYYY-MM-DD') as as_of, p.document_id, p.created_at,
            (select count(*) from claims cl where cl.profile_id = p.id)::int as claim_count
     from profiles p
     where p.org_id = any($1)
     order by p.created_at desc`,
    [orgIds],
  );
  return c.json(rows);
});

profiles.get('/profiles/:id', async (c) => {
  const id = c.req.param('id');
  const profile = await one(
    `select p.id, p.org_id, p.person_id, p.subject_name, p.subject_role,
            to_char(p.as_of, 'YYYY-MM-DD') as as_of, p.body_md, p.document_id, p.created_at
     from profiles p where p.id = $1`,
    [id],
  );
  if (!profile) throw new HTTPException(404, { message: 'Unknown profile' });

  const claims = await query(
    `select cl.id, cl.section, cl.claim_text, cl.attribution, cl.reliability,
            cl.confidence, cl.source_quote, cl.chunk_id,
            ch.section_ref, ch.document_id, d.title as document_title
     from claims cl
     left join chunks ch on ch.id = cl.chunk_id
     left join documents d on d.id = ch.document_id
     where cl.profile_id = $1
     order by cl.section asc, cl.created_at asc`,
    [id],
  );
  return c.json({ profile, claims });
});

// ---------------------------------------------------------------------------
// Generate
// ---------------------------------------------------------------------------

/**
 * Generate a profile — or refuse.
 *
 * A 409 here is the product working. An empty cell prompts a question; a
 * confident, wrong profile gets acted on before anyone checks the foundation
 * (context-brain/05-talent-review.md). So we refuse when there is no evidence,
 * when nothing names the person, when the name is ambiguous across portcos
 * (identity merge), and when nothing the model produced survives citation
 * validation.
 */
profiles.post('/profiles/generate', async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    scope?: string;
    person_name?: string;
    person_role?: string;
  } | null;

  if (!body?.scope) throw new HTTPException(400, { message: 'scope is required' });
  if (!body.person_name?.trim()) throw new HTTPException(400, { message: 'person_name is required' });

  const scope = body.scope;
  const personName = body.person_name.trim();
  const personRole = body.person_role?.trim() || null;
  const orgIds = await requireScope(scope);

  const passages = await searchChunksForPerson(orgIds, personName, personRole ?? undefined, K);
  if (passages.length === 0) {
    return refuse(c, `No documents in scope ${scope} are ready to support a profile of ${personName}.`);
  }

  const naming = passages.filter((p) => mentions(p, personName));
  if (naming.length === 0) {
    return refuse(
      c,
      `Nothing in scope ${scope} names ${personName}. Retrieval returned related material, but a profile built on passages that do not mention the person would be evidence attached to the wrong human.`,
    );
  }

  // Identity guard: two executives sharing a name across two portcos must not
  // be collapsed into one record.
  const namingOrgs = await orgsNamingPerson(orgIds, personName);
  if (namingOrgs.length > 1) {
    return refuse(
      c,
      `"${personName}" appears at more than one portfolio company (${namingOrgs.join(
        ', ',
      )}). Generating one profile would merge two people's evidence. Re-run scoped to a single company.`,
    );
  }
  const orgId = namingOrgs[0] ?? scope;

  if (!hasAnthropicKey()) {
    throw new HTTPException(503, {
      message: 'ANTHROPIC_API_KEY is not configured — profile generation is unavailable.',
    });
  }

  const userTurn = `SUBJECT\n${personName}${personRole ? ` — ${personRole}` : ''}\nCOMPANY (org): ${orgId}\n\nPASSAGES\n${renderPassages(
    passages,
  )}\n\nAssemble the profile for ${personName} from these passages only.`;

  let draft: ProfileDraft;
  try {
    const res = await anthropic().messages.create({
      model: anthropicModel(),
      // Assembling a profile is reasoning work, not recall: the model has to
      // check each source_quote against its passage, read reliability off the
      // stated attribution, and keep contradictions unmerged. Adaptive thinking
      // is what buys that discipline, so it is set explicitly rather than left
      // to a model default — Sonnet 5 runs adaptive when `thinking` is omitted,
      // but Opus 4.8 and 4.7 do not, and this field is model-configurable.
      thinking: { type: 'adaptive' },
      // Thinking bills against max_tokens. At 8000, thinking plus one verbatim
      // source_quote per claim plus the contradictions could exhaust the budget,
      // truncating tool_use.input -> claims parses empty -> the 409 below fired
      // and told a partner "the evidence cannot support a profile". That is the
      // product blaming the corpus for a token budget: the exact wrong-and-
      // confident failure 05-talent-review.md exists to prevent, inverted.
      // 16000 is the ceiling that stays under the SDK's non-streaming timeout.
      max_tokens: 16000,
      system: SYSTEM,
      tools: [TOOL],
      tool_choice: { type: 'tool', name: TOOL.name },
      messages: [{ role: 'user', content: userTurn }],
    });

    // Headroom is not a guarantee. If we truncate anyway, say so honestly —
    // never let a token ceiling masquerade as a finding about the evidence.
    if (res.stop_reason === 'max_tokens') {
      throw new HTTPException(503, {
        message:
          `Generation for ${personName} was cut off by the output limit before the profile was complete — ` +
          `this is a limit of this system, not a statement about the evidence in scope. Nothing was saved. Retry.`,
      });
    }

    const call = res.content.find((b) => b.type === 'tool_use');
    if (!call || call.type !== 'tool_use') {
      return refuse(c, `The model declined to assemble a profile for ${personName} from the available evidence.`);
    }
    draft = call.input as ProfileDraft;
  } catch (err) {
    throw new HTTPException(502, { message: `Anthropic request failed: ${(err as Error).message}` });
  }

  // -------------------------------------------------------------------------
  // Validation. Nothing uncited reaches the database.
  // -------------------------------------------------------------------------
  const valid = (n: unknown): n is number =>
    Number.isInteger(n) && (n as number) >= 1 && (n as number) <= passages.length;

  const dropped: string[] = [];

  const scores = (draft.scores ?? []).filter((s) => {
    if (!valid(s?.citation_n)) {
      dropped.push(`score:${s?.dimension ?? '?'}`);
      return false;
    }
    return true;
  });

  const claims = (draft.claims ?? []).filter((cl) => {
    if (!cl?.claim_text?.trim()) return false;
    if (!valid(cl.citation_n)) {
      dropped.push(`claim:${cl.section ?? '?'}`);
      return false;
    }
    return true;
  });

  const contradictions = (draft.contradictions ?? [])
    .map((ct) => ({
      section: ct?.section ?? 'unspecified',
      positions: (ct?.positions ?? []).filter((p) => {
        if (!valid(p?.citation_n)) {
          dropped.push(`contradiction:${ct?.section ?? '?'}`);
          return false;
        }
        return true;
      }),
    }))
    // A one-sided "contradiction" is not one. Keep only surviving disagreements.
    .filter((ct) => ct.positions.length > 1);

  if (claims.length === 0) {
    return refuse(
      c,
      `No claim about ${personName} survived citation validation — the evidence in scope ${scope} cannot support a profile a reader could interrogate.`,
    );
  }

  // -------------------------------------------------------------------------
  // Persist
  // -------------------------------------------------------------------------
  const citedNs = new Set<number>([
    ...scores.map((s) => s.citation_n),
    ...claims.map((cl) => cl.citation_n),
    ...contradictions.flatMap((ct) => ct.positions.map((p) => p.citation_n)),
  ]);
  const cited = [...citedNs].sort((a, b) => a - b).map((n) => ({ n, p: passages[n - 1] }));
  const asOf = latestDate(cited.map((x) => x.p.source_date)) ?? sane(draft.as_of);

  // Audit the testimony this profile is about to stand on.
  const quoteFindings = await auditCitedPassages(cited, orgIds);

  const personId = await upsertPerson(orgId, personName, personRole);

  const bodyMd = renderMemo({
    personName,
    personRole,
    orgId,
    asOf,
    draft,
    scores,
    claims,
    contradictions,
    cited,
    passages,
    quoteFindings,
  });

  const profileRow = await one<{ id: string }>(
    `insert into profiles (person_id, org_id, subject_name, subject_role, as_of, body_md)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [personId, orgId, personName, personRole, asOf, bodyMd],
  );
  const profileId = profileRow!.id;

  for (const cl of claims) {
    await query(
      `insert into claims
         (profile_id, section, claim_text, attribution, reliability, confidence, source_quote, chunk_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        profileId,
        sane(cl.section) ?? 'general',
        cl.claim_text.trim(),
        sane(cl.attribution),
        reliabilityOf(cl.reliability),
        sane(cl.confidence),
        sane(cl.source_quote),
        passages[cl.citation_n - 1].chunk_id,
      ],
    );
  }

  // Contradictions are stored as sibling claims sharing a section — never
  // merged into one reconciled row. The schema is the place that promise holds.
  for (const ct of contradictions) {
    for (const pos of ct.positions) {
      await query(
        `insert into claims
           (profile_id, section, claim_text, attribution, reliability, confidence, source_quote, chunk_id)
         values ($1, $2, $3, $4, $5, null, $6, $7)`,
        [
          profileId,
          `contradiction:${sane(ct.section) ?? 'unspecified'}`,
          pos.position,
          sane(pos.attribution),
          'unknown',
          pos.position,
          passages[pos.citation_n - 1].chunk_id,
        ],
      );
    }
  }

  // -------------------------------------------------------------------------
  // Save it back into the knowledge base — through the queue, like any other
  // document. The worker re-ingests it, so the brain can later retrieve and
  // cite its own output. Memory in, judgement out, memory back in.
  // -------------------------------------------------------------------------
  const sha = createHash('sha256').update(bodyMd).digest('hex');
  const objectKey = `generated/${orgId}/profile-${profileId}.md`;
  await putObject(objectKey, bodyMd);

  const docRow = await one<{ id: string }>(
    `insert into documents
       (org_id, doc_type, title, source_path, object_key, source_date, content_sha, origin, status)
     values ($1, 'exec-profile', $2, 'generated', $3, $4, $5, 'generated', 'queued')
     returning id`,
    [
      orgId,
      `Executive profile — ${personName}${personRole ? ` (${personRole})` : ''}`,
      objectKey,
      asOf,
      sha,
    ],
  );
  await query('update profiles set document_id = $1 where id = $2', [docRow!.id, profileId]);
  await enqueueIngest({ documentId: docRow!.id });

  return c.json(
    {
      id: profileId,
      document_id: docRow!.id,
      dropped_uncited: dropped.length,
      quote_findings: quoteFindings,
    },
    201,
  );
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function refuse(c: any, reason: string) {
  return c.json({ refused: true, reason }, 409);
}

export type QuoteFinding = QuoteAudit & { citation_n: number };

/**
 * Check the quoted testimony inside the passages this profile actually cites.
 *
 * The rest of the pipeline guarantees a claim traces to a real passage. It does
 * NOT guarantee the passage is honest about where ITS quotes came from — and in
 * this corpus one is not: PC2's leadership assessment credits the Board Chair
 * with a sentence the board update records as unattributed prose about a
 * different executive. Retrieval finds that passage, the citation resolves, the
 * quote renders, and a partner reads manufactured testimony with a working link
 * under it. Citation integrity and quote integrity are different properties;
 * this is the second one.
 *
 * Only provable findings are returned. `unsupported` is excluded on purpose:
 * exact matching cannot tell a fabricated quote from one an assessor condensed,
 * and "we could not find these words" is not evidence of invention. We report
 * what we can prove.
 */
async function auditCitedPassages(
  cited: { n: number; p: Passage }[],
  orgIds: string[],
): Promise<QuoteFinding[]> {
  const out: QuoteFinding[] = [];
  const seen = new Set<string>();

  for (const { n, p } of cited) {
    for (const q of extractAttributedQuotes(p.content)) {
      const key = `${q.quote}|${q.attribution}`;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        const audit = await auditQuote(q, orgIds, p.document_id);
        if (isFinding(audit.verdict)) out.push({ ...audit, citation_n: n });
      } catch {
        // An audit that fails must never take the profile down with it. A
        // missing flag is a smaller harm than a partner getting no document.
      }
    }
  }
  return out;
}

function mentions(p: Passage, name: string): boolean {
  const hay = `${p.section_ref ?? ''}\n${p.content}`.toLowerCase();
  return hay.includes(name.toLowerCase());
}

function sane(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function reliabilityOf(v: unknown): Reliability {
  return RELIABILITY.includes(v as Reliability) ? (v as Reliability) : 'unknown';
}

function latestDate(dates: (string | null)[]): string | null {
  const ds = dates.filter((d): d is string => Boolean(d)).sort();
  return ds.length ? ds[ds.length - 1] : null;
}

/** people are keyed (org_id, name, role) to defend against identity-merge.
 *  Postgres treats NULLs as distinct in a unique index, so a null role can't
 *  ride on ON CONFLICT — look it up first. */
async function upsertPerson(orgId: string, name: string, role: string | null): Promise<string> {
  if (role === null) {
    const existing = await one<{ id: string }>(
      'select id from people where org_id = $1 and name = $2 and role is null',
      [orgId, name],
    );
    if (existing) return existing.id;
    const row = await one<{ id: string }>(
      'insert into people (org_id, name, role) values ($1, $2, null) returning id',
      [orgId, name],
    );
    return row!.id;
  }
  const row = await one<{ id: string }>(
    `insert into people (org_id, name, role) values ($1, $2, $3)
     on conflict (org_id, name, role) do update set name = excluded.name
     returning id`,
    [orgId, name, role],
  );
  return row!.id;
}

const RELIABILITY_LABEL: Record<Reliability, string> = {
  independent: 'Independent — fund-sourced or back-channeled',
  self_supplied: 'Self-supplied — the subject or a reference they chose',
  observed: 'Observed — the fund saw this directly',
  unknown: 'Unknown — the source does not say',
};

/**
 * Render the memo.
 *
 * Deliberately rendered here, not by the model: the body_md a partner reads is
 * assembled only from claims that survived citation validation, so the prose
 * and the evidence table cannot drift apart. The model supplies judgement; the
 * server supplies the guarantee.
 *
 * The order is the argument. Contradictions come before scores, because a
 * number the room disagrees about is the thing the partner needs first.
 */
function renderMemo(a: {
  personName: string;
  personRole: string | null;
  orgId: string;
  asOf: string | null;
  draft: ProfileDraft;
  scores: Score[];
  claims: Claim[];
  contradictions: Contradiction[];
  cited: { n: number; p: Passage }[];
  passages: Passage[];
  quoteFindings: QuoteFinding[];
}): string {
  const src = (n: number) => {
    const p = a.passages[n - 1];
    return `${p.title}${p.section_ref ? ` § ${p.section_ref}` : ''}`;
  };

  const out: string[] = [];
  out.push(`# ${a.personName}${a.personRole ? ` — ${a.personRole}` : ''}`);
  out.push('');
  out.push(
    `*Executive profile · ${a.orgId} · ${
      a.asOf ? `evidence as of ${a.asOf}` : 'no dated evidence'
    } · assembled by the Second Brain from ${a.cited.length} cited passage${
      a.cited.length === 1 ? '' : 's'
    } across ${new Set(a.cited.map((x) => x.p.document_id)).size} document${
      new Set(a.cited.map((x) => x.p.document_id)).size === 1 ? '' : 's'
    }*`,
  );
  out.push('');
  out.push('> Every claim below cites a passage a reader can open. Where the sources disagree, both');
  out.push('> positions are shown side by side and attributed — nothing is reconciled for you.');
  out.push('');

  if (a.draft.summary?.trim()) {
    out.push('## Summary');
    out.push('');
    out.push(a.draft.summary.trim());
    out.push('');
  }

  // Before anything else. A reader who has already absorbed a quote cannot
  // un-absorb it, so a challenge to the evidence outranks the evidence.
  if (a.quoteFindings.length) {
    out.push('## ⚠ Quoted testimony that does not check out');
    out.push('');
    out.push(
      '*Machine-checked against the cited source document, not asked of the model. Each quote below',
    );
    out.push('is used as evidence in a source this profile relies on — and its attribution fails.*');
    out.push('');
    for (const f of a.quoteFindings) {
      out.push(`**"${f.quote.trim()}"**`);
      out.push('');
      out.push(`- **Verdict:** ${VERDICT_LABEL[f.verdict]}`);
      out.push(`- **Presented as:** ${f.claimed_attribution}${f.source_hint ? ` (${f.source_hint})` : ''}`);
      out.push(
        `- **The source actually says:** ${
          f.attribution_at_source
            ? `attributed to *${f.attribution_at_source}*`
            : 'nobody — the sentence is unattributed narrative prose'
        }${f.found_in_title ? `, in *${f.found_in_title}*${f.found_in_section_ref ? ` § ${f.found_in_section_ref}` : ''}` : ''}`,
      );
      if (f.context_at_source) {
        out.push(`- **In context at the source:** "…${f.context_at_source.replace(/^…|…$/g, '')}…"`);
      }
      out.push(`- **Reached this profile via** citation [${f.citation_n}]`);
      out.push('');
    }
    out.push(
      '> This is not a claim that the underlying fact is wrong. It is a claim that **the words were put in',
    );
    out.push("> somebody's mouth** — and a quote is only worth what its attribution is worth.");
    out.push('');
  }

  if (a.contradictions.length) {
    out.push('## Where the sources disagree');
    out.push('');
    out.push('*Not averaged. Not reconciled. The disagreement is the finding.*');
    out.push('');
    for (const ct of a.contradictions) {
      out.push(`### ${humanize(ct.section)}`);
      out.push('');
      out.push('| Position | Who says it | Source |');
      out.push('|---|---|---|');
      for (const p of ct.positions) {
        out.push(`| ${cell(p.position)} | ${cell(p.attribution)} | [${p.citation_n}] ${cell(src(p.citation_n))} |`);
      }
      out.push('');
    }
  }

  if (a.scores.length) {
    out.push('## Scores against role target');
    out.push('');
    out.push('*Copied from the source documents. Nothing here is computed by this system.*');
    out.push('');
    out.push('| Dimension | Current | Target | Gap | Source |');
    out.push('|---|---|---|---|---|');
    for (const s of a.scores) {
      out.push(
        `| ${cell(s.dimension)} | ${cell(s.current) || '—'} | ${cell(s.target) || '—'} | ${
          cell(s.gap) || '—'
        } | [${s.citation_n}] ${cell(src(s.citation_n))} |`,
      );
    }
    out.push('');
  }

  out.push('## The evidence');
  out.push('');
  const bySection = new Map<string, Claim[]>();
  for (const cl of a.claims) {
    const key = sane(cl.section) ?? 'general';
    if (!bySection.has(key)) bySection.set(key, []);
    bySection.get(key)!.push(cl);
  }
  for (const [section, cls] of bySection) {
    out.push(`### ${humanize(section)}`);
    out.push('');
    for (const cl of cls) {
      out.push(`**${cl.claim_text.trim()}** [${cl.citation_n}]`);
      out.push('');
      if (sane(cl.source_quote)) {
        out.push(`> ${cl.source_quote.trim().replace(/\n/g, '\n> ')}`);
        out.push('');
      }
      const meta = [
        sane(cl.attribution) ? `Attributed to: ${cl.attribution}` : null,
        `Reliability: ${RELIABILITY_LABEL[reliabilityOf(cl.reliability)]}`,
        sane(cl.confidence) ? `Confidence as stated by the source: ${cl.confidence}` : null,
        `Source: [${cl.citation_n}] ${src(cl.citation_n)}`,
      ].filter(Boolean);
      out.push(meta.map((m) => `- ${m}`).join('\n'));
      out.push('');
    }
  }

  const gaps = (a.draft.gaps ?? []).filter((g) => sane(g));
  out.push('## What this profile does not tell you');
  out.push('');
  if (gaps.length) {
    for (const g of gaps) out.push(`- ${g.trim()}`);
  } else {
    out.push('- No gaps were identified against the retrieved evidence.');
  }
  out.push('');

  const steps = (a.draft.suggested_next_steps ?? []).filter((s) => sane(s));
  if (steps.length) {
    out.push('## Suggested next steps');
    out.push('');
    for (const s of steps) out.push(`- ${s.trim()}`);
    out.push('');
  }

  out.push('## Sources');
  out.push('');
  for (const { n, p } of a.cited) {
    out.push(
      `- **[${n}]** ${p.title}${p.section_ref ? ` § ${p.section_ref}` : ''} — ${p.org_id}${
        p.doc_type ? `, ${p.doc_type}` : ''
      }${p.source_date ? `, ${p.source_date}` : ''}`,
    );
  }
  out.push('');
  return out.join('\n');
}

function humanize(s: string): string {
  return s.replace(/^contradiction:/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

/** Markdown table cells can't carry pipes or newlines. */
function cell(v: unknown): string {
  return typeof v === 'string' ? v.trim().replace(/\|/g, '\\|').replace(/\n+/g, ' ') : '';
}
