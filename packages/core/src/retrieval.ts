import { query, toVector } from './db.ts';
import { embed } from './embeddings.ts';

/**
 * Retrieval — the citation substrate.
 *
 * Two rules are load-bearing here (see DECISIONS.md):
 *
 *   1. **Scope is mandatory.** Every retrieval takes an explicit org_id set,
 *      produced by resolveScope(). There is deliberately no unscoped search
 *      export: a portco leak is a contractual breach, so isolation is a WHERE
 *      clause in one place rather than an `if` in every handler.
 *
 *   2. **A passage is a real thing a reader can open.** Everything a caller
 *      needs to trace a claim back to the source — document title, section_ref,
 *      owning org, date — travels with the chunk, so a citation is never just
 *      an opaque id.
 */
export type Passage = {
  chunk_id: string;
  document_id: string;
  org_id: string;
  section_ref: string | null;
  content: string;
  title: string;
  doc_type: string | null;
  source_date: string | null;
  distance: number;
};

const SELECT = `
  select c.id            as chunk_id,
         c.document_id   as document_id,
         c.org_id        as org_id,
         c.section_ref   as section_ref,
         c.content       as content,
         d.title         as title,
         d.doc_type      as doc_type,
         to_char(d.source_date, 'YYYY-MM-DD') as source_date,
         (c.embedding <=> $1) as distance
  from chunks c
  join documents d on d.id = c.document_id
`;

/**
 * Scoped semantic search. `orgIds` MUST come from resolveScope(orgId).
 *
 * Only `status = 'ready'` documents are retrievable: a document that is still
 * queued/processing has no chunks worth citing, and a failed one must never be
 * silently half-cited.
 */
export async function searchChunks(
  orgIds: string[],
  queryText: string,
  k = 12,
): Promise<Passage[]> {
  if (orgIds.length === 0 || !queryText.trim()) return [];
  const vector = toVector(await embed(queryText));
  return query<Passage>(
    // origin <> 'generated' is the lineage guard. Generated profiles are saved
    // back into the KB (Pillar 3) and re-ingested, so without this they land in
    // the same ANN pool as the assessor's primary documents — and the brain
    // quotes its own synthesis back as if a human expert had written it. The
    // memo body literally contains the string "Reliability: Independent —
    // fund-sourced or back-channeled", which a model told to copy quotes
    // verbatim will lift. That is source-reliability blindness
    // (context-brain/05-talent-review.md:36) one level up, and it compounds:
    // profile N+1 cites profile N. Grounding reads primary sources only.
    `${SELECT}
     where c.org_id = any($2) and d.status = 'ready' and d.origin <> 'generated'
     order by c.embedding <=> $1
     limit $3`,
    [vector, orgIds, k],
  );
}

/**
 * Person-biased retrieval, used by profile generation.
 *
 * Pure ANN is the wrong tool for "everything we know about Priya Balakrishnan":
 * this corpus is heading-structured, one `## Priya Balakrishnan — CFO` section
 * per document, and those sections are exactly the evidence a profile rests on.
 * A semantic query for a person's name also happily returns the *other*
 * executives' sections, which is the identity-merge failure mode in miniature.
 *
 * So we do both, and let the name win the top slots:
 *   - lexical: sections whose heading or body names the person (bounded, so it
 *     can't crowd out everything else);
 *   - semantic: the remaining slots, for the role targets, competency framework
 *     and board context that frame the person without naming them.
 *
 * The lexical leg still orders by embedding distance, so within the person's
 * own sections the most on-topic ones come first.
 */
export async function searchChunksForPerson(
  orgIds: string[],
  name: string,
  role?: string,
  k = 16,
): Promise<Passage[]> {
  if (orgIds.length === 0 || !name.trim()) return [];

  const semanticQuery = [name, role, 'assessment score evidence risk succession']
    .filter(Boolean)
    .join(' ');
  const vector = toVector(await embed(semanticQuery));

  // Reserve two thirds of the budget for passages that actually name the person,
  // one third for surrounding context. Both legs stay scoped.
  const lexicalBudget = Math.max(1, Math.ceil((k * 2) / 3));
  const pattern = `%${name.trim()}%`;

  const lexical = await query<Passage>(
    `${SELECT}
     where c.org_id = any($2) and d.status = 'ready' and d.origin <> 'generated'
       and (c.section_ref ilike $4 or c.content ilike $4)
     order by c.embedding <=> $1
     limit $3`,
    [vector, orgIds, lexicalBudget, pattern],
  );

  const semantic = await searchChunks(orgIds, semanticQuery, k);

  const seen = new Set(lexical.map((p) => p.chunk_id));
  const merged = [...lexical];
  for (const p of semantic) {
    if (merged.length >= k) break;
    if (seen.has(p.chunk_id)) continue;
    seen.add(p.chunk_id);
    merged.push(p);
  }
  return merged;
}

/**
 * The portco orgs that actually name this person, within scope.
 *
 * Profile generation uses this as an identity guard: at fund scope, two
 * executives sharing a name across two portcos must not be collapsed into one
 * record (context-brain/05-talent-review.md — "identity merge"). The fund org
 * itself is excluded: a fund-level doc mentioning someone doesn't make them a
 * second person.
 */
export async function orgsNamingPerson(orgIds: string[], name: string): Promise<string[]> {
  if (orgIds.length === 0 || !name.trim()) return [];
  const rows = await query<{ org_id: string }>(
    `select distinct c.org_id
     from chunks c
     join documents d on d.id = c.document_id
     join orgs o on o.id = c.org_id
     -- origin <> 'generated': the identity guard asks "which portcos does the
     -- primary record name this person in?". A profile we generated about her
     -- also names her, so counting it would let the brain corroborate its own
     -- entity resolution — the guard must answer from source documents only.
     where c.org_id = any($1) and d.status = 'ready' and d.origin <> 'generated'
       and o.kind = 'portco'
       and (c.section_ref ilike $2 or c.content ilike $2)`,
    [orgIds, `%${name.trim()}%`],
  );
  return rows.map((r) => r.org_id);
}
