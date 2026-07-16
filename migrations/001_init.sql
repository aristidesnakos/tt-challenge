-- Second Brain — schema
-- Design notes (see DECISIONS.md):
--   * Provenance lives in the data layer, not in handlers. org_id is on every
--     row that can be retrieved, so isolation is a WHERE clause, not an if-stmt.
--   * orgs is a fund -> portco hierarchy. A query carries a SCOPE: fund scope
--     fans out to all child portcos (the Second Brain surface); portco scope is
--     a single company (the Portco Workspace surface).
--   * People are keyed (org_id, name, role) to defend against identity-merge.
--   * Documents are keyed by provenance (org_id, doc_type, source_date) for
--     staleness/versioning.
--   * Generated profiles are saved back as documents (re-ingestable) AND carry
--     structured claims: per-claim citation + reliability + passed-through
--     confidence, with contradictions kept as sibling claims (never merged).

create extension if not exists vector;

-- ---------------------------------------------------------------------------
-- Orgs: fund -> portco hierarchy
-- ---------------------------------------------------------------------------
create table orgs (
  id             text primary key,          -- e.g. 'fund:daw', 'portco:PC1'
  kind           text not null check (kind in ('fund','portco')),
  name           text not null,
  parent_fund_id text references orgs(id),   -- null for the fund itself
  created_at     timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Documents: raw sources + generated artifacts. The unit of ingestion.
-- ---------------------------------------------------------------------------
create table documents (
  id            uuid primary key default gen_random_uuid(),
  org_id        text not null references orgs(id),
  doc_type      text,                         -- from front-matter
  title         text not null,
  source_path   text not null,                -- original path under data/ (or 'generated')
  object_key    text not null,                -- key in MinIO
  source_date   date,                         -- from front-matter; drives staleness
  content_sha   text not null,
  origin        text not null default 'seed'  -- 'seed' | 'upload' | 'generated'
                  check (origin in ('seed','upload','generated')),
  status        text not null default 'queued'
                  check (status in ('queued','processing','ready','failed')),
  error_message text,                          -- visible failure, not just a log line
  chunk_count   int not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index documents_org_idx on documents(org_id);
create index documents_status_idx on documents(status);

-- ---------------------------------------------------------------------------
-- Chunks: retrieval + citation substrate. org_id denormalized for scoped ANN.
-- ---------------------------------------------------------------------------
create table chunks (
  id          uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  org_id      text not null references orgs(id),
  ordinal     int  not null,                  -- position within the document
  section_ref text,                           -- heading path, e.g. 'CFO — Priya Balakrishnan'
  content     text not null,
  embedding   vector(384),                    -- all-MiniLM-L6-v2, local
  created_at  timestamptz not null default now()
);
create index chunks_embedding_idx on chunks using hnsw (embedding vector_cosine_ops);
create index chunks_org_idx on chunks(org_id);
create index chunks_document_idx on chunks(document_id);

-- ---------------------------------------------------------------------------
-- People: the entity a profile is about. Keyed to defend identity-merge.
-- ---------------------------------------------------------------------------
create table people (
  id         uuid primary key default gen_random_uuid(),
  org_id     text not null references orgs(id),
  name       text not null,
  role       text,
  created_at timestamptz not null default now(),
  unique (org_id, name, role)
);

-- ---------------------------------------------------------------------------
-- Profiles: the generated LLM-wiki note. Saved back + re-ingested as a document.
-- ---------------------------------------------------------------------------
create table profiles (
  id           uuid primary key default gen_random_uuid(),
  person_id    uuid references people(id),
  org_id       text not null references orgs(id),
  subject_name text not null,
  subject_role text,
  as_of        date,                           -- latest source_date it was built from
  body_md      text not null,                  -- the rendered note (reads like a memo)
  document_id  uuid references documents(id),  -- its own re-ingested KB entry
  created_at   timestamptz not null default now()
);
create index profiles_org_idx on profiles(org_id);

-- ---------------------------------------------------------------------------
-- Claims: structured evidence behind a profile. This is the trust surface.
--   * every claim cites a chunk (no citation, no claim)
--   * reliability distinguishes independent vs candidate-supplied evidence
--   * confidence is the corpus's own signal, passed through and cited
--   * contradictions are sibling rows sharing a `section`, never merged
-- ---------------------------------------------------------------------------
create table claims (
  id           uuid primary key default gen_random_uuid(),
  profile_id   uuid not null references profiles(id) on delete cascade,
  section      text,                           -- e.g. 'flight_risk', 'score:financial_acumen'
  claim_text   text not null,
  attribution  text,                           -- who asserts it (assessor / CEO / board)
  reliability  text check (reliability in
                 ('independent','self_supplied','observed','unknown')),
  confidence   text,                           -- passed-through signal, e.g. '0.71'
  source_quote text,                           -- the exact supporting passage
  chunk_id     uuid references chunks(id),     -- traces back to a real passage
  created_at   timestamptz not null default now()
);
create index claims_profile_idx on claims(profile_id);

-- ---------------------------------------------------------------------------
-- Conversations: multi-turn context (a conversation is how a document gets made)
-- ---------------------------------------------------------------------------
create table conversations (
  id         uuid primary key default gen_random_uuid(),
  org_scope  text not null references orgs(id),  -- fund or portco scope of the chat
  title      text,
  created_at timestamptz not null default now()
);

create table messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  role            text not null check (role in ('user','assistant')),
  content         text not null,
  citations       jsonb,                        -- [{chunk_id, document_id, title, section_ref, quote}]
  created_at      timestamptz not null default now()
);
create index messages_conversation_idx on messages(conversation_id);
