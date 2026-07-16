import { Fragment } from 'react';
import type { ReactNode } from 'react';

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  width?: string;
  align?: 'left' | 'right';
  /** Numeric/meta columns read better in the UI sans at small size. */
  mono?: boolean;
}

interface TableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Rendered full-width beneath a row — where an error_message belongs: inline. */
  subRow?: (row: T) => ReactNode | null;
  empty?: ReactNode;
}

/** A real table. Not cards pretending to be a table. */
export function Table<T>({ columns, rows, rowKey, subRow, empty }: TableProps<T>) {
  if (rows.length === 0 && empty) return <>{empty}</>;

  return (
    <div className="table-wrap">
      <table className="table">
        <colgroup>
          {columns.map((c) => (
            <col key={c.key} style={c.width ? { width: c.width } : undefined} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.align === 'right' ? 'is-right' : undefined}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const sub = subRow?.(row) ?? null;
            const key = rowKey(row);
            return (
              <Fragment key={key}>
                <tr className={sub ? 'has-sub' : undefined}>
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={[c.align === 'right' ? 'is-right' : '', c.mono ? 'is-mono' : '']
                        .filter(Boolean)
                        .join(' ')}
                    >
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
                {sub && (
                  <tr className="table__subrow">
                    <td colSpan={columns.length}>{sub}</td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
