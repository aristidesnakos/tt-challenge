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
  /**
   * The document cites ITSELF ("this report", "§Bench") — the assessor speaking
   * in their own document. There is no external source to check, so there is no
   * finding to make. Not a pass and not a fail: out of the audit's jurisdiction.
   */
  | 'self_sourced'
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
  let out = '';
  for (const ch of s) {
    const i = FANCY.indexOf(ch);
    out += i === -1 ? ch : PLAIN[i];
  }
  return out.replace(/[*>]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The two halves of one rule.
 *
 * `normalizeQuote` runs in JS on the needle; `SQL_NORMALIZED` runs in Postgres
 * on the haystack. They MUST agree character for character, and the only way to
 * keep that true is to derive both from the same table — which is why FANCY and
 * PLAIN exist rather than a regex on each side.
 *
 * This is not hypothetical tidiness. The first version normalised curly
 * apostrophes in JS only, so the needle carried `bank's` while the column still
 * held `bank’s`. Every quote containing an apostrophe silently failed to match
 * and came back `unsupported` — which reads as "this source was never ingested"
 * when the truth was "our search is broken". The audit was clearing forged
 * quotes by failing to find honest ones.
 */
const FANCY = '‘’ʼ‚‛“”„–— ';
const PLAIN = "'''''\"\"\"-- ";

/**
 * Markdown furniture (`*` emphasis, `>` blockquote gutters) is dropped on BOTH
 * sides, because extraction reads markdown-stripped text while `chunks.content`
 * is stored raw.
 *
 * Both were live false alarms. A needle reading `the mix that's off` hunted a
 * haystack holding `the *mix* that's off`; worse, this corpus quotes inside
 * blockquotes, so a wrapped line stores as `…never delivered and > walked the
 * lender…` — the gutter lands mid-sentence once newlines collapse. Each miss
 * surfaced as `unsupported`: a false alarm manufactured entirely by our own
 * rendering, against a quote that was honest. Emphasis is not evidence, and
 * neither is a gutter.
 */
const SQL_NORMALIZED = (col: string) =>
  `lower(regexp_replace(translate(translate(${col}, $$${FANCY}$$, $$${PLAIN}$$), '*>', ''), '\\s+', ' ', 'g'))`;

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
/** "this report", "this assessment", "§Bench" — the document pointing at itself. */
const SELF_SOURCED_HINT = /\b(this (report|assessment|document|review)|herein|above|below)\b|^\s*§/i;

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
 * Lead-in labels play by looser rules than trailing phrases.
 *
 * A trailer has to fight off the citing author's own commentary, so
 * `looksLikeSpeaker` is strict. A label sitting in front of a quotation is
 * already asserting a source by position — `**Early board comment:**` names no
 * person and opens with a word `looksLikeSpeaker` rejects outright, but it is
 * unambiguously a claim about who spoke.
 */
function looksLikeLabel(phrase: string): boolean {
  const p = phrase.trim();
  if (!p || p.length > 70) return false;
  if (/^(see|per|cf|from|source|note that|which|and|but)\b/i.test(p)) return false;
  return ROLE_WORDS.test(p) || NAME_SHAPE.test(p) || /\b(board|verbatim|comment|notes?)\b/i.test(p);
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

  // The attribution runs to the end of its clause. Terminating it correctly is
  // what keeps `claimed_attribution` a speaker rather than a paragraph.
  //
  // `(?<!\b[A-Z])` guards INITIALS ("M. Daugherty") without disabling sentence
  // termination after an all-caps role. The obvious `(?<![A-Z])` looks
  // equivalent and is not: it refuses to end a phrase after ANY capital, and in
  // a corpus that attributes to CFO / CEO / COO / CMO that is precisely the
  // common case — the attribution then swallows the following sentence whole.
  // `\b[A-Z]` only matches a capital that stands alone as a word, i.e. a real
  // initial: the `O` of `CFO` has no word boundary before it, so `CFO.` ends the
  // clause while `M.` does not.
  const re = /"([^"]{12,600})"\s*[-—–]\s*([^\n]{2,120}?)(?=\s*(?:\/\/|$|\n)|(?<!\bp)(?<!\b[A-Z])\.\s)/gm;

  for (const m of text.matchAll(re)) {
    const quote = m[1].replace(/\s+/g, ' ').trim();
    const phrase = m[2].trim();

    // Split FIRST, then ask whether the speaker half names a person. Testing the
    // whole phrase let a locator through: PC3 trails a quote with "board deck
    // p.11 §People (echoing the CEO's hiring-era note)" — the "CEO" inside the
    // parenthetical passed looksLikeSpeaker, the parenthetical then left as the
    // hint, and the audit went on to accuse a *citation* of being a misattributed
    // quotation. A locator can't speak; only what survives the split can.
    const { attribution, source_hint } = splitAttribution(phrase);
    if (!attribution || !looksLikeSpeaker(attribution)) continue;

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

/** Words that carry no identity. Note they are mostly 3+ chars — length is not a filter. */
const STOPWORDS = new Set([
  'the', 'and', 'for', 'his', 'her', 'was', 'from', 'with', 'that', 'this', 'our', 'their',
  'who', 'has', 'had', 'are', 'not', 'but', 'all', 'any', 'per', 'see', 'also', 'said',
  'says', 'own', 'new', 'via', 'out', 'off', 'p', 'pp', 'page', 'deck', 'report', 'update',
  'notes', 'note', 'review', 'board', 'comment', 'verbatim',
]);

const significant = (s: string): Set<string> =>
  new Set(
    normalizeQuote(s)
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 1 && !STOPWORDS.has(t)),
  );

/**
 * Do two attribution strings name the same speaker?
 *
 * Rule: EVERY significant word of the more specific attribution must appear in
 * the other. "Board Chair" ⊆ "M. Daugherty, Board Chair" agrees. "interim CFO"
 * vs "prior CFO" does not — `interim` is unmatched, and those are two different
 * people, both of whom exist in this corpus.
 *
 * The tempting version — "share any token" — is catastrophically wrong HERE
 * specifically. This corpus attributes to seats far more often than to names, so
 * role words are its highest-frequency tokens, which makes them the worst
 * possible match key: `Naomi Chen, CFO` and `Marcus Webb, CFO` share `cfo` and
 * are not the same human. Any-token overlap also blessed the forged Board Chair
 * quote this module exists to catch, by matching on the word `board`. A rule
 * that returns `verified` for two different people is worse than no rule: it
 * launders the exact claim the reader trusted us to check.
 */
function attributionAgrees(claimed: string, atSource: string): boolean {
  const a = significant(claimed);
  const b = significant(atSource);
  if (!a.size || !b.size) return false;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) if (!big.has(t)) return false;
  return true;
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
  const after = normalizedSource.slice(at + len, at + len + 200);

  // Is the span inside a quotation? Count quote marks from the START OF THE
  // DOCUMENT: odd means an opener is still unclosed, so we are inside one.
  //
  // Counting within a window instead — the obvious version — makes the verdict
  // depend on where the window happens to begin. Slice 400 characters back from
  // a quote's second sentence and you may cut the opening `"` off, count zero,
  // and conclude that a properly attributed quotation is bare prose. That bug
  // shipped for one test run and accused PC1's honest documents of forgery.
  // Parity is only meaningful from a fixed origin.
  let marks = 0;
  for (let i = 0; i < at; i++) if (normalizedSource[i] === '"') marks++;
  const quoted = marks % 2 === 1;
  if (!quoted) return { attributed: null, quoted: false };

  // Bounded to the enclosing quotation: the speaker label sits just outside the
  // opening `"`, so anything before it belongs to a different quote.
  const openedAt = normalizedSource.lastIndexOf('"', at);
  const before = normalizedSource.slice(Math.max(0, openedAt - 90), openedAt);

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

  // …or it leads. This corpus attributes with a label at least as often as with
  // a trailing dash — `*Notes (VP RCM, W. Tran):* "…"`, `**Early board
  // comment:** "…"`, `**Verbatim (COO Walsh)** "…"` — and missing the label form
  // is not a missed detection, it is an inverted verdict: a quote the source
  // attributes perfectly well gets reported as "nobody said this".
  const lead = before.match(/([^\n>]{2,70}?)\s*:\s*\*{0,2}\s*$/);
  if (lead) {
    const cand = lead[1]
      .replace(/^.*\(([^)]*)\)[^(]*$/, '$1')
      .replace(/^[\s*>\-—:]+|[\s*:]+$/g, '')
      .trim();
    if (looksLikeLabel(cand)) return { attributed: cand, quoted: true };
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

  // A document quoting itself is not making a checkable claim about anyone else.
  if (SELF_SOURCED_HINT.test(q.source_hint ?? '')) return { ...base, verdict: 'self_sourced' };

  const needle = normalizeQuote(q.quote);
  if (needle.length < 12) return base;

  // Normalise inside the query so a hard-wrapped source still matches. `strpos`
  // over the in-scope chunks is a seq scan of a few hundred rows — cheap enough
  // that an index would be the premature half of this trade.
  // Search the reassembled DOCUMENT, not the chunk.
  //
  // Chunks are sized for embeddings, and they cut wherever that suits — which is
  // regularly mid-quotation. A sentence whose second half starts a new chunk
  // matches no chunk at all, so a per-chunk search reported honest, verifiable
  // quotes as `unsupported`: the retrieval unit silently became the evidence
  // unit. Stitching the chunks back in ordinal order restores the only unit that
  // means anything here — the document someone actually wrote.
  const flat = SQL_NORMALIZED(`string_agg(ch.content, ' ' order by ch.ordinal)`);
  const rows = await query<{
    document_id: string;
    title: string;
    flat: string;
  }>(
    `with doc_text as (
       select ch.document_id, d.title, ${flat} as flat
         from chunks ch
         join documents d on d.id = ch.document_id
        where ch.org_id = any($1)
          and d.status = 'ready'
          and d.origin <> 'generated'
          and ($3::uuid is null or ch.document_id <> $3::uuid)
        group by ch.document_id, d.title
     )
     select document_id, title, flat
       from doc_text
      where strpos(flat, $2) > 0
      order by title
      limit 5`,
    [orgIds, needle, citingDocumentId],
  );

  if (rows.length === 0) return base;

  // Locate the match in JS, NOT with SQL's strpos.
  //
  // Postgres counts characters; JavaScript counts UTF-16 code units. The corpus
  // is full of 🟢/🟡/🔴 status markers — one character to Postgres, two units to
  // JS — so a strpos offset handed to `slice` lands a few characters short, and
  // by a margin that varies with how many emoji precede the match. That drift
  // put the read window inside the WRONG quotation and had the audit call PC1's
  // correctly-attributed Board Chair quote manufactured. `strpos` is still fine
  // for filtering rows; it is the offset that cannot cross the language border.
  const reads = rows
    .map((r) => ({ r, at: r.flat.indexOf(needle) }))
    .filter((x) => x.at >= 0)
    .map((x) => ({ ...x, ...attributionAround(x.r.flat, x.at, needle.length) }));
  if (reads.length === 0) return base;

  // Judge the citing document against the BEST case available to it.
  //
  // A sentence can appear in several documents with different speakers attached
  // (this corpus has one quoted as the Board Chair in one deck and the Operating
  // Partner in another). If ANY independent source attributes it to the speaker
  // claimed, the claim is supported and we must say so — picking whichever
  // source sorted first and reporting a mismatch off that would be an accusation
  // decided by ORDER BY. Only when nobody corroborates the claimed speaker is
  // there a finding to make.
  const agreeing = reads.find(
    (x) => x.quoted && x.attributed && attributionAgrees(q.attribution, x.attributed),
  );
  const best = agreeing ?? reads.find((x) => x.quoted && x.attributed) ?? reads[0];

  const found: QuoteAudit = {
    ...base,
    found_in_document_id: best.r.document_id,
    found_in_title: best.r.title,
    found_in_section_ref: await sectionRefFor(best.r.document_id, needle),
    attribution_at_source: best.attributed,
    context_at_source: contextAround(best.r.flat, best.at, needle.length),
  };

  if (agreeing) return { ...found, verdict: 'verified' };
  if (best.attributed) return { ...found, verdict: 'attribution_mismatch' };
  return { ...found, verdict: 'manufactured_attribution' };
}

/**
 * Which section of the source the sentence starts in — recovered separately,
 * because the document-level search deliberately dissolved chunk boundaries and
 * `section_ref` lives on the chunk. Matching on the opening fragment keeps this
 * working when the quote itself straddles two chunks.
 */
async function sectionRefFor(documentId: string, needle: string): Promise<string | null> {
  const head = needle.slice(0, 48);
  const row = await query<{ section_ref: string | null }>(
    `select ch.section_ref
       from chunks ch
      where ch.document_id = $1
        and strpos(${SQL_NORMALIZED('ch.content')}, $2) > 0
      order by ch.ordinal
      limit 1`,
    [documentId, head],
  );
  return row[0]?.section_ref ?? null;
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
  verified: 'Verified — an independent source attributes this sentence to the same speaker',
  manufactured_attribution:
    'Manufactured attribution — the sentence exists at the source as unattributed prose. Nobody is recorded saying it.',
  attribution_mismatch: 'Wrong speaker — the source attributes this sentence to someone else',
  self_sourced: 'Self-sourced — the document is quoting itself; no external source to check',
  unsupported:
    'Unsupported — this sentence appears in no other ready document in scope. Either its source is not ingested, or nobody ever wrote it.',
};
