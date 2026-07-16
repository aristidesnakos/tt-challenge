import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, RefusalError } from '../api.ts';
import type { Citation } from '../api.ts';
import { useScope } from '../lib/scope.tsx';
import { navigate } from '../lib/router.ts';
import { Markdown } from '../lib/markdown.tsx';
import { Card } from '../components/Card.tsx';
import { Button } from '../components/Button.tsx';
import { EvidencePopover } from '../components/EvidencePopover.tsx';
import { ErrorState } from '../components/States.tsx';

interface Turn {
  id: string;
  question: string;
  answer?: string;
  refused?: boolean;
  citations?: Citation[];
  error?: unknown;
  pending?: boolean;
}

/** Dana's actual boardroom questions — the ones the corpus should answer, and
 *  one it should refuse. Offering them is the fastest way to show both. */
const SUGGESTIONS = [
  'Which executives are flagged as flight risks, and what is the evidence?',
  'How does Vantage’s CFO score against the target scorecard?',
  'Where does the CEO’s view of a leader conflict with the independent assessment?',
];

function CitationMarker({ n, citation }: { n: number; citation?: Citation }) {
  if (!citation) {
    // A marker with no citation behind it is a broken promise — say so rather
    // than render a confident-looking number.
    return (
      <sup className="cite cite--orphan" title="No source was returned for this marker.">
        [{n}]
      </sup>
    );
  }
  return (
    <EvidencePopover
      variant="marker"
      evidence={{
        quote: citation.quote,
        title: citation.title,
        section_ref: citation.section_ref,
      }}
    >
      <sup className="cite">[{n}]</sup>
    </EvidencePopover>
  );
}

function GenerateProfile({ onDone }: { onDone: (id: string) => void }) {
  const { scope, org } = useScope();
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [role, setRole] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.generateProfile({ scope, person_name: name.trim(), person_role: role.trim() || undefined }),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['profiles'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      qc.invalidateQueries({ queryKey: ['documents'] });
      onDone(res.id);
    },
  });

  const refusal = mutation.error instanceof RefusalError ? mutation.error : null;

  return (
    <Card
      eyebrow="Generate"
      title="Build a profile from the record"
      subtitle={`Assembles one executive's note from every source in ${org?.name ?? 'this scope'} — cited claim by claim, and saved back into the knowledge base.`}
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && !mutation.isPending) mutation.mutate();
        }}
      >
        <div className="form__row">
          <label className="field field--grow">
            <span className="field__label">Person</span>
            <input
              className="input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Priya Balakrishnan"
            />
          </label>
          <label className="field">
            <span className="field__label">Role (optional)</span>
            <input
              className="input"
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="CFO"
            />
            <span className="field__hint">Name + role + company is the identity key.</span>
          </label>
          <div className="field field--action">
            <Button type="submit" disabled={!name.trim() || mutation.isPending}>
              {mutation.isPending ? 'Assembling…' : 'Generate profile'}
            </Button>
          </div>
        </div>
      </form>

      {mutation.isPending && (
        <p className="muted gen__note">
          Retrieving every passage that mentions this person, then writing only what the passages
          support.
        </p>
      )}

      {/* A refusal here is the product working. It gets the same care as an answer. */}
      {refusal && (
        <div className="refusal refusal--inline">
          <p className="refusal__title">No profile was generated.</p>
          <p className="refusal__body">{refusal.reason}</p>
          <p className="refusal__foot muted">
            The brain declines rather than assemble a note the corpus can't support. Check the
            spelling, try the fund scope, or ingest the source material first.
          </p>
        </div>
      )}
      {mutation.error && !refusal && <ErrorState error={mutation.error} />}
    </Card>
  );
}

export function Chat() {
  const { scope, isFund, org } = useScope();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [conversationId, setConversationId] = useState<string | undefined>();
  const endRef = useRef<HTMLDivElement>(null);

  // Scope is isolation: carrying a conversation across a scope switch would leak
  // context from one world into another. Switching scope starts a new thread.
  useEffect(() => {
    setTurns([]);
    setConversationId(undefined);
  }, [scope]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns]);

  const ask = async (question: string) => {
    const id = crypto.randomUUID();
    setTurns((t) => [...t, { id, question, pending: true }]);
    setInput('');
    try {
      const res = await api.chat({ scope, message: question, conversation_id: conversationId });
      setConversationId(res.conversation_id);
      setTurns((t) =>
        t.map((turn) =>
          turn.id === id
            ? {
                ...turn,
                pending: false,
                answer: res.answer,
                refused: res.refused,
                citations: res.citations ?? [],
              }
            : turn,
        ),
      );
    } catch (error) {
      setTurns((t) => t.map((turn) => (turn.id === id ? { ...turn, pending: false, error } : turn)));
    }
  };

  return (
    <div className="page page--chat">
      <header className="page__head">
        <div>
          <h1 className="page__title">Ask the record</h1>
          <p className="page__sub muted">
            Answers are assembled only from ingested documents in{' '}
            <strong>{isFund ? 'DAW Capital and all portcos' : (org?.name ?? 'this company')}</strong>
            . Every claim carries the passage it came from.
          </p>
        </div>
      </header>

      <div className="thread">
        {turns.length === 0 && (
          <div className="thread__empty">
            <p className="muted">Nothing asked yet in this scope. A few that this corpus can take:</p>
            <ul className="suggest">
              {SUGGESTIONS.map((s) => (
                <li key={s}>
                  <button className="suggest__btn" onClick={() => ask(s)}>
                    {s}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {turns.map((turn) => {
          const byN = new Map((turn.citations ?? []).map((c) => [c.n, c]));
          return (
            <article key={turn.id} className="turn">
              <div className="turn__q">
                <span className="eyebrow">Asked</span>
                <p className="turn__qtext">{turn.question}</p>
              </div>

              {turn.pending && (
                <div className="turn__a">
                  <div className="state">
                    <span className="state__pulse" aria-hidden="true" />
                    <span className="muted">Retrieving passages…</span>
                  </div>
                </div>
              )}

              {turn.error && (
                <div className="turn__a">
                  <ErrorState error={turn.error} />
                </div>
              )}

              {turn.answer !== undefined &&
                (turn.refused ? (
                  /* First-class "I don't know": calm, reasoned, not an error. */
                  <div className="turn__a">
                    <div className="refusal">
                      <span className="eyebrow">No grounded answer</span>
                      <Markdown text={turn.answer} className="md--answer" />
                      <p className="refusal__foot muted">
                        The knowledge base doesn't support this. That's a finding about the record,
                        not a failure of the search — the brain won't fill the gap with a guess.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="turn__a">
                    {/* Cited prose sits in ink; anything the brain says without a
                        source is marked ungrounded right in the paragraph. */}
                    <Markdown
                      text={turn.answer}
                      markUncited
                      className="md--answer"
                      renderCitation={(n) => <CitationMarker n={n} citation={byN.get(n)} />}
                    />

                    {(turn.citations ?? []).length > 0 && (
                      <div className="sources">
                        <span className="eyebrow">
                          Sources · {turn.citations!.length} passage
                          {turn.citations!.length > 1 ? 's' : ''}
                        </span>
                        <ol className="sources__list">
                          {turn.citations!.map((c) => (
                            <li key={`${c.n}-${c.chunk_id}`} className="sources__item">
                              <span className="sources__n">[{c.n}]</span>
                              <div>
                                <p className="sources__title">
                                  {c.title}
                                  {c.section_ref && <span className="muted"> · {c.section_ref}</span>}
                                </p>
                                <blockquote className="quote sources__quote">“{c.quote}”</blockquote>
                              </div>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                ))}
            </article>
          );
        })}
        <div ref={endRef} />
      </div>

      <form
        className="askbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim()) ask(input.trim());
        }}
      >
        <input
          className="input askbar__input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={`Ask about ${isFund ? 'the portfolio' : (org?.name ?? 'this company')}…`}
        />
        <Button type="submit" disabled={!input.trim()}>
          Ask
        </Button>
      </form>

      <GenerateProfile onDone={(id) => navigate(`/profiles/${id}`)} />
    </div>
  );
}
