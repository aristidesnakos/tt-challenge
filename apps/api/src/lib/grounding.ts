import type { Passage } from '@brain/core';

/**
 * Grounding plumbing: passages in, citations out.
 *
 * "No citation, no claim" is a product decision (DECISIONS.md), but it only
 * holds if it is mechanical. The model is asked to mark claims with [n]; this
 * module is what makes those markers *true*:
 *
 *   - a marker that resolves to a retrieved passage becomes a citation;
 *   - a marker that resolves to nothing is stripped from the answer, because a
 *     dangling [7] looks exactly like evidence to a reader and isn't;
 *   - no markers left => refused, which is a first-class answer, not an error.
 */

export type Citation = {
  n: number;
  chunk_id: string;
  document_id: string;
  title: string;
  source: string | null;
  section_ref: string | null;
  quote: string;
  org_id: string;
};

const QUOTE_MAX = 700;

/** The passage text a reader is shown next to the claim. Trimmed for the
 *  screen, never paraphrased — the full chunk is one click away by chunk_id. */
export function quoteOf(p: Passage): string {
  const text = p.content.trim();
  if (text.length <= QUOTE_MAX) return text;
  const cut = text.lastIndexOf('\n', QUOTE_MAX);
  return `${text.slice(0, cut > QUOTE_MAX / 2 ? cut : QUOTE_MAX).trim()}…`;
}

/**
 * Render passages as a numbered block for the prompt. Each one is labelled with
 * the things that make it interrogable — which document, which section, which
 * company, what date — so the model cites provenance rather than inventing it.
 */
export function renderPassages(passages: Passage[]): string {
  return passages
    .map((p, i) => {
      const head = [
        `[${i + 1}]`,
        p.title,
        p.section_ref ? `— ${p.section_ref}` : '',
        `(org: ${p.org_id}${p.doc_type ? `, type: ${p.doc_type}` : ''}${
          p.source_date ? `, dated: ${p.source_date}` : ''
        })`,
      ]
        .filter(Boolean)
        .join(' ');
      return `${head}\n${p.content.trim()}`;
    })
    .join('\n\n');
}

/** Marker numbers found in the text, in first-appearance order, deduped.
 *  Handles `[1]`, `[1][2]` and `[1, 2]`. */
export function parseCitationMarkers(text: string): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const m of text.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const part of m[1].split(',')) {
      const n = Number(part.trim());
      if (!Number.isInteger(n) || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

/**
 * Remove markers that don't resolve to a retrieved passage.
 *
 * The model occasionally emits a [n] beyond the passage list. Left in place it
 * would render as a citation the reader can't open — the precise failure this
 * product exists to prevent. Strip it; the surrounding prose stays, uncited.
 */
export function stripDanglingMarkers(text: string, passageCount: number): string {
  return text
    .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (whole, group: string) => {
      const kept = group
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= passageCount);
      if (kept.length === 0) return '';
      if (kept.length === group.split(',').length) return whole;
      return `[${kept.join(', ')}]`;
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ +([.,;:])/g, '$1')
    .trim();
}

/** Citations for exactly the passages the answer actually cites. */
export function resolveCitations(text: string, passages: Passage[]): Citation[] {
  return parseCitationMarkers(text)
    .filter((n) => n >= 1 && n <= passages.length)
    .map((n) => {
      const p = passages[n - 1];
      return {
        n,
        chunk_id: p.chunk_id,
        document_id: p.document_id,
        title: p.title,
        source: p.doc_type,
        section_ref: p.section_ref,
        quote: quoteOf(p),
        org_id: p.org_id,
      };
    });
}
