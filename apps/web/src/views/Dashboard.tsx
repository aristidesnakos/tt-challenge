import { useQuery } from '@tanstack/react-query';
import { api } from '../api.ts';
import type { AttentionItem, Doc, DocStatus } from '../api.ts';
import { useScope } from '../lib/scope.tsx';
import { navigate } from '../lib/router.ts';
import { fmtAgo, fmtDate } from '../lib/format.ts';
import { Card } from '../components/Card.tsx';
import { Table } from '../components/Table.tsx';
import { StatusPill } from '../components/StatusPill.tsx';
import { Badge } from '../components/Badge.tsx';
import { Loading, ErrorState, EmptyState } from '../components/States.tsx';

/** Failure outranks weak evidence outranks everything else. Hema reads top-down. */
const ATTENTION_TONE: Record<string, 'danger' | 'attention'> = {
  failed_ingest: 'danger',
  failed: 'danger',
  thin_evidence: 'attention',
  contradiction: 'attention',
};

const ATTENTION_LABEL: Record<string, string> = {
  failed_ingest: 'Ingest failed',
  failed: 'Ingest failed',
  thin_evidence: 'Thin evidence',
  contradiction: 'Unresolved contradiction',
};

function AttentionRow({ item, orgName }: { item: AttentionItem; orgName: (id: string) => string }) {
  const tone = ATTENTION_TONE[item.kind] ?? 'attention';
  return (
    <li className={`attn attn--${tone}`}>
      <span className="attn__mark" aria-hidden="true" />
      <div className="attn__body">
        <div className="attn__head">
          <span className="attn__kind">{ATTENTION_LABEL[item.kind] ?? item.kind}</span>
          <span className="attn__org">{orgName(item.org_id)}</span>
        </div>
        <p className="attn__label">{item.label}</p>
        {item.detail && <p className="attn__detail">{item.detail}</p>}
      </div>
    </li>
  );
}

export function Dashboard() {
  const { scope, isFund, org, orgName } = useScope();

  const q = useQuery({
    queryKey: ['dashboard', scope],
    queryFn: () => api.dashboard(scope),
    // The dashboard is a live read of the pipeline, so it keeps itself honest.
    refetchInterval: 5_000,
  });

  if (q.isLoading) return <div className="page"><Loading label="Reading the knowledge base" /></div>;
  if (q.error)
    return (
      <div className="page">
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </div>
    );

  const d = q.data!;
  const counts = d.status_counts ?? { queued: 0, processing: 0, ready: 0, failed: 0 };
  const attention = d.attention ?? [];

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">What needs you</h1>
          <p className="page__sub muted">
            {isFund
              ? 'Across DAW Capital and all three portfolio companies.'
              : `Within ${org?.name ?? 'this company'} only.`}
          </p>
        </div>
        {/* Counters exist, but they are a footnote — not the headline. */}
        <dl className="ledger" aria-label="Knowledge base size">
          <div>
            <dt>Documents</dt>
            <dd>{d.documents_total ?? 0}</dd>
          </div>
          <div>
            <dt>Passages indexed</dt>
            <dd>{d.chunks_total ?? 0}</dd>
          </div>
          <div>
            <dt>Profiles</dt>
            <dd>{d.profiles?.length ?? 0}</dd>
          </div>
        </dl>
      </header>

      {/* ---- the lead: what is wrong, and what is thin ---- */}
      <Card
        eyebrow="Needs a decision"
        title={attention.length ? `${attention.length} item${attention.length > 1 ? 's' : ''}` : 'Nothing needs you'}
        subtitle="Failed ingests, profiles resting on thin evidence, and contradictions the corpus hasn't resolved."
        tone={attention.some((a) => ATTENTION_TONE[a.kind] === 'danger') ? 'danger' : attention.length ? 'attention' : 'default'}
      >
        {attention.length === 0 ? (
          <EmptyState
            title="Nothing is failing and nothing is resting on one source."
            detail="This is a real all-clear, not a green checkmark: it means no document failed ingestion and no generated profile is un-corroborated."
          />
        ) : (
          <ul className="attn-list">
            {attention.map((item, i) => (
              <AttentionRow key={`${item.kind}-${i}`} item={item} orgName={orgName} />
            ))}
          </ul>
        )}
      </Card>

      <div className="grid grid--2">
        {/* ---- pipeline ---- */}
        <Card
          eyebrow="Pipeline"
          title="Ingestion status"
          subtitle="Every document, from queue to searchable."
        >
          <ul className="pipe">
            {(['queued', 'processing', 'ready', 'failed'] as DocStatus[]).map((s) => (
              <li key={s} className={`pipe__row ${counts[s] ? '' : 'is-zero'}`}>
                <StatusPill status={s} />
                <span className="pipe__count">{counts[s] ?? 0}</span>
              </li>
            ))}
          </ul>
          {counts.failed > 0 && (
            <p className="pipe__note">
              A failed document fails alone — the rest of the pipeline kept running.{' '}
              <button className="linkbtn" onClick={() => navigate('/documents')}>
                See the error
              </button>
            </p>
          )}
        </Card>

        {/* ---- generated ---- */}
        <Card
          eyebrow="Generated"
          title="Profiles in the record"
          subtitle="Saved back into the knowledge base — citable in later conversations."
        >
          {(d.profiles ?? []).length === 0 ? (
            <EmptyState
              title="No profiles generated yet."
              detail={
                <>
                  Build one from a question in{' '}
                  <button className="linkbtn" onClick={() => navigate('/chat')}>
                    Ask
                  </button>
                  .
                </>
              }
            />
          ) : (
            <ul className="proflist">
              {d.profiles.map((p) => (
                <li key={p.id}>
                  <button className="proflist__btn" onClick={() => navigate(`/profiles/${p.id}`)}>
                    <span className="proflist__name">{p.subject_name}</span>
                    <span className="proflist__meta muted">
                      {p.subject_role ?? 'Role not stated'} · {orgName(p.org_id)}
                    </span>
                    <span className="proflist__date muted">as of {fmtDate(p.as_of)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {/* ---- what's new ---- */}
      <Card
        eyebrow="What's new"
        title="Recently ingested"
        aside={
          <button className="linkbtn" onClick={() => navigate('/documents')}>
            All documents
          </button>
        }
        flush
      >
        <Table<Doc>
          rows={d.recent_documents ?? []}
          rowKey={(r) => r.id}
          empty={
            <div className="card__body">
              <EmptyState
                title="The knowledge base is empty."
                detail="Run the seed (npm run seed) or add a document from the Documents tab."
              />
            </div>
          }
          columns={[
            {
              key: 'title',
              header: 'Document',
              render: (r) => (
                <>
                  <span className="cell-title">{r.title}</span>
                  {r.origin === 'generated' && (
                    <>
                      {' '}
                      <Badge tone="accent">Generated</Badge>
                    </>
                  )}
                </>
              ),
            },
            { key: 'org', header: 'Org', width: '18%', render: (r) => orgName(r.org_id) },
            {
              key: 'type',
              header: 'Type',
              width: '16%',
              render: (r) => <span className="muted">{r.doc_type ?? '—'}</span>,
            },
            { key: 'status', header: 'Status', width: '14%', render: (r) => <StatusPill status={r.status} /> },
            {
              key: 'added',
              header: 'Added',
              width: '12%',
              align: 'right',
              render: (r) => <span className="muted">{fmtAgo(r.created_at)}</span>,
            },
          ]}
          subRow={(r) =>
            r.status === 'failed' && r.error_message ? (
              <p className="errline">
                <span className="errline__tag">Failed</span>
                {r.error_message}
              </p>
            ) : null
          }
        />
      </Card>
    </div>
  );
}
