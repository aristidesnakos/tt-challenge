import { useQuery } from '@tanstack/react-query';
import { api } from '../api.ts';
import type { Claim } from '../api.ts';
import { useScope } from '../lib/scope.tsx';
import { navigate } from '../lib/router.ts';
import { fmtDate, fmtAgo } from '../lib/format.ts';
import { Markdown } from '../lib/markdown.tsx';
import { Card } from '../components/Card.tsx';
import { Badge, ReliabilityBadge } from '../components/Badge.tsx';
import { EvidencePopover } from '../components/EvidencePopover.tsx';
import { Loading, ErrorState } from '../components/States.tsx';

/** Same rendering rule the server uses for contradiction section keys — kept
 *  in one place there, mirrored here so the label matches what was saved. */
function humanize(s: string): string {
  return s.replace(/^contradiction:/, '').replace(/[_-]+/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
}

function evidenceOf(cl: Claim) {
  return {
    quote: cl.source_quote,
    title: cl.document_title,
    section_ref: cl.section_ref,
    attribution: cl.attribution,
    reliability: cl.reliability,
    confidence: cl.confidence,
  };
}

/** Contradiction rows are stored as sibling claims sharing a
 *  `contradiction:<section>` section — split them back out here, the same
 *  grouping the server used to write `## Where the sources disagree`. */
function groupClaims(claims: Claim[]) {
  const contradictions = new Map<string, Claim[]>();
  const evidence = new Map<string, Claim[]>();
  for (const cl of claims) {
    const isContra = (cl.section ?? '').startsWith('contradiction:');
    const bucket = isContra ? contradictions : evidence;
    const key = cl.section ?? 'general';
    if (!bucket.has(key)) bucket.set(key, []);
    bucket.get(key)!.push(cl);
  }
  return { contradictions, evidence };
}

export function ProfileView({ id }: { id: string }) {
  const { orgName } = useScope();
  const q = useQuery({ queryKey: ['profile', id], queryFn: () => api.profile(id) });

  if (q.isLoading) {
    return (
      <div className="page">
        <Loading label="Assembling the profile" />
      </div>
    );
  }
  if (q.error) {
    return (
      <div className="page">
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      </div>
    );
  }

  const { profile, claims } = q.data!;
  const { contradictions, evidence } = groupClaims(claims);

  return (
    <div className="page page--profile">
      <button type="button" className="linkbtn back-link" onClick={() => navigate('/profiles')}>
        ← All profiles
      </button>

      <header className="profile-head">
        <span className="eyebrow">Executive profile</span>
        <h1 className="profile-head__name">
          {profile.subject_name}
          {profile.subject_role ? <span className="profile-head__role"> — {profile.subject_role}</span> : null}
        </h1>
        <p className="profile-head__meta muted">
          {orgName(profile.org_id)} ·{' '}
          {profile.as_of ? `evidence as of ${fmtDate(profile.as_of)}` : 'no dated evidence'} · generated{' '}
          {fmtAgo(profile.created_at)}
        </p>
        {profile.document_id && (
          <p className="profile-head__saved">
            <Badge tone="accent">Saved to the knowledge base</Badge>
            <span className="muted"> — citable in later conversations, like any other document.</span>
          </p>
        )}
      </header>

      <Card
        eyebrow="The document"
        title="Board-ready profile"
        subtitle="Exactly what was saved back into the knowledge base — a slide, not a transcript."
      >
        <Markdown text={profile.body_md} className="md--profile" />
      </Card>

      {contradictions.size > 0 && (
        <Card
          eyebrow="Trust surface"
          title="Where the sources disagree"
          subtitle="Not averaged, not reconciled — both positions, side by side and attributed."
          tone="attention"
        >
          {[...contradictions].map(([section, cls]) => (
            <div className="contra" key={section}>
              <h3 className="contra__title">{humanize(section)}</h3>
              <div className="contra__grid">
                {cls.map((cl) => (
                  <div className="contra__pos" key={cl.id}>
                    <EvidencePopover variant="inline" evidence={evidenceOf(cl)}>
                      <p className="contra__text">{cl.claim_text}</p>
                    </EvidencePopover>
                    <p className="contra__attr muted">{cl.attribution ?? 'Unattributed'}</p>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </Card>
      )}

      <Card
        eyebrow="Trust surface"
        title="Every claim, interrogable"
        subtitle="Reliability is a fact about the source, not a judgement about the content — independent evidence is never shown the same as self-supplied evidence."
        flush
      >
        {[...evidence].map(([section, cls]) => (
          <div className="claimgrp" key={section}>
            <h3 className="claimgrp__title">{humanize(section)}</h3>
            <ul className="clist">
              {cls.map((cl) => (
                <li className="clist__item" key={cl.id}>
                  <EvidencePopover variant="inline" evidence={evidenceOf(cl)}>
                    <span className="clist__text">{cl.claim_text}</span>
                  </EvidencePopover>
                  <span className="clist__meta">
                    <ReliabilityBadge value={cl.reliability} />
                    {cl.attribution && <span className="muted"> · {cl.attribution}</span>}
                    {cl.confidence && <span className="muted"> · {cl.confidence}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </Card>
    </div>
  );
}
