import { Fragment } from 'react';
import type { ReactNode } from 'react';

/**
 * A small, deliberate markdown renderer.
 *
 * It exists instead of a library for one reason: this product needs to render
 * *citation state*, not just markup. A paragraph that carries a [n] marker is
 * grounded prose and is set as such; a paragraph that carries none is the brain
 * talking without a source, and principle 3 says it must not look the same.
 * A generic renderer would flatten that distinction, which is the distinction.
 */

const INLINE = /\*\*([^*]+)\*\*|(?<!\w)\*([^*\n]+)\*(?!\w)|`([^`]+)`|\[(\d+(?:\s*,\s*\d+)*)\]/g;

export type CitationRenderer = (n: number) => ReactNode;

function inline(text: string, renderCitation?: CitationRenderer, keyBase = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  INLINE.lastIndex = 0;

  while ((m = INLINE.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}-${m.index}`;

    if (m[1] !== undefined) out.push(<strong key={key}>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<em key={key}>{m[2]}</em>);
    else if (m[3] !== undefined) out.push(<code key={key}>{m[3]}</code>);
    else if (m[4] !== undefined) {
      const ns = m[4].split(',').map((s) => Number(s.trim()));
      if (renderCitation) {
        out.push(
          <Fragment key={key}>
            {ns.map((n) => (
              <Fragment key={n}>{renderCitation(n)}</Fragment>
            ))}
          </Fragment>,
        );
      } else {
        out.push(<sup key={key}>[{m[4]}]</sup>);
      }
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const isCited = (text: string) => /\[\d+(?:\s*,\s*\d+)*\]/.test(text);

interface Props {
  text: string;
  /** Turns `[n]` into an interrogable marker. Omit and markers render as plain sups. */
  renderCitation?: CitationRenderer;
  /** When true, prose with no citation is visibly marked as ungrounded. */
  markUncited?: boolean;
  className?: string;
}

export function Markdown({ text, renderCitation, markUncited = false, className }: Props) {
  const lines = (text ?? '').replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  const paraClass = (body: string) =>
    markUncited && !isCited(body) ? 'md__p md__p--uncited' : 'md__p';

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // --- heading ---
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const level = Math.min(h[1].length, 4);
      const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4';
      blocks.push(
        <Tag key={key++} className={`md__h md__h${level}`}>
          {inline(h[2], renderCitation, `h${key}`)}
        </Tag>,
      );
      i++;
      continue;
    }

    // --- horizontal rule ---
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push(<hr key={key++} className="md__hr" />);
      i++;
      continue;
    }

    // --- fenced code ---
    if (/^```/.test(line.trim())) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) buf.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={key++} className="md__pre">
          <code>{buf.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // --- table ---
    if (line.trim().startsWith('|') && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] ?? '')) {
      const cells = (row: string) =>
        row
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const body: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) body.push(cells(lines[i++]));
      blocks.push(
        <div className="table-wrap" key={key++}>
          <table className="table table--md">
            <thead>
              <tr>
                {head.map((c, n) => (
                  <th key={n}>{inline(c, renderCitation, `th${n}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>
                  {row.map((c, n) => (
                    <td key={n}>{inline(c, renderCitation, `td${r}-${n}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // --- blockquote ---
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      const body = buf.join(' ');
      blocks.push(
        <blockquote key={key++} className="md__quote">
          {inline(body, renderCitation, `bq${key}`)}
        </blockquote>,
      );
      continue;
    }

    // --- lists ---
    const bullet = /^\s*[-*+]\s+(.*)$/;
    const ordered = /^\s*\d+\.\s+(.*)$/;
    if (bullet.test(line) || ordered.test(line)) {
      const isOrdered = ordered.test(line);
      const re = isOrdered ? ordered : bullet;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i])) {
        items.push(re.exec(lines[i])![1]);
        i++;
        // fold continuation lines into the item
        while (i < lines.length && lines[i].trim() && !re.test(lines[i]) && /^\s{2,}/.test(lines[i]))
          items[items.length - 1] += ' ' + lines[i++].trim();
      }
      const ListTag = isOrdered ? 'ol' : 'ul';
      blocks.push(
        <ListTag key={key++} className="md__list">
          {items.map((it, n) => (
            <li key={n} className={paraClass(it)}>
              {inline(it, renderCitation, `li${n}`)}
            </li>
          ))}
        </ListTag>,
      );
      continue;
    }

    // --- paragraph ---
    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|>\s?|```|\s*[-*+]\s|\s*\d+\.\s)/.test(lines[i]) &&
      !lines[i].trim().startsWith('|')
    ) {
      buf.push(lines[i++]);
    }
    const body = buf.join(' ');
    blocks.push(
      <p key={key++} className={paraClass(body)}>
        {inline(body, renderCitation, `p${key}`)}
      </p>,
    );
  }

  return <div className={className ? `md ${className}` : 'md'}>{blocks}</div>;
}
