import { useQuery } from '@tanstack/react-query';
import { api } from '../api.ts';
import { useScope } from '../lib/scope.tsx';
import { navigate } from '../lib/router.ts';
import { fmtDate, fmtAgo } from '../lib/format.ts';
import { Card } from '../components/Card.tsx';
import { Loading, ErrorState, EmptyState } from '../components/States.tsx';

export function Profiles() {
  const { scope, isFund, org, orgName } = useScope();

  const q = useQuery({ queryKey: ['profiles', scope], queryFn: () => api.profiles(scope) });

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Profiles</h1>
          <p className="page__sub muted">
            Executive notes the brain assembled from the record — each one saved back into the
            knowledge base{isFund ? ' across the portfolio' : ` for ${org?.name ?? 'this company'}`}.
          </p>
        </div>
      </header>

      <Card flush>
        {q.isLoading ? (
          <div className="card__body">
            <Loading label="Loading profiles" />
          </div>
        ) : q.error ? (
          <div className="card__body">
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          </div>
        ) : (q.data ?? []).length === 0 ? (
          <div className="card__body">
            <EmptyState
              title="No profiles in this scope."
              detail={
                <>
                  Generate one from{' '}
                  <button className="linkbtn" onClick={() => navigate('/chat')}>
                    Ask
                  </button>
                  . The brain will refuse if the corpus can't support the person.
                </>
              }
            />
          </div>
        ) : (
          <ul className="cardlist">
            {q.data!.map((p) => (
              <li key={p.id}>
                <button className="cardlist__btn" onClick={() => navigate(`/profiles/${p.id}`)}>
                  <span className="cardlist__main">
                    <span className="cardlist__title">{p.subject_name}</span>
                    <span className="muted">
                      {p.subject_role ?? 'Role not stated'} · {orgName(p.org_id)}
                    </span>
                  </span>
                  <span className="cardlist__meta muted">
                    as of {fmtDate(p.as_of)} · generated {fmtAgo(p.created_at)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
