import type { ReactNode } from 'react';

interface CardProps {
  /** Small uppercase label above the title — orientation, not decoration. */
  eyebrow?: ReactNode;
  title?: ReactNode;
  /** One line saying what this card is for. Optional; silence beats filler. */
  subtitle?: ReactNode;
  /** Right-hand side of the header: actions, counts, scope notes. */
  aside?: ReactNode;
  /** `tone` is rationed — only attention/failure surfaces earn a coloured edge. */
  tone?: 'default' | 'attention' | 'danger';
  /** Flush cards drop body padding so a table can meet the card's edge. */
  flush?: boolean;
  children?: ReactNode;
}

export function Card({
  eyebrow,
  title,
  subtitle,
  aside,
  tone = 'default',
  flush = false,
  children,
}: CardProps) {
  const hasHeader = Boolean(eyebrow || title || subtitle || aside);
  return (
    <section className={`card card--${tone}`}>
      {hasHeader && (
        <header className="card__head">
          <div>
            {eyebrow && <div className="eyebrow">{eyebrow}</div>}
            {title && <h2 className="card__title">{title}</h2>}
            {subtitle && <p className="card__subtitle">{subtitle}</p>}
          </div>
          {aside && <div className="card__aside">{aside}</div>}
        </header>
      )}
      <div className={flush ? 'card__body card__body--flush' : 'card__body'}>{children}</div>
    </section>
  );
}
