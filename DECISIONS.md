# DECISIONS — build log

> Verbatim candidate quotes captured by the agent at each checkpoint. The
> **"In your own words"** lines are intentionally blank — they're for the
> candidate's keyboard, per CLAUDE.md.

## How to run what I built

Exact steps from a clean clone. _(TODO — fill in once the app scaffold exists; target: `make up` + a documented `make seed` / dev command.)_

```
make up
# then …
```

## The use case I chose

The brain generates a **single executive profile** — one portco leader (e.g. the CFO or CTO of PC1 Vantage) assembled from the 360, leadership assessment, interview panel, and target scorecard — rendered as a **living "LLM-wiki" entity note** (one note per person). A **talent review is a rollup view** over those notes. The reader is **Dana Whitfield**, the fund's talent partner, who carries the output into board and IC rooms for decisions like flight risk, key-person exposure, and performance-vs-target — so every score must be defensible and interrogable (see `context-brain/05-talent-review.md`).

## Decisions & trade-offs

### Decision: Use case — single exec profile, built as an LLM-wiki note
- **The call:** Generate a per-person exec profile as a Karpathy-style LLM-wiki entity note; the portfolio talent review is a rollup view over notes. Person is the unit; the fund+company set the requirements the person is assessed against.
- **Said at the time:** "the requirement is to form notes in a LLM wiki format that we can chat over and continuously update"; and on keying the assessment: "A company sets targets, but what we need is to assess the person against requirements dictated by the fund & company. So profiling the person seems to be the target, right?"
- **What I gave up:** The full eager wiki-maintenance loop (one source touching 10–15 pages with auto-maintained cross-refs) — reduced to on-demand note generation + `index.md`/`log.md`.
- **In your own words (typed by you, not your agent):**

### Decision: Target reader
- **The call:** Design for Dana Whitfield (fund talent partner); the bar is a clear, defensible answer she can take into a boardroom in minutes.
- **Said at the time:** "our target user is Dana Whitfield -- we make a toold that she could also use and get clear answers in minutes"
- **What I gave up:** Optimizing for the daily power-user (Sam) or the portco HR leader (Marcus) as the primary reader.
- **In your own words (typed by you, not your agent):**

### Decision: Scope cuts
- **The call:** Ingest the markdown corpus as canonical; **skip PowerPoint**; demonstrate **docx→markdown on one file** (skip its twin to avoid double-ingest); cut streaming, reprocessing/DLQ, and access-control enforcement (keep provenance in the schema).
- **Said at the time:** on PowerPoint — "Powerpoint files should be ignored -- we need OCR and OCR is not perfect and given our timebox, we must ignore this source of information for a time in which we have room for structured evals"; on docx — "Being able to convert a docx file to markdown for digestion is also important"; on UI — "the UI needs to be simple -- streaming is not a requirement."
- **What I gave up:** Binary-format coverage of the .pptx decks, real-time token streaming, and automated retry of failed docs.
- **In your own words (typed by you, not your agent):**

### Decision: Data model — fund→portco hierarchy, provenance on every row
- **The call:** `orgs` with a fund→portco hierarchy; `org_id` FK on documents, chunks, people, notes, and evidence. A query carries a **scope**: fund scope fans out across all child portcos (the Second Brain surface), portco scope is a single company (the Portco Workspace surface). People keyed on **name + portco + role**. Document provenance keyed on **date + company + fund**.
- **Said at the time:** on entity keying — "I do agree that a name plus port code plus role will be great so that we avoid the merge identity disaster"; on isolation — "one must be able to view the talent that is part of the Fund's companies, when that is requested. I.e. What are the scores of the CEOs we are managing ?"; on staleness — "When a new docs lands we should use date+company+fund as the key."
- **What I gave up:** Hard per-org enforcement (schema-per-org / row-level security) — provenance and scope are modeled and filtered, but not authz-enforced in this slice.
- **In your own words (typed by you, not your agent):**

### Decision: Grounding & confidence — pass through and cite
- **The call:** Every claim/score cites a real source passage; confidence is the corpus's own signal, passed through and cited, never fabricated; "I don't know" when the corpus is silent.
- **Said at the time:** "I'd say that we need to pass through something that is honest and traceable. Just pass through and cite."
- **What I gave up:** A computed/model-derived confidence score (rejected as less honest and harder to trace).
- **In your own words (typed by you, not your agent):**

### Decision: Retrieval architecture — one pipeline, two layers (not a bake-off)
- **The call:** Reject building two competing retrieval pipelines to compare. Build one pipeline with two layers: (1) raw chunks + local embeddings in pgvector as the citation/grounding substrate, and (2) LLM-wiki entity notes as compiled artifacts built on top of layer 1 and re-embedded. Reliability is verified not by a retriever bake-off but by a small **golden-question eval** (Dana's 7 boardroom questions + refusal traps, each with an expected source passage). Rationale: at this corpus size (~8 docs/portco) retrieval recall is not the risk — identity-merge, claim–evidence integrity, and refusal discipline are, and an eval tests exactly those. The eval is also the scale insurance: at portfolio volume you can't eyeball profiles, so a golden set is the only regression guard.
- **Said at the time:** "Having a set of questions that I can verify against would be quite important. So we should focus on like answering these very basic questions"; and "do we build two pipelines, one in which we see how each of them handles the questions and answers, and then we move in that direction of building the one that's more reliable and more performant... what will become unmanageable as we grow our pipeline?"
- **What I gave up:** A rigorous two-pipeline speed/cost/quality comparison (judged out-of-scope for the timebox — it would consume the budget and ship no end-to-end slice). The eval itself is sequenced last, so if the timebox bites it is a scoped cut, not a gap.
- **In your own words (typed by you, not your agent):**

### Decision: Trust surface — contradiction side by side; reliability distinguished
- **The call:** The profile shows per-claim citations, distinguishes independent vs candidate-supplied evidence, states gaps honestly, and renders stakeholder **contradictions side by side, attributed**, so they're easy to compare. Trust is the feature, not presentation.
- **Said at the time:** "Indeed, contradiction is the differentiator. Showing it side by side in a way that is really easy to compare would make the most sense."
- **What I gave up:** A single reconciled score/narrative that hides disagreement (rejected — the disagreement is the signal Dana needs).
- **In your own words (typed by you, not your agent):**

### Decision: The profile is a board-slide, not a chat blob — HTML that carries its own evidence
- **The call:** The generated exec profile renders as a boardroom-legible HTML artifact — a slide, not a transcript — where every number on the face of it unfolds into its evidence in place. This answers the tension in `context-brain/05-talent-review.md`: *"the reader who matters most is the one who doesn't use the app"* — the partner who meets "4.2" on a board slide and must act on it. If the interrogation path lives only in our UI, defensibility dies the moment the number is pasted into a deck. Making the slide itself the interrogation surface means the evidence travels with the claim.
- **Said at the time:** "having a scorecard that is presented in HTML a la powerpoint would result in a transparency and immediacy that is of high value to everyone in the value chain"
- **Tier check:** Pillar 3 **must** (generate a document, saved back) + **should** (evidence per claim, metadata, flags, next steps). Not scope creep: `apps/web/src/views/Profile.tsx` is imported by `App.tsx:8` and does not exist — the profile must be rendered *somehow*, so its shape is work already owed, not work added.
- **What I gave up:** Chat-bubble rendering of the generated document. Deliberately **not** taken: slide chrome, charts, transitions — `05-talent-review.md` warns that *"a weak answer adds polish… without touching the reason the number can't be trusted."* The PowerPoint quality being borrowed here is **immediacy and one-screen legibility**, not deck aesthetics.
- **In your own words (typed by you, not your agent):**

## What I cut

- **PowerPoint (.pptx) ingestion** — decks have markdown twins; not worth the parsing time.
- **Office binaries generally** — markdown twins are canonical; one docx is converted only to demonstrate the capability.
- **Streaming responses**, **reprocessing / dead-letter queue**, **auth/access enforcement** — all `could`-tier; provenance and visible failure (the `must`s) are kept.

## If I had another day

- Wiki only retriever vs RAG enabled retriever tested against each other. Given the range of fund sizes, each with a varying number of companies under management, it's an interesting exercise, when time permits, to be run in parallel, as LLM context windows become larger.
