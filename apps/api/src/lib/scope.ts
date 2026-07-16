import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { resolveScope } from '@brain/core';

/**
 * One place turns a request into a set of visible orgs.
 *
 * Handlers never read `scope` directly — they call this and get an org_id list
 * that every downstream query filters on. An unknown scope is a 400, not an
 * empty result: silently returning nothing for a typo'd org would make a
 * broken filter look like an empty knowledge base.
 */
export async function scopeFrom(c: Context): Promise<{ scope: string; orgIds: string[] }> {
  const scope = c.req.query('scope');
  if (!scope) throw new HTTPException(400, { message: 'scope query param is required' });
  return { scope, orgIds: await requireScope(scope) };
}

export async function requireScope(scope: string): Promise<string[]> {
  try {
    return await resolveScope(scope);
  } catch {
    throw new HTTPException(400, { message: `Unknown org scope: ${scope}` });
  }
}
