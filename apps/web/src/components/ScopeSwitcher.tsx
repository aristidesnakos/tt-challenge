import type { Org } from '../api.ts';

interface Props {
  orgs: Org[];
  value: string;
  onChange: (orgId: string) => void;
}

/**
 * Isolation is the customer's #1 gate, so the scope control is not a filter
 * tucked in a toolbar — it is the product's mode switch, always visible, and
 * the two worlds are labelled by *name*, not by a dropdown value:
 *
 *   fund scope   -> The Second Brain    (the fund + every portco beneath it)
 *   portco scope -> Portco Workspace    (exactly one company, and it says so)
 */
export function ScopeSwitcher({ orgs, value, onChange }: Props) {
  const fund = orgs.find((o) => o.kind === 'fund');
  const portcos = orgs.filter((o) => o.kind === 'portco');

  return (
    <div className="scope" role="group" aria-label="Data scope">
      {fund && (
        <button
          type="button"
          className={`scope__btn scope__btn--fund ${value === fund.id ? 'is-active' : ''}`}
          aria-pressed={value === fund.id}
          onClick={() => onChange(fund.id)}
        >
          {fund.name}
          <span className="scope__sub">all portcos</span>
        </button>
      )}
      <span className="scope__rule" aria-hidden="true" />
      {portcos.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`scope__btn ${value === p.id ? 'is-active' : ''}`}
          aria-pressed={value === p.id}
          onClick={() => onChange(p.id)}
        >
          {p.name}
          <span className="scope__sub">{p.id.replace('portco:', '')} only</span>
        </button>
      ))}
    </div>
  );
}
