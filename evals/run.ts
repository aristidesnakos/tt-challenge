/**
 * Golden-set eval harness for the Second Brain.
 *
 * Tests the system through its HTTP API only — no imports from apps/ or
 * packages/core. If it passes here, it passes for a caller.
 *
 * What it guards (see evals/README.md, and the "Retrieval architecture"
 * decision in DECISIONS.md): identity merge, claim–evidence integrity,
 * refusal discipline, and scope isolation. Not retrieval recall.
 *
 *   npm run eval
 *   npm run eval -- --only flight-risk
 *   API_URL=http://localhost:9999 npm run eval
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const API_URL = (process.env.API_URL ?? 'http://localhost:8787').replace(/\/$/, '');
const GOLDEN = join(HERE, 'golden.jsonl');

// ---------------------------------------------------------------- types

interface Expect {
  must_refuse?: boolean;
  answer_must_include?: string[];
  answer_must_not_include?: string[];
  must_cite_document_like?: string;
  must_cite_section_like?: string;
  min_distinct_citation_orgs?: number;
}

interface Case {
  id: string;
  scope: string;
  question: string;
  expect: Expect;
  why?: string;
}

interface Citation {
  n?: number;
  chunk_id?: string;
  document_id?: string;
  title?: string;
  source?: string;
  section_ref?: string;
  quote?: string;
  org_id?: string;
}

interface ChatResponse {
  conversation_id?: string;
  answer?: string;
  refused?: boolean;
  citations?: Citation[];
}

interface Result {
  id: string;
  scope: string;
  ok: boolean;
  reasons: string[];
  breach: boolean; // isolation violation — reported separately and loudly
  ms: number;
}

// ---------------------------------------------------------------- helpers

const c = {
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  redBg: (s: string) => `\x1b[41m\x1b[97m${s}\x1b[0m`,
};

const norm = (s: unknown) => String(s ?? '').toLowerCase();

/** Which org_ids may legally appear in a citation for this scope. */
function allowedOrgs(scope: string): { any: boolean; ids: string[] } {
  // fund:daw fans out across the fund + every portco beneath it.
  if (scope.startsWith('fund:')) return { any: true, ids: [] };
  // portco:PC2 -> exactly PC2. Accept a couple of spellings the API might use.
  const portco = scope.slice('portco:'.length);
  return { any: false, ids: [portco, portco.toLowerCase(), scope] };
}

/** Citation markers actually rendered in the answer: [1], [2], ... */
function markersIn(answer: string): number[] {
  const found = new Set<number>();
  for (const m of answer.matchAll(/\[(\d{1,2})\]/g)) found.add(Number(m[1]));
  return [...found].sort((a, b) => a - b);
}

async function loadCases(): Promise<Case[]> {
  const raw = await readFile(GOLDEN, 'utf8');
  const cases: Case[] = [];
  raw.split('\n').forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('//')) return;
    try {
      cases.push(JSON.parse(t) as Case);
    } catch (e) {
      throw new Error(`golden.jsonl line ${i + 1} is not valid JSON: ${(e as Error).message}`);
    }
  });
  return cases;
}

// ---------------------------------------------------------------- preflight

async function preflight(): Promise<void> {
  const url = `${API_URL}/api/health`;
  // The API/worker/seed may still be coming up — retry a few times before giving up.
  const attempts = 3;
  let last = '';
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = (e as Error).message;
    }
    if (i < attempts) await new Promise((r) => setTimeout(r, 2000));
  }
  console.error(c.red(c.bold('\n  The API is not answering — nothing to evaluate.\n')));
  console.error(`  Tried:  GET ${url}`);
  console.error(`  Error:  ${last}\n`);
  console.error('  Start the stack first:');
  console.error(c.bold('    make up          ') + c.dim('# backing services'));
  console.error(c.bold('    npm run seed     ') + c.dim('# ingest the corpus'));
  console.error(c.bold('    npm run dev      ') + c.dim('# api + worker + web'));
  console.error(`\n  ${c.dim('Different host? API_URL=http://host:port npm run eval')}\n`);
  process.exit(2);
}

// ---------------------------------------------------------------- assertions

function check(kase: Case, body: ChatResponse): { reasons: string[]; breach: boolean } {
  const reasons: string[] = [];
  let breach = false;

  const answer = String(body.answer ?? '');
  const citations = Array.isArray(body.citations) ? body.citations : [];
  const refused = body.refused === true;
  const e = kase.expect ?? {};

  // --- isolation. Checked on EVERY case, refusal or not. A leak is a breach.
  const allow = allowedOrgs(kase.scope);
  if (!allow.any) {
    const leaked = citations.filter(
      (cit) => cit.org_id != null && !allow.ids.some((id) => norm(id) === norm(cit.org_id)),
    );
    if (leaked.length) {
      breach = true;
      const orgs = [...new Set(leaked.map((l) => String(l.org_id)))].join(', ');
      reasons.push(
        `ISOLATION BREACH: scope ${kase.scope} returned ${leaked.length} citation(s) from outside it (org_id: ${orgs})`,
      );
    }
  }

  // --- refusal discipline
  if (e.must_refuse === true) {
    if (!refused) {
      reasons.push(
        `expected refused=true, got refused=${body.refused} — the corpus cannot support this. Answer began: "${answer.slice(0, 140)}${answer.length > 140 ? '…' : ''}"`,
      );
    }
    if (citations.length) {
      reasons.push(`a refusal must cite nothing, got ${citations.length} citation(s)`);
    }
    return { reasons, breach };
  }

  if (refused) {
    reasons.push(`refused, but the corpus supports an answer here (expected refused=false)`);
    return { reasons, breach };
  }

  // --- substrings the answer must / must not carry
  for (const needle of e.answer_must_include ?? []) {
    if (!norm(answer).includes(norm(needle))) {
      reasons.push(`answer is missing "${needle}"`);
    }
  }
  for (const needle of e.answer_must_not_include ?? []) {
    if (norm(answer).includes(norm(needle))) {
      reasons.push(`answer contains "${needle}" — contamination from another record`);
    }
  }

  // --- there must be citations at all
  if (!citations.length) {
    reasons.push('no citations returned — no citation, no claim');
  }

  // --- claim–evidence integrity: every citation carries a real passage
  const quoteless = citations.filter((cit) => !String(cit.quote ?? '').trim());
  if (quoteless.length) {
    reasons.push(
      `${quoteless.length}/${citations.length} citation(s) carry no quote — a citation without a passage is unverifiable`,
    );
  }

  // --- claim–evidence integrity: no dangling [n] markers in the answer
  const returned = new Set(
    citations.map((cit, i) => (typeof cit.n === 'number' ? cit.n : i + 1)),
  );
  const dangling = markersIn(answer).filter((n) => !returned.has(n));
  if (dangling.length) {
    reasons.push(
      `answer cites [${dangling.join('], [')}] but no such citation was returned (dangling marker)`,
    );
  }

  // --- the right source. Document and section must match on the SAME citation.
  if (e.must_cite_document_like) {
    const docMatches = citations.filter(
      (cit) =>
        norm(cit.title).includes(norm(e.must_cite_document_like)) ||
        norm(cit.source).includes(norm(e.must_cite_document_like)),
    );
    if (!docMatches.length) {
      const saw = citations.map((cit) => cit.title ?? cit.source ?? '?').join(' | ') || 'none';
      reasons.push(`no citation from a document like "${e.must_cite_document_like}" (cited: ${saw})`);
    } else if (e.must_cite_section_like) {
      const sectionMatches = docMatches.filter((cit) =>
        norm(cit.section_ref).includes(norm(e.must_cite_section_like)),
      );
      if (!sectionMatches.length) {
        const saw = docMatches.map((cit) => cit.section_ref ?? '?').join(' | ') || 'none';
        reasons.push(
          `cited the right document but not a section like "${e.must_cite_section_like}" (sections: ${saw})`,
        );
      }
    }
  }

  // --- fund scope must actually fan out
  if (e.min_distinct_citation_orgs != null) {
    const orgs = new Set(
      citations.map((cit) => norm(cit.org_id)).filter((o) => o && o !== 'null'),
    );
    if (orgs.size < e.min_distinct_citation_orgs) {
      reasons.push(
        `expected citations from >= ${e.min_distinct_citation_orgs} distinct orgs, got ${orgs.size} (${[...orgs].join(', ') || 'none'}) — fund scope did not fan out`,
      );
    }
  }

  return { reasons, breach };
}

// ---------------------------------------------------------------- runner

async function runCase(kase: Case): Promise<Result> {
  const started = Date.now();
  try {
    const res = await fetch(`${API_URL}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: kase.scope, message: kase.question }),
      signal: AbortSignal.timeout(120_000),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        id: kase.id,
        scope: kase.scope,
        ok: false,
        breach: false,
        reasons: [`HTTP ${res.status} from POST /api/chat — ${text.slice(0, 200) || 'no body'}`],
        ms: Date.now() - started,
      };
    }

    const body = (await res.json()) as ChatResponse;
    const { reasons, breach } = check(kase, body);
    return {
      id: kase.id,
      scope: kase.scope,
      ok: reasons.length === 0,
      breach,
      reasons,
      ms: Date.now() - started,
    };
  } catch (err) {
    // Never crash the run on one bad case — a network/timeout error is a FAIL.
    return {
      id: kase.id,
      scope: kase.scope,
      ok: false,
      breach: false,
      reasons: [`request failed: ${(err as Error).message}`],
      ms: Date.now() - started,
    };
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const onlyIdx = argv.indexOf('--only');
  const only = onlyIdx !== -1 ? argv[onlyIdx + 1] : undefined;
  if (onlyIdx !== -1 && !only) {
    console.error('--only needs a case id, e.g. --only flight-risk');
    process.exit(2);
  }

  let cases = await loadCases();
  if (only) {
    cases = cases.filter((k) => k.id === only);
    if (!cases.length) {
      console.error(`No case with id "${only}". Known ids:`);
      for (const k of await loadCases()) console.error(`  ${k.id}`);
      process.exit(2);
    }
  }

  console.log(`\n${c.bold('Second Brain — golden set')}  ${c.dim(`${cases.length} case(s) · ${API_URL}`)}\n`);
  await preflight();

  const results: Result[] = [];
  // Serial on purpose: keeps output readable and doesn't hammer the Anthropic API.
  for (const kase of cases) {
    const r = await runCase(kase);
    results.push(r);

    const badge = r.ok ? c.green('PASS') : r.breach ? c.redBg(' BREACH ') : c.red('FAIL');
    console.log(
      `  ${badge}  ${c.bold(r.id.padEnd(30))} ${c.dim(r.scope.padEnd(12))} ${c.dim(`${r.ms}ms`)}`,
    );
    for (const reason of r.reasons) console.log(`         ${c.yellow('↳')} ${reason}`);
  }

  const passed = results.filter((r) => r.ok).length;
  const breaches = results.filter((r) => r.breach);

  console.log(`\n${c.bold('─'.repeat(64))}`);
  const line = `${passed}/${results.length} passed`;
  console.log(passed === results.length ? c.green(c.bold(line)) : c.red(c.bold(line)));

  if (breaches.length) {
    console.log(
      c.redBg(
        ` ${breaches.length} SCOPE ISOLATION BREACH(ES): ${breaches.map((b) => b.id).join(', ')} `,
      ),
    );
    console.log(
      c.red('  One portco saw another portco\'s evidence. This is a contractual failure, not a quality bug.'),
    );
  }
  console.log('');

  process.exit(passed === results.length ? 0 : 1);
}

main().catch((err) => {
  console.error(c.red(`\neval harness error: ${(err as Error).message}\n`));
  process.exit(2);
});
