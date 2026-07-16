/**
 * The API contract, in one place.
 *
 * Types mirror apps/api. Every fetch goes through `request()` so that a dead
 * backend surfaces as a typed ApiError the views can render calmly — the app
 * must be presentable before the API exists.
 */

export type OrgKind = 'fund' | 'portco';

export interface Org {
  id: string;
  kind: OrgKind;
  name: string;
  parent_fund_id: string | null;
}

export type DocStatus = 'queued' | 'processing' | 'ready' | 'failed';
export type DocOrigin = 'seed' | 'upload' | 'generated';

export interface Doc {
  id: string;
  org_id: string;
  title: string;
  doc_type: string | null;
  source_date: string | null;
  status: DocStatus;
  error_message: string | null;
  chunk_count: number;
  origin: DocOrigin;
  created_at: string;
}

export interface Citation {
  n: number;
  chunk_id: string;
  document_id: string;
  title: string;
  section_ref: string | null;
  quote: string;
  org_id: string;
}

export interface AttentionItem {
  kind: string;
  label: string;
  detail: string | null;
  org_id: string;
}

export interface ProfileSummary {
  id: string;
  subject_name: string;
  subject_role: string | null;
  org_id: string;
  as_of: string | null;
  created_at: string;
}

export interface Dashboard {
  status_counts: Record<DocStatus, number>;
  documents_total: number;
  chunks_total: number;
  recent_documents: Doc[];
  failed_documents: Doc[];
  profiles: ProfileSummary[];
  attention: AttentionItem[];
}

export interface ChatResponse {
  conversation_id: string;
  answer: string;
  refused: boolean;
  citations: Citation[];
}

/** Reliability is the point of the trust surface: uneven evidence must look uneven. */
export type Reliability = 'independent' | 'self_supplied' | 'observed' | 'unknown';

export interface Claim {
  id: string;
  section: string | null;
  claim_text: string;
  attribution: string | null;
  reliability: Reliability | null;
  confidence: string | null;
  source_quote: string | null;
  chunk_id: string | null;
  document_title: string | null;
  section_ref: string | null;
}

export interface Profile {
  id: string;
  subject_name: string;
  subject_role: string | null;
  org_id: string;
  as_of: string | null;
  body_md: string;
  created_at: string;
  document_id: string | null;
}

export interface ProfileDetail {
  profile: Profile;
  claims: Claim[];
}

/** A 409 from /profiles/generate is a *considered answer*, not a failure. */
export interface Refusal {
  refused: true;
  reason: string;
}

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

/** A refusal surfaced through the error channel (HTTP 409), carried intact. */
export class RefusalError extends Error {
  reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'RefusalError';
    this.reason = reason;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    throw new ApiError('The API is not reachable. Is `npm run api` running?', 0, null);
  }

  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!res.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body
        ? String((body as any).error)
        : body && typeof body === 'object' && 'reason' in body
          ? String((body as any).reason)
          : `Request failed (${res.status})`;
    throw new ApiError(message, res.status, body);
  }
  return body as T;
}

export const api = {
  orgs: () => request<Org[]>('/api/orgs'),

  documents: (scope: string) =>
    request<Doc[]>(`/api/documents?scope=${encodeURIComponent(scope)}`),

  addDocument: (input: {
    org_id: string;
    title: string;
    content: string;
    doc_type?: string;
    source_date?: string;
  }) => request<{ id: string }>('/api/documents', { method: 'POST', body: JSON.stringify(input) }),

  dashboard: (scope: string) =>
    request<Dashboard>(`/api/dashboard?scope=${encodeURIComponent(scope)}`),

  chat: (input: { scope: string; message: string; conversation_id?: string }) =>
    request<ChatResponse>('/api/chat', { method: 'POST', body: JSON.stringify(input) }),

  profiles: (scope: string) =>
    request<ProfileSummary[]>(`/api/profiles?scope=${encodeURIComponent(scope)}`),

  profile: (id: string) => request<ProfileDetail>(`/api/profiles/${encodeURIComponent(id)}`),

  generateProfile: async (input: { scope: string; person_name: string; person_role?: string }) => {
    try {
      return await request<{ id: string }>('/api/profiles/generate', {
        method: 'POST',
        body: JSON.stringify(input),
      });
    } catch (err) {
      // 409 = the corpus can't support a profile for this person. That is the
      // brain behaving correctly; hand it to the UI as a refusal, not an error.
      if (err instanceof ApiError && err.status === 409) {
        const reason =
          (err.body && typeof err.body === 'object' && 'reason' in err.body
            ? String((err.body as Refusal).reason)
            : null) ?? 'The knowledge base does not hold enough evidence for this person.';
        throw new RefusalError(reason);
      }
      throw err;
    }
  },
};
