import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import { env, listOrgs } from '@brain/core';
import { chat } from './routes/chat.ts';
import { dashboard } from './routes/dashboard.ts';
import { documents } from './routes/documents.ts';
import { profiles } from './routes/profiles.ts';

const app = new Hono();

app.use('*', cors());

app.get('/api/health', (c) => c.json({ ok: true }));

/** The two surfaces the product has: the fund (cross-portfolio) and each portco
 *  (exactly one company). Everything else takes one of these as its scope. */
app.get('/api/orgs', async (c) => c.json(await listOrgs()));

app.route('/api', documents);
app.route('/api', dashboard);
app.route('/api', chat);
app.route('/api', profiles);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ error: err.message }, err.status);
  }
  console.error('[api] unhandled', err);
  return c.json({ error: 'Internal error' }, 500);
});

serve({ fetch: app.fetch, port: env.apiPort }, (info) => {
  console.log(`[api] listening on http://localhost:${info.port}`);
});
