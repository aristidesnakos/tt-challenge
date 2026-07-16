import { one, query } from './db.ts';

/**
 * Isolation is a data-layer concern (STACK.md), and the product has two surfaces:
 *
 *   The Second Brain  (fund scope)   -> the fund + every portco under it.
 *       Dana asks "what are the scores of the CEOs we're managing?" and needs
 *       to see across the portfolio. Cross-portco is the point, not a mode.
 *
 *   The Portco Workspace (portco scope) -> exactly one company.
 *       A portco HR leader sees their own company. No portco sees another.
 *
 * Every retrieval filters on the org_id set this returns. One function decides
 * visibility, so there is exactly one place to get isolation right (or wrong).
 */
export async function resolveScope(orgId: string): Promise<string[]> {
  const org = await one<{ id: string; kind: string }>(
    'select id, kind from orgs where id = $1',
    [orgId],
  );
  if (!org) throw new Error(`Unknown org scope: ${orgId}`);

  // A portco can only ever see itself.
  if (org.kind === 'portco') return [org.id];

  // A fund sees its own documents plus those of every portco beneath it.
  const children = await query<{ id: string }>(
    'select id from orgs where parent_fund_id = $1 order by id',
    [org.id],
  );
  return [org.id, ...children.map((c) => c.id)];
}

export async function listOrgs() {
  return query<{ id: string; kind: string; name: string; parent_fund_id: string | null }>(
    'select id, kind, name, parent_fund_id from orgs order by kind desc, id',
  );
}
