import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  anthropic,
  anthropicModel,
  hasAnthropicKey,
  one,
  query,
  searchChunks,
  type Passage,
} from '@brain/core';
import { renderPassages, resolveCitations, stripDanglingMarkers } from '../lib/grounding.ts';
import { requireScope } from '../lib/scope.ts';

export const chat = new Hono();

const K = 12;
const HISTORY_TURNS = 8;

const SYSTEM = `You are the Second Brain for DAW Capital, a lower-middle-market private equity fund. You answer questions about the fund's people-documents — board decks, 360s, leadership assessments, interview notes, scorecards — for a talent partner who will carry your answer into a board or investment-committee room.

You are given a numbered list of PASSAGES retrieved from the knowledge base. These passages are the ONLY thing you know. Your rules:

1. Answer only from the passages. Never use outside knowledge, and never infer, extrapolate, or estimate beyond what a passage literally says.
2. Put a citation marker directly after each claim, naming the passage that supports it: "The close cycle runs 12 business days [3]." Every factual sentence needs one. No citation, no claim.
3. If the passages do not support an answer to the question actually asked, say plainly that the knowledge base does not contain it, and cite NOTHING — not even a passage that is topically adjacent or explains what the knowledge base covers instead. A citation on a refusal reads as evidence to the reader and is worse than no citation at all. "I don't know" is a correct and valued answer here — a confident wrong answer gets acted on before anyone checks the foundation.
4. Never invent or compute a confidence number. Where the documents state their own signal or confidence (e.g. "Signal: Medium (0.71)"), quote it and cite it. Otherwise say nothing about confidence.
5. When sources disagree, present both positions side by side with who says what — do not average, reconcile, or pick a winner. The disagreement is the finding.
6. Distinguish where the evidence comes from when the passages say: independent/back-channeled evidence is not the same as candidate-supplied or self-reported evidence, and must not be presented as if it were.
7. Passage numbers refer ONLY to the passages given in this message. Never cite a number that is not in the list.

Be direct and brief. Write for a partner, not a dashboard.`;

chat.post('/chat', async (c) => {
  const body = (await c.req.json().catch(() => null)) as {
    scope?: string;
    message?: string;
    conversation_id?: string;
  } | null;

  if (!body?.scope) throw new HTTPException(400, { message: 'scope is required' });
  if (!body.message?.trim()) throw new HTTPException(400, { message: 'message is required' });

  const scope = body.scope;
  const message = body.message.trim();
  const orgIds = await requireScope(scope);

  // A conversation belongs to a scope. Continuing a portco conversation under a
  // different scope would quietly widen what the thread can see, so it is
  // rejected rather than coerced.
  let conversationId = body.conversation_id;
  if (conversationId) {
    const conv = await one<{ id: string; org_scope: string }>(
      'select id, org_scope from conversations where id = $1',
      [conversationId],
    );
    if (!conv) throw new HTTPException(404, { message: 'Unknown conversation_id' });
    if (conv.org_scope !== scope) {
      throw new HTTPException(400, {
        message: `Conversation belongs to scope ${conv.org_scope}, not ${scope}`,
      });
    }
  } else {
    const conv = await one<{ id: string }>(
      'insert into conversations (org_scope, title) values ($1, $2) returning id',
      [scope, message.slice(0, 120)],
    );
    conversationId = conv!.id;
  }

  const passages = await searchChunks(orgIds, message, K);

  // Nothing retrieved in scope — refuse before spending a model call. This is
  // the same answer the model would (correctly) give, arrived at honestly.
  if (passages.length === 0) {
    const answer =
      'The knowledge base does not contain anything on that within this scope, so I have nothing I can stand behind. Nothing to cite.';
    await persist(conversationId, message, answer, []);
    return c.json({ conversation_id: conversationId, answer, refused: true, citations: [] });
  }

  if (!hasAnthropicKey()) {
    throw new HTTPException(503, {
      message: 'ANTHROPIC_API_KEY is not configured — grounded chat is unavailable.',
    });
  }

  const history = await query<{ role: 'user' | 'assistant'; content: string }>(
    `select role, content from messages
     where conversation_id = $1
     order by created_at asc, id asc
     limit $2`,
    [conversationId, HISTORY_TURNS * 2],
  );

  const userTurn = `PASSAGES\n${renderPassages(passages)}\n\nQUESTION\n${message}`;

  let raw: string;
  try {
    const res = await anthropic().messages.create({
      model: anthropicModel(),
      // Same reasoning as the profile route: deciding which passages actually
      // support a claim — and refusing when none do — is the work. Set adaptive
      // thinking explicitly rather than relying on a per-model default.
      thinking: { type: 'adaptive' },
      // Thinking bills against max_tokens, and 2000 was the worst ratio in the
      // build: thinking could consume the budget and truncate the answer
      // mid-sentence, stripping its citation markers on the way out. The
      // marker-strip below would then read zero citations and render it as a
      // refusal — turning a cut-off answer into "I don't know". 8000 is
      // generous for a chat turn and well under the non-streaming timeout.
      max_tokens: 8000,
      system: SYSTEM,
      messages: [
        ...history.map((h) => ({ role: h.role, content: h.content })),
        { role: 'user' as const, content: userTurn },
      ],
    });
    if (res.stop_reason === 'max_tokens') {
      throw new HTTPException(503, {
        message:
          'The answer was cut off by the output limit. That is a limit of this system, not a gap in the knowledge base — retry.',
      });
    }
    raw = res.content
      .filter((b): b is { type: 'text'; text: string; citations: null } => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
  } catch (err) {
    throw new HTTPException(502, {
      message: `Anthropic request failed: ${(err as Error).message}`,
    });
  }

  const answer = stripDanglingMarkers(raw, passages.length);
  const citations = resolveCitations(answer, passages);

  // No citation resolved => the model either declined or asserted something the
  // retrieved passages don't carry. Either way it is a refusal, not an answer.
  const refused = citations.length === 0;

  await persist(conversationId, message, answer, citations);
  return c.json({ conversation_id: conversationId, answer, refused, citations });
});

async function persist(
  conversationId: string,
  userMessage: string,
  answer: string,
  citations: unknown[],
) {
  await query(
    `insert into messages (conversation_id, role, content, citations)
     values ($1, 'user', $2, null), ($1, 'assistant', $3, $4)`,
    [conversationId, userMessage, answer, JSON.stringify(citations)],
  );
}

/** Conversation history — the conversation is how a document gets made, so it
 *  has to be readable back, citations and all. */
chat.get('/conversations/:id', async (c) => {
  const id = c.req.param('id');
  const conv = await one('select id, org_scope, title, created_at from conversations where id = $1', [
    id,
  ]);
  if (!conv) throw new HTTPException(404, { message: 'Unknown conversation' });
  const messages = await query(
    `select id, role, content, citations, created_at from messages
     where conversation_id = $1 order by created_at asc, id asc`,
    [id],
  );
  return c.json({ conversation: conv, messages });
});

export type { Passage };
