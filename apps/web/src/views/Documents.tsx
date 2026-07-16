import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api.ts';
import type { Doc } from '../api.ts';
import { useScope } from '../lib/scope.tsx';
import { fmtAgo, fmtDate } from '../lib/format.ts';
import { Card } from '../components/Card.tsx';
import { Table } from '../components/Table.tsx';
import { StatusPill } from '../components/StatusPill.tsx';
import { Badge } from '../components/Badge.tsx';
import { Button } from '../components/Button.tsx';
import { Loading, ErrorState, EmptyState } from '../components/States.tsx';

function AddDocument({ onAdded }: { onAdded: (id: string) => void }) {
  const { orgs, scope, isFund } = useScope();
  const qc = useQueryClient();

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [orgId, setOrgId] = useState(scope);
  const [docType, setDocType] = useState('');
  const [sourceDate, setSourceDate] = useState('');
  const [content, setContent] = useState('');

  const mutation = useMutation({
    mutationFn: () =>
      api.addDocument({
        org_id: orgId,
        title: title.trim(),
        content,
        doc_type: docType.trim() || undefined,
        source_date: sourceDate || undefined,
      }),
    onSuccess: (res) => {
      setTitle('');
      setContent('');
      setDocType('');
      setSourceDate('');
      setOpen(false);
      qc.invalidateQueries({ queryKey: ['documents'] });
      qc.invalidateQueries({ queryKey: ['dashboard'] });
      onAdded(res.id);
    },
  });

  if (!open) {
    return (
      <Button variant="ghost" onClick={() => setOpen(true)}>
        Add a document
      </Button>
    );
  }

  const valid = title.trim().length > 0 && content.trim().length > 0;

  return (
    <Card
      eyebrow="Add to the knowledge base"
      title="New document"
      subtitle="Paste markdown. It is queued, chunked and embedded like any seeded file — you'll watch it move below."
      aside={
        <button className="linkbtn" onClick={() => setOpen(false)}>
          Cancel
        </button>
      }
    >
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !mutation.isPending) mutation.mutate();
        }}
      >
        <div className="form__row">
          <label className="field field--grow">
            <span className="field__label">Title</span>
            <input
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Q3 board review — Vantage"
              required
            />
          </label>
          <label className="field">
            <span className="field__label">Belongs to</span>
            <select className="input" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                  {o.kind === 'fund' ? ' (fund)' : ''}
                </option>
              ))}
            </select>
            {/* Provenance is chosen at the door, not repaired later. */}
            <span className="field__hint">
              {isFund
                ? 'Fund-level documents are visible across the portfolio; a portco document is not.'
                : 'Filed to this company only.'}
            </span>
          </label>
        </div>

        <div className="form__row">
          <label className="field">
            <span className="field__label">Type</span>
            <input
              className="input"
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
              placeholder="360_review"
            />
          </label>
          <label className="field">
            <span className="field__label">Source date</span>
            <input
              className="input"
              type="date"
              value={sourceDate}
              onChange={(e) => setSourceDate(e.target.value)}
            />
            <span className="field__hint">Drives staleness — what the brain treats as current.</span>
          </label>
        </div>

        <label className="field">
          <span className="field__label">Content (markdown)</span>
          <textarea
            className="input input--area"
            rows={9}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="# Reference call — …"
            required
          />
        </label>

        {mutation.error && <ErrorState error={mutation.error} />}

        <div className="form__actions">
          <Button type="submit" disabled={!valid || mutation.isPending}>
            {mutation.isPending ? 'Queueing…' : 'Queue for ingestion'}
          </Button>
          <span className="muted">Asynchronous: it lands as queued, then processing, then ready.</span>
        </div>
      </form>
    </Card>
  );
}

export function Documents() {
  const { scope, isFund, org, orgName } = useScope();
  const [watching, setWatching] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['documents', scope],
    queryFn: () => api.documents(scope),
    // Poll only while something is genuinely in flight. A dashboard that polls
    // forever is noise; one that stops when the queue drains is honest.
    refetchInterval: (query) => {
      const rows = query.state.data as Doc[] | undefined;
      const inFlight = rows?.some((d) => d.status === 'queued' || d.status === 'processing');
      return inFlight ? 1_500 : false;
    },
  });

  const docs = q.data ?? [];
  const inFlight = docs.filter((d) => d.status === 'queued' || d.status === 'processing').length;
  const failed = docs.filter((d) => d.status === 'failed').length;

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Documents</h1>
          <p className="page__sub muted">
            {isFund
              ? 'Everything DAW Capital holds — fund material and all three portcos.'
              : `${org?.name ?? 'This company'} only. Documents from other portcos are not retrievable here.`}
          </p>
        </div>
        <AddDocument onAdded={(id) => setWatching(id)} />
      </header>

      {inFlight > 0 && (
        <p className="livebar">
          <span className="livebar__dot" aria-hidden="true" />
          {inFlight} document{inFlight > 1 ? 's' : ''} in the pipeline — this table is live.
        </p>
      )}

      <Card
        eyebrow="Knowledge base"
        title={`${docs.length} document${docs.length === 1 ? '' : 's'}`}
        subtitle={
          failed > 0
            ? `${failed} failed to ingest. The error is on the row — a bad file fails alone.`
            : 'Status is on every row. Nothing is hidden in a log.'
        }
        tone={failed > 0 ? 'danger' : 'default'}
        flush
      >
        {q.isLoading ? (
          <div className="card__body">
            <Loading label="Loading documents" />
          </div>
        ) : q.error ? (
          <div className="card__body">
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          </div>
        ) : (
          <Table<Doc>
            rows={docs}
            rowKey={(r) => r.id}
            empty={
              <div className="card__body">
                <EmptyState
                  title="Nothing ingested in this scope yet."
                  detail="Seed the corpus with `npm run seed`, or add a document above and watch it go queued → ready."
                />
              </div>
            }
            columns={[
              {
                key: 'title',
                header: 'Document',
                render: (r) => (
                  <span className={watching === r.id ? 'cell-title is-watched' : 'cell-title'}>
                    {r.title}
                    {r.origin === 'generated' && (
                      <>
                        {' '}
                        <Badge tone="accent">Generated</Badge>
                      </>
                    )}
                    {r.origin === 'upload' && (
                      <>
                        {' '}
                        <Badge tone="quiet">Added here</Badge>
                      </>
                    )}
                  </span>
                ),
              },
              { key: 'org', header: 'Org', width: '16%', render: (r) => orgName(r.org_id) },
              {
                key: 'type',
                header: 'Type',
                width: '13%',
                render: (r) => <span className="muted">{r.doc_type ?? '—'}</span>,
              },
              {
                key: 'source_date',
                header: 'Source date',
                width: '12%',
                render: (r) => <span className="muted">{fmtDate(r.source_date)}</span>,
              },
              {
                key: 'chunks',
                header: 'Passages',
                width: '9%',
                align: 'right',
                mono: true,
                render: (r) => (r.status === 'ready' ? r.chunk_count : <span className="muted">—</span>),
              },
              {
                key: 'status',
                header: 'Status',
                width: '13%',
                render: (r) => <StatusPill status={r.status} />,
              },
              {
                key: 'added',
                header: 'Added',
                width: '10%',
                align: 'right',
                render: (r) => <span className="muted">{fmtAgo(r.created_at)}</span>,
              },
            ]}
            subRow={(r) =>
              r.status === 'failed' ? (
                <p className="errline">
                  <span className="errline__tag">Failed</span>
                  {r.error_message ?? 'No error message was recorded for this document.'}
                </p>
              ) : null
            }
          />
        )}
      </Card>
    </div>
  );
}
