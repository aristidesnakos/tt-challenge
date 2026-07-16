export type Chunk = { ordinal: number; sectionRef: string; content: string };

const MAX_CHARS = 2200;
const OVERLAP = 200;

/**
 * Chunk on markdown heading boundaries, not a blind character window.
 *
 * This corpus is heading-structured: a leadership assessment has one `##`
 * section per executive, and that section carries the score AND the evidence
 * quote that supports it. A naive fixed-size window would sever a claim from
 * its evidence — which is the reliability failure that matters here (a score
 * whose citation no longer supports it). Splitting on headings keeps each
 * person's evidence with their score, and gives every chunk a `section_ref`
 * a reader can navigate to in the source.
 */
export function chunkMarkdown(markdown: string): Chunk[] {
  const lines = markdown.split('\n');
  const sections: { ref: string; body: string[] }[] = [];
  let heading = 'Preamble';
  let buf: string[] = [];

  const flush = () => {
    if (buf.some((l) => l.trim())) sections.push({ ref: heading, body: [...buf] });
    buf = [];
  };

  for (const line of lines) {
    const m = /^(#{1,6})\s+(.*)$/.exec(line);
    if (m) {
      flush();
      heading = m[2].trim();
    }
    buf.push(line);
  }
  flush();

  const chunks: Chunk[] = [];
  let ordinal = 0;
  for (const s of sections) {
    const text = s.body.join('\n').trim();
    if (!text) continue;
    for (const piece of splitLong(text)) {
      chunks.push({ ordinal: ordinal++, sectionRef: s.ref, content: piece });
    }
  }
  return chunks;
}

/** Only oversized sections get windowed, and then with overlap so a claim
 *  straddling the seam still appears whole in one of the pieces. */
function splitLong(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + MAX_CHARS, text.length);
    if (end < text.length) {
      const br = text.lastIndexOf('\n', end);
      if (br > start + MAX_CHARS / 2) end = br;
    }
    out.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - OVERLAP, start + 1);
  }
  return out.filter(Boolean);
}
