import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api, RefusalError } from '../api.ts';
import { useScope } from '../lib/scope.tsx';
import { navigate } from '../lib/router.ts';
import { Card } from '../components/Card.tsx';
import { Button } from '../components/Button.tsx';
import { ErrorState } from '../components/States.tsx';

export function Profiler() {
  const { scope, isFund, org } = useScope();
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
      navigate(`/profiles/${res.id}`);
    },
  });

  const refusal = mutation.error instanceof RefusalError ? mutation.error : null;

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Profiler</h1>
          <p className="page__sub muted">
            Assembles one executive's note from every source in{' '}
            <strong>{isFund ? 'DAW Capital and all portcos' : (org?.name ?? 'this company')}</strong>{' '}
            — cited claim by claim, and saved back into the knowledge base.
          </p>
        </div>
      </header>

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
    </div>
  );
}
