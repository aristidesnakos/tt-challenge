# DECISIONS — build log

> Verbatim candidate quotes captured by the agent at each checkpoint. The
> **"In your own words"** lines are intentionally blank — they're for the
> candidate's keyboard, per CLAUDE.md.

## How to run what I built

Exact steps from a clean clone. Six commands, in this order — none of them are optional.

```bash
git clone <repo> && cd tt-challenges
cp .env.example .env          # then paste your ANTHROPIC_API_KEY into it
npm install                   # npm workspaces: root + packages/core + apps/*
make up                       # Postgres+pgvector :5432, MinIO :9000/:9001, ElasticMQ :9324
npm run setup                 # applies migrations/*.sql, creates the MinIO bucket + queue, seeds orgs
npm run seed                  # walks data/, uploads to MinIO, enqueues — the worker does the rest
npm run dev                   # api :8787 + worker + web :5173, together
open http://localhost:5173
```

**Notes for whoever runs this:**

- **`npm run setup` must precede `npm run seed`.** Setup applies the migrations; seeding inserts into `documents` and fails with `relation "documents" does not exist` without it. Setup is idempotent (transactional, with a `schema_migrations` ledger) — re-running is safe.
- **Ingestion is asynchronous by design**, so `npm run seed` returns *before* the corpus is searchable. Watch it land on the Documents view, or:
  `docker exec second-brain-db-1 psql -U brain -d secondbrain -c "select status, count(*) from documents group by 1;"`
  Expect **30 `ready`** (29 markdown + one converted `.docx`). Two `failed` rows are deliberate — see below.
- **The two `failed` documents are intentional**, seeded by `npm run seed` itself (one points at an object that was never written, one is empty) to prove the pipeline contains failure rather than dying of it. A bad document fails *itself*, visibly, with a readable reason; the worker survives and the next document ingests clean.
- **Postgres credentials are `brain` / `brain`, database `secondbrain`** (not `postgres` — `make psql` gets it right).
- **The Anthropic key is only needed for chat and generate.** Ingestion, embedding, and retrieval run entirely locally (MiniLM, 384-dim), so the pipeline works keyless; the API degrades to a 503 with a reason rather than crashing.

**To see the thing actually work**, generate the profile the corpus has the most to say about — PC1's CTO, the fund's single largest people-linked EV exposure (~$26M):

```bash
curl -X POST http://localhost:8787/api/profiles/generate \
  -H 'content-type: application/json' \
  -d '{"scope":"portco:PC1","person_name":"Anika Sørensen","person_role":"CTO"}'
```

Takes ~50s (no streaming — a documented cut). Then open it from the Profiles view. It renders per-claim evidence, the CEO-vs-assessor contradiction on her retention risk side by side and attributed, and the gaps it can't close.

## The use case I chose

The brain generates a **single executive profile** — one portco leader (e.g. the CFO or CTO of PC1 Vantage) assembled from the 360, leadership assessment, interview panel, and target scorecard — rendered as a **living "LLM-wiki" entity note** (one note per person). A **talent review is a rollup view** over those notes. The reader is **Hema Varadarajan**, the fund's Operating Partner for Human Capital & Talent, who carries the output into board and IC rooms for decisions like flight risk, key-person exposure, and performance-vs-target — so every score must be defensible and interrogable (see `context-brain/05-talent-review.md`).

> **Reader renamed mid-build (2026-07-16).** I originally designed for "Dana Whitfield, Operating Partner for Talent" — the persona `context-brain/02-personas.md` gave me. I reported to Sacha that no such person exists in `data/`; the corpus has **Hema Varadarajan** owning talent and **Dana Deline** chairing the IC. Sacha confirmed the drift and corrected `context-brain/`, adding: *"context-brain/ is just background reading… The app never uses it. Build from data/, that is the real source."* The reader is unchanged in every respect that mattered to the design — same job, same room, same bar. Only the name was wrong, and it was wrong in the orientation layer, not the corpus. Renamed here and in the code comments, because a shipped product addressed to a person who does not exist is a tell that the corpus was never read. Kept sharp: bare "Dana" in my comments now resolves to Dana **Deline**, the IC chair — a *different* reader — so those were repointed too.

## Decisions & trade-offs

### Decision: Use case — single exec profile, built as an LLM-wiki note
- **The call:** Generate a per-person exec profile as a Karpathy-style LLM-wiki entity note; the portfolio talent review is a rollup view over notes. Person is the unit; the fund+company set the requirements the person is assessed against.
- **Said at the time:** "the requirement is to form notes in a LLM wiki format that we can chat over and continuously update"; and on keying the assessment: "A company sets targets, but what we need is to assess the person against requirements dictated by the fund & company. So profiling the person seems to be the target, right?"
- **What I gave up:** The full eager wiki-maintenance loop (one source touching 10–15 pages with auto-maintained cross-refs) — reduced to on-demand note generation + `index.md`/`log.md`.
- **In your own words (typed by you, not your agent):**

### Decision: Target reader
- **The call:** Design for the fund's talent partner — named Dana Whitfield at the time, corrected to **Hema Varadarajan** once the corpus was checked (see the note above); the bar is a clear, defensible answer they can take into a boardroom in minutes.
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
- **Amendment — the hole we found in pass-through (verified, mid-build):** Pass-through assumes the assessor's citations are sound. **They are not.** Two verified instances:
  - **Quote drift on the corpus's largest EV exposure (~$26M).** `PC1/inbox/markdown/interview-notes-exec-panel.md:66` reads *"You will get two years **if you're lucky** and if you pay her like she's irreplaceable — **because she is**."* The assessment reproduces it (`leadership-assessment-2026.md:80`) as *"You'll get two years if you pay her like she's irreplaceable."* — presented as verbatim evidence. "If you're lucky" **is** the warning; without it, two years reads as a plan rather than the optimistic case.
  - **A self-report laundered into third-party evidence.** `PC2/inbox/markdown/q2-2026-board-deck.md:91` attributes "Net collections are at 92 against a 98 plan…" to **VP RCM W. Tran** — about his own function. `PC2/.../leadership-assessment-2026.md:95` attributes the same line to the **interim CFO** and files it as evidence in **Tran's own section**. That is precisely the "source-reliability blindness" failure `context-brain/05-talent-review.md:36` says the product exists to prevent — live in the data.
  - **Why this matters more than a data bug:** a claim citing the assessment **traces to a real passage**, so it passes no-citation-no-claim, the dangling-marker strip, and every golden-eval case — while being wrong about who spoke and what they said. **No citation, no claim is necessary and not sufficient.** The corpus can lie to us with a straight face, and pass-through repeats the lie with a clean citation attached.
- **The consequence for the build:** pass-through still stands for *scores and confidence* (we do not compute those). It does **not** stand for *quotes and speakers* — those get verified against the cited source before they reach the page. Verbatim-mismatch and speaker-mismatch become flags on the trust surface, not silent corrections.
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

### Decision: Conflicting sources — answer from the closest source, surface the conflict as a data-management action
- **The call:** When two documents disagree, the brain answers from the source **closest to the event** (the portco's own record beats the fund's rollup, regardless of date) and presents that as authoritative — **and** surfaces the contradiction to the user as something to *fix*, not merely to note. A contradiction is a work item against the underlying data, not just a caveat on the answer.
- **Said at the time:** "I agree with the heuristic that picking the person closest to the truth would make more sense in presenting this as authoritative, but surface the contradiction to the users of the tool would be most appropriate to decide how to manage the underlying data source, right? Ultimately, we should surface solutions for contradicting data to best manage the data"
- **Why recency is a trap here (verified):** `data/fund/raw/portfolio-construction-and-ev.md:7,50` — dated **2026-06-12**, the newest fund document — carries PC2's people-linked EV (~$31M) on "CFO seat vacant". `data/portcos/PC2/inbox/markdown/leadership-assessment-2026.md:35`, dated three weeks **earlier**, says "**Status: SEAT FILLED 2026-05-19**". The newer document is wrong. "Most recent wins" would confidently return a stale fact on the fund's own EV model.
- **Refines the trust-surface decision:** not every disagreement is the same shape. A **stale fact** ("is the seat filled?") has a knowable answer and should be resolved — showing two answers reads as broken, not honest. A **judgment disagreement** (CEO says Anika's retention risk is low, the assessor says medium-high — `PC1/inbox/markdown/leadership-assessment-2026.md:46`) must stay side by side, attributed, unmerged. The earlier "never merge" rule applies to the second kind only.
- **Tier check:** Pillar 2 **must** (grounded, never invents) + Pillar 3 **should** (flags/alerts). The "fix the source" surface reuses the Dashboard's existing "what needs you" attention model rather than adding a new screen.
- **What I gave up:** A single precedence rule applied uniformly to all disagreement — rejected because it either resolves judgment calls the fund needs to see, or refuses to answer questions that have a real answer.
- **In your own words (typed by you, not your agent):**

### Decision: Quote provenance is checked in code, not asked of the model
- **The call:** Build the quote-attribution check and cut the rest of the round-2 feedback. When a document quotes a sentence and names a speaker, the brain verifies that sentence against an **independent** source and reports when the attribution fails. Findings ship on the generated profile (above the evidence) and on the dashboard (before anyone generates anything).
- **How the call was made:** Presented the three outstanding items from Sacha's answers with tiers and sizing; the choice was **"quote-check only"**, over doing all three, on the reasoning that it is the one Sacha named as *"the whole point"* and the one that can be *enforced* rather than requested. The precedence/stale-vs-disagreement work is logged above as a decision but is **not implemented** — see What I cut.
- **Tier check:** Pillar 3 **should** (*"flags or alerts"* among the artifacts that make a document trustworthy). Not a must. Verified the four musts still run before and after: 30 seeded documents `ready`, 2 deliberately `failed`, generate → save → dashboard intact.
- **Why this one is different from a prompt rule:** `SYSTEM` in `profiles.ts` already asks the model to copy quotes verbatim. That is a request. `packages/core/src/quote-audit.ts` extracts each `"…" — Speaker` pair, finds the sentence in other documents, and reads what the source actually attributes it to. The verdict is computed, so it holds whether or not the model cooperates. **`CLAUDE.md` asks us to distinguish what is enforced from what is merely asked — this is the line, and this decision moves one claim across it.**
- **The corpus case it catches (verified end to end):** `PC2/inbox/markdown/leadership-assessment-2026.md:63` builds Priya Nair's eased-flight-risk case on *"He executed the CFO search well and has stabilized the senior team." — Board Chair, board update p.1*. In `PC2/inbox/q2-2026-board-update.md:27` that sentence is **unattributed narrative prose about the CEO** ("he"), sitting immediately after a *real* Board Chair quote — which is where the attribution was borrowed from. Every surface check passes: the source exists, p.1 exists, a Board Chair quote is on p.1. Only reading the source catches it. The generated Priya Nair profile now leads with it.
- **What it deliberately does NOT claim:** a quote it cannot locate is reported `unsupported` and is **not** a finding. Exact matching cannot separate a fabricated quote from one an assessor legitimately condensed, so an accusation there would be a guess wearing a verdict's clothes. This costs a real catch — `leadership-assessment-2026.md:52`'s *"We opened four clinics… two of them are underwater"* appears nowhere in `data/` and is very likely invented — and I would rather miss it than manufacture a charge. Same reason `self_sourced` exists: a document quoting itself has no external source, and flagging it would be crying wolf.
- **Known limits (not fixed, in the timebox):** (1) an **echo launders a forgery** — if a second document repeats the forged quote *because* it copied it, the audit finds it attributed there and returns `verified`; independence is enforced only as "not the citing document". (2) **Subject mismatch is not checked in code** — that the sentence is about the CEO while being used as evidence for Priya is left to the model to notice; only the *attribution* is machine-verified. (3) The sweep is scoped to `leadership-assessment` documents.
- **Bugs this found in itself (why "built" ≠ "works"):** the first version passed a live test by **verifying the forgery against the forgery** — searching the citing document found the quote, quoted and attributed, and returned `verified`. Three more only surfaced against real data: Postgres `strpos` counts characters while JS counts UTF-16 units, so the 🟢/🟡 status markers in these decks silently shifted every read offset; markdown gutters (`> `) and `*emphasis*` survive into stored text and broke matching; and matching per-chunk called honest quotes manufactured because chunks cut mid-quotation. Each one produced a **confident, wrong verdict** — the exact failure `05-talent-review.md` says is worse than no answer.
- **What I gave up:** the precedence rule and the stale-vs-disagreement split (both logged above, both unbuilt). Both are Should-tier; doing all three risked ending with musts unverified, which `claimed-but-broken costs more than cut-and-said-so` says is the losing trade.
- **In your own words (typed by you, not your agent):**

## What I cut

- **PowerPoint (.pptx) ingestion** — decks have markdown twins; not worth the parsing time.
- **Office binaries generally** — markdown twins are canonical; one docx is converted only to demonstrate the capability.
- **Streaming responses**, **reprocessing / dead-letter queue**, **auth/access enforcement** — all `could`-tier; provenance and visible failure (the `must`s) are kept.
- **The source-precedence rule and the stale-vs-disagreement split** — decided and argued above, **not built**. The brain therefore still renders a *stale fact* (PC2's CFO seat) the same way it renders a *genuine disagreement* (Priya's flight risk): both as unreconciled contradictions. That is known-wrong behaviour, cut with eyes open in favour of shipping the quote check, which was the one Sacha called *"the whole point"*. Named here rather than left to be discovered.

## If I had another day

- Wiki only retriever vs RAG enabled retriever tested against each other. Given the range of fund sizes, each with a varying number of companies under management, it's an interesting exercise, when time permits, to be run in parallel, as LLM context windows become larger.
