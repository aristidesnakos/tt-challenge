/**
 * Quote provenance audit — is a quoted sentence really that person's words?
 *
 * The corpus documents quote each other. `leadership-assessment-2026.md` builds
 * its case on lines like:
 *
 *   > "He executed the CFO search well and has stabilized the senior team."
 *   > — Board Chair, board update p.1
 *
 * That citation is checkable, and it does not check out. The sentence exists in
 * `q2-2026-board-update.md`, but as bare narrative prose — nobody said it. The
 * "Board Chair" was borrowed from a *different, real* quote on the same page.
 * So the claim is dressed as testimony, cites a source that exists, points at a
 * page that exists, names a speaker who exists — and is still manufactured.
 *
 * This module is why that gets caught in code rather than hoped for in a prompt.
 * The distinction matters: a system prompt asking the model to "verify quotes"
 * is a request. This is a guarantee.
 *
 * Two-phase, on purpose:
 *
 *   - `extractAttributedQuotes` reads ONE document and needs nothing else, so it
 *     runs at ingest. Extraction is a fact about the text.
 *   - `auditQuote` resolves a quote against the rest of the corpus, so it runs at
 *     READ time. A verdict is a judgement about a corpus that grows: a document
 *     ingested before its source would otherwise be branded "unsupported"
 *     forever, and the queue makes no ordering promise. Storing the verdict
 *     would be storing a race.
 */
import { query } from './db.ts';

export type AttributedQuote = {
  /** The quoted sentence, as the citing document renders it. */
  quote: string;
  /** Who the citing document says said it. */
  attribution: string;
  /** Any locator it offers — "board update p.1". Free text; a hint, not a key. */
  source_hint: string | null;
};

export type QuoteVerdict =
  /** Found at source, inside a quotation, attributed to the same speaker. */
  | 'verified'
  /** Found at source — but as narrative prose. Nobody said it. The attribution is invented. */
  | 'manufactured_attribution'
  /** Found at source in quotation marks, but the speaker there is someone else. */
  | 'attribution_mismatch'
  /** The sentence is nowhere in scope. Either uningested, or it was never written. */
  | 'unsupported';

export type QuoteAudit = {
  quote: string;
  claimed_attribution: string;
  source_hint: string | null;
  verdict: QuoteVerdict;
  /** Where the sentence actually lives, when we found it. */
  found_in_document_id: string | null;
  found_in_title: string | null;
  found_in_section_ref: string | null;
  /** Who — if anyone — the source attributes it to. */
  attribution_at_source: string | null;
  /** The sentence in its real surroundings, so a reader can judge for themselves. */
  context_at_source: string | null;
};

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

/**
 * Compare on meaning-preserving text, not bytes.
 *
 * The PC2 trap only trips if this is right: the source hard-wraps the sentence
 * across two lines and starts it lowercase mid-sentence ("…but he executed…"),
 * while the citing document presents it as one line, capitalised ("He
 * executed…"). Byte equality says "not found" — the wrong verdict, and the
 * flattering one, because "unsupported" reads as an ingestion gap while
 * "manufactured" reads as an accusation. Whitespace and case are exactly the
 * differences that don't matter here.
 */
export function normalizeQuote(s: string): string {
  return s
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** Markdown quote-block gutters and emphasis are rendering, not content. */
function stripMarkdown(s: string): string {
  return s
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/\*\*|__|\*|_/g, '');
}

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

/**
 * Roles and honorifics that make a trailing phrase a *speaker* rather than a
 * gloss. The corpus attributes to seats far more often than to names.
 */
const ROLE_WORDS =
  /\b(board chair|chair|ceo|cfo|coo|cto|cmo|ciso|cio|assessor|advisor|adviser|partner|director|founder|president|vp|svp|head of|manager|lead|peer|reference|recruiter|operating partner|interviewer|panel|respondent|rater|self)\b/i;

/** "M. Daugherty" / "Priya Nair" / "COO Priya Nair" — a human, not a sentence. */
const NAME_SHAPE = /\b(?:[A-Z]\.\s*)?[A-Z][a-z]+(?:\s+[A-Z][a-zà-ÿ]+)+\b|\b[A-Z]\.\s*[A-Z][a-z]+\b/;

/**
 * Is this trailing phrase a claim about WHO SPOKE, or the citing author's own
 * commentary?
 *
 * The corpus does both, and the difference decides whether there is anything to
 * audit at all:
 *
 *   "mentioned a recruiter call" — soft corroboration of the medium risk of loss
 *   "Our close took 12 days again this quarter…"  — CFO, board deck p.5
 *
 * The first attributes nothing; auditing it would manufacture a finding out of
 * an editorial aside, which is the same sin in the opposite direction. Only the
 * second asserts a speaker, and only an asserted speaker can be wrong.
 */
function looksLikeSpeaker(phrase: string): boolean {
  const p = phrase.trim();
  if (!p || p.length > 80) return false;
  // Commentary opens with a verb or article; a speaker never does.
  if (/^(a|an|the|soft|corroborat|confirm|echo|support|contradict|align|consistent|early|later|note|see|per|cf|from the|this|which|and|but|it|they)\b/i.test(p)) {
    return false;
  }
  return ROLE_WORDS.test(p) || NAME_SHAPE.test(p);
}

/**
 * Split a trailing phrase into speaker and locator.
 * `M. Daugherty, Board Chair (p.1, §Executive Summary)` -> speaker + hint.
 */
function splitAttribution(phrase: string): { attribution: string; source_hint: string | null } {
  const paren = phrase.match(/\(([^)]*)\)\s*$/);
  let rest = paren ? phrase.slice(0, paren.index).trim() : phrase.trim();
  let hint = paren ? paren[1].trim() : null;

  // "Board Chair, board update p.1" — the locator often rides in a trailing
  // comma clause instead of parentheses.
  const comma = rest.match(/^(.*?),\s*((?:[^,]*\b(?:p\.|page|§|deck|update|report|notes?|review)\b[^,]*))$/i);
  if (comma) {
    rest = comma[1].trim();
    hint = [hint, comma[2].trim()].filter(Boolean).join('; ') || null;
  }
  return { attribution: rest.replace(/[.,;:\s]+$/, ''), source_hint: hint };
}

/**
 * Pull every `"…" — Speaker` pair out of a document.
 *
 * Attribution runs to the end of the clause. `//` separates stacked evidence
 * items in this corpus, and a sentence-ending period closes the phrase — but
 * only one not inside `p.1` or an initial like `M. Daugherty`.
 */
export function extractAttributedQuotes(markdown: string): AttributedQuote[] {
  const text = stripMarkdown(markdown);
  const out: AttributedQuote[] = [];
  const seen = new Set<string>();

  const re = /"([^"]{12,600})"\s*[-—–]\s*([^\n]{2,120}?)(?=\s*(?:\/\/|$|\n)|(?<!\bp)(?<![A-Z])\.\s)/gm;

  for (const m of text.matchAll(re)) {
    const quote = m[1].replace(/\s+/g, ' ').trim();
    const phrase = m[2].trim();
    if (!looksLikeSpeaker(phrase)) continue;

    const { attribution, source_hint } = splitAttribution(phrase);
    if (!attribution) continue;

    const key = `${normalizeQuote(quote)}|${normalizeQuote(attribution)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    out.push({ quote, attribution, source_hint });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** Speakers match loosely: "Board Chair" vs "M. Daugherty, Board Chair". */
function attributionAgrees(claimed: string, atSource: string): boolean {
  const a = normalizeQuote(claimed);
  const b = normalizeQuote(atSource);
  if (!a || !b) return false;
  if (a === b || b.includes(a) || a.includes(b)) return true;
  // Otherwise: share a surname or a role word.
  const tokens = (s: string) => new Set(s.split(/[^a-z]+/).filter((t) => t.length > 2));
  const [ta, tb] = [tokens(a), tokens(b)];
  for (const t of ta) if (tb.has(t)) return true;
  return false;
}

/**
 * Read the source's own attribution for a span, by looking at what surrounds it.
 *
 * Returns null when the span is bare prose — which is the finding, not a
 * failure to find one.
 */
function attributionAround(
  normalizedSource: string,
  at: number,
  len: number,
): { attributed: string | null; quoted: boolean } {
  const before = normalizedSource.slice(Math.max(0, at - 400), at);
  const after = normalizedSource.slice(at + len, at + len + 200);

  // Inside a quotation? The nearest `"` before us must be an opener: an odd
  // number of quote marks between it and the span's start.
  const quoteMarksBefore = (before.match(/"/g) ?? []).length;
  const quoted = quoteMarksBefore % 2 === 1;
  if (!quoted) return { attributed: null, quoted: false };

  // The speaker trails the closing quote: `" - m. daugherty, board chair (p.1…`
  const trailer = after.match(/^[^"]*"\s*[-—–]\s*([^\n(]{2,80})/);
  if (trailer) {
    const cand = splitAttribution(trailer[1]).attribution;
    // A trailing phrase is only an attribution if it names somebody. The corpus
    // also trails quotes with its own commentary ("— corroborates the key-hire
    // signal"), and reading that as a speaker invents a mismatch where the
    // source never claimed a speaker at all.
    if (looksLikeSpeaker(cand)) return { attributed: cand, quoted: true };
  }

  // …or it leads: `*notes (board chair):* "…"`, `**early board comment:** "…"`.
  const lead = before.match(/([^\n*>]{2,60}?):\s*[«"]?\s*$/);
  if (lead) {
    const cand = lead[1].replace(/^.*\(([^)]*)\)\s*$/, '$1').replace(/^[\s*>-]+/, '').trim();
    if (looksLikeSpeaker(cand)) return { attributed: cand, quoted: true };
  }
  return { attributed: null, quoted: true };
}

/**
 * Audit one quote against every ready chunk in scope, EXCLUDING the document
 * that makes the claim.
 *
 * `citingDocumentId` is the whole ballgame, not a filter. Without it every quote
 * verifies itself: the assessment's own line — `"He executed the CFO search
 * well…" — Board Chair` — is, in the assessment, a quoted sentence trailed by a
 * speaker. Search the corpus including that document and you find it, quoted,
 * attributed to the Board Chair, and return `verified`. The audit would confirm
 * the forgery by reading the forgery. Corroboration means an INDEPENDENT source;
 * a document is never evidence for its own attribution.
 *
 * Scoped to `orgIds` like all retrieval: a fund-wide audit must not reach into a
 * portco a caller cannot see, and "unsupported" is a safer error than a leak.
 */
export async function auditQuote(
  q: AttributedQuote,
  orgIds: string[],
  citingDocumentId: string | null = null,
): Promise<QuoteAudit> {
  const base: QuoteAudit = {
    quote: q.quote,
    claimed_attribution: q.attribution,
    source_hint: q.source_hint,
    verdict: 'unsupported',
    found_in_document_id: null,
    found_in_title: null,
    found_in_section_ref: null,
    attribution_at_source: null,
    context_at_source: null,
  };

  const needle = normalizeQuote(q.quote);
  if (needle.length < 12) return base;

  // Normalise inside the query so a hard-wrapped source still matches. `strpos`
  // over the in-scope chunks is a seq scan of a few hundred rows — cheap enough
  // that an index would be the premature half of this trade.
  const rows = await query<{
    document_id: string;
    section_ref: string | null;
    title: string;
    flat: string;
    at: number;
  }>(
    `select ch.document_id,
            ch.section_ref,
            d.title,
            lower(regexp_replace(ch.content, '\\s+', ' ', 'g')) as flat,
            strpos(lower(regexp_replace(ch.content, '\\s+', ' ', 'g')), $2) as at
       from chunks ch
       join documents d on d.id = ch.document_id
      where ch.org_id = any($1)
        and d.status = 'ready'
        and ($3::uuid is null or ch.document_id <> $3::uuid)
        and strpos(lower(regexp_replace(ch.content, '\\s+', ' ', 'g')), $2) > 0
      limit 5`,
    [orgIds, needle, citingDocumentId],
  );

  if (rows.length === 0) return base;

  // Prefer a hit that is genuinely attributed over one that is bare prose: if
  // the sentence is quoted-and-attributed anywhere, the citing document is
  // entitled to lean on it.
  const reads = rows.map((r) => ({ r, ...attributionAround(r.flat, r.at - 1, needle.length) }));
  const best = reads.find((x) => x.quoted && x.attributed) ?? reads.find((x) => x.quoted) ?? reads[0];

  const found: QuoteAudit = {
    ...base,
    found_in_document_id: best.r.document_id,
    found_in_title: best.r.title,
    found_in_section_ref: best.r.section_ref,
    attribution_at_source: best.attributed,
    context_at_source: contextAround(best.r.flat, best.r.at - 1, needle.length),
  };

  if (!best.quoted) return { ...found, verdict: 'manufactured_attribution' };
  if (!best.attributed) return { ...found, verdict: 'manufactured_attribution' };
  return {
    ...found,
    verdict: attributionAgrees(q.attribution, best.attributed) ? 'verified' : 'attribution_mismatch',
  };
}

/** The sentence plus enough on either side to see who it was about. */
function contextAround(flat: string, at: number, len: number): string {
  const from = Math.max(0, at - 180);
  const to = Math.min(flat.length, at + len + 180);
  return `${from > 0 ? '…' : ''}${flat.slice(from, to).trim()}${to < flat.length ? '…' : ''}`;
}

/** A verdict a reader must act on — the ones worth spending screen on. */
export function isFinding(v: QuoteVerdict): boolean {
  return v === 'manufactured_attribution' || v === 'attribution_mismatch';
}

export const VERDICT_LABEL: Record<QuoteVerdict, string> = {
  verified: 'Verified — the source attributes this sentence to the same speaker',
  manufactured_attribution:
    'Manufactured attribution — the sentence exists at the source as unattributed prose. Nobody is recorded saying it.',
  attribution_mismatch: 'Wrong speaker — the source attributes this sentence to someone else',
  unsupported: 'Unsupported — this sentence does not appear in any ready document in scope',
};
