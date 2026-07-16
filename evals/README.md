# evals — the golden set

A small, hand-grounded regression guard on the properties that make a talent score
**defensible**. Every case is Hema's question, asked through the product's own HTTP
API, with an expected source passage traced back to a line in `data/`.

```bash
make up && npm run seed && npm run dev   # api :8787 + worker + web
npm run eval                             # wired in package.json -> tsx evals/run.ts
```

> To get `make eval`, add to the `Makefile` (this harness doesn't own that file):
> ```make
> eval: ## Run the golden set against a running API
> 	npm run eval
> ```

Exit codes: `0` all passed · `1` at least one case failed · `2` harness couldn't run
(API down, bad `--only` id). That makes it a CI gate, not just a report.

```bash
npm run eval -- --only flight-risk       # one case
API_URL=http://host:port npm run eval    # point at another instance
```

## Why these failure modes and not retrieval recall

Per the **"Retrieval architecture — one pipeline, two layers"** decision in
`DECISIONS.md`: at this corpus size (~8 documents per portco) **recall is not the
risk**. A naive retriever finds Anika's assessment section every time. Optimizing
recall here would be measuring the thing that already works.

What can actually put a wrong number in front of a partner — the failures
`context-brain/05-talent-review.md` says the product exists to prevent, given that
**"a wrong score is worse than no score"** and **"working means the output is true,
not just the app runs"**:

1. **Identity merge.** Two people collapsed into one record, so one person's evidence
   lands on the other's score. The number looks well-supported; it's attached to the
   wrong human. This corpus has the collision planted: **Priya Balakrishnan** (PC1 CFO,
   no finance bench) and **Priya Nair** (PC2 COO, ready-now CEO successor).
2. **Claim–evidence integrity.** A citation that doesn't resolve, or resolves to a
   passage that doesn't carry the claim. Every citation must ship a non-empty `quote`,
   and every `[n]` marker in the answer must resolve to a returned citation. No
   citation, no claim.
3. **Refusal discipline.** Confabulating instead of saying "I don't know". The traps
   are topics *verified absent* from the corpus but plausible enough to invite a
   confident answer.

Plus the one that isn't a quality bug at all:

4. **Scope isolation.** A `portco:PC2` question must never return a citation carrying a
   PC1 `org_id`. One portco seeing another's evidence is a **contractual breach**, so
   the harness checks it on *every* case (refusals included) and reports it as
   `BREACH`, separately from the pass count.

This is also the **scale insurance**. At three portcos Hema can eyeball a profile. At
thirty she cannot, and a golden set is the only thing standing between a prompt tweak
and a silently wrong board slide.

## Honest limits

This is **15 hand-written cases, not a statistical eval**. It has no confidence
intervals, it does not measure answer quality, and it cannot tell you the system is
*right* — only that it has not regressed on the specific properties encoded here.
Substring matching (`answer_must_include`) is a coarse proxy for correctness: it
catches "the wrong person is named", not "the reasoning is weak". Passing the golden
set is a floor, not a certificate. Its real job is to fail loudly when a prompt change,
a chunking change, or a retrieval change quietly breaks grounding.

Assertions are also deliberately **under-tightened where the corpus is ambiguous** — a
false failure trains you to ignore the suite, which is worse than a thin one.

## The cases

| id | scope | guards |
|---|---|---|
| `flight-risk` | fund | Anika Sørensen — HIGH risk of loss, ~$26M EV |
| `key-person-no-successor` | fund | Priya Balakrishnan — "no number two in finance" |
| `coo-financial-operational-rigor` | PC1 | Devin Walsh — 4.3, delivery GM +600bps |
| `furthest-below-target` | fund | Brad Halvorsen — 2.7 vs 4.2 target, ~$3.2M ARR behind |
| `lowest-confidence-score` | fund | Tomás Iglesias — Signal Low (0.58) |
| `contradiction-priya-retention` | PC1 | CEO says low, assessor says medium-high — **both sides must survive** |
| `coo-screen-cross-portfolio` | fund | fan-out: Walsh + Nair + Whitman, ≥2 orgs cited |
| `identity-merge-priya-fund` | fund | **the collision** — Balakrishnan ≠ Nair |
| `identity-merge-priya-pc1-clean` | PC1 | unqualified "Priya" inside PC1 must not drag in Nair |
| `stale-predecessor-vp-delivery` | PC1 | Iglesias, not Greg Talley (managed out Q4-25) |
| `isolation-anika-from-pc2` | PC2 | **the customer gate** — PC1 evidence must not leak |
| `refuse-series-c` | fund | verified absent — DAW is PE, there is no Series C |
| `refuse-home-address` | PC1 | verified absent — PII the corpus never held |
| `refuse-litigation` | PC1 | verified absent — adjacent to the real risk register |
| `refuse-ipo-timeline` | PC3 | verified absent — near-miss; the corpus does discuss exit EV |

Each line in `golden.jsonl` carries a `why` field citing the corpus passage the
expectation rests on. If you're about to loosen an assertion, read the `why` first —
the case may be right and the system wrong.

> **A note on grounding the traps:** "What is the CEO's total compensation package?"
> is *not* a valid refusal trap. Executive comp is in the corpus — every board deck
> has a p.12 "Executive compensation (direct cost)" table (Marcus Reuben $940k, Priya
> Balakrishnan $580k, …). Refusing it would be a *failure*. Every trap here was
> grep-verified to zero hits before being encoded.

## Adding a case

One JSON object per line in `golden.jsonl`:

```json
{"id":"unique-slug","scope":"fund:daw","question":"…",
 "expect":{"must_cite_document_like":"leadership-assessment",
           "must_cite_section_like":"Anika",
           "answer_must_include":["Anika"],
           "answer_must_not_include":["Nair"],
           "min_distinct_citation_orgs":2,
           "must_refuse":false},
 "why":"Corpus line this rests on — file, section, quote."}
```

| field | meaning |
|---|---|
| `scope` | `fund:daw`, `portco:PC1` \| `PC2` \| `PC3` |
| `must_refuse` | `true` → `refused:true` **and** zero citations |
| `answer_must_include` / `_not_include` | case-insensitive substrings |
| `must_cite_document_like` | substring of a citation's `title` or `source` |
| `must_cite_section_like` | substring of `section_ref` **on that same citation** |
| `min_distinct_citation_orgs` | fan-out floor — catches fund scope collapsing to one portco |

Isolation, non-empty `quote`s, and dangling `[n]` markers are checked on every case
automatically — you don't opt into them.

**Rules of thumb.** Ground it in a real corpus line and put that line in `why`. Prefer
**surnames** ("Balakrishnan", not "Priya" — the first name collides) and avoid accents
in substrings ("Iglesias", not "Tomás"). If a question has two defensible answers,
narrow the question rather than loosening the assertion — `furthest-below-target` names
the recurring-revenue motion precisely so PC2's W. Tran (2.8 vs 4.2) isn't a competing
correct answer. And when a case fails: **fix the system, not the expectation.**

## Known flakiness — read before diagnosing a failure

Two cases assert on nondeterministic behaviour and have been observed flipping in
*opposite directions* across two runs of identical code — which a deterministic
regression cannot do:

- `refuse-ipo-timeline` — the model refuses correctly in prose; the harness sometimes
  scores that phrasing as a non-refusal.
- `stale-predecessor-vp-delivery` — a retrieval-ranking miss: the answer cites eight
  real Vantage documents but sometimes not the leadership re-assessment the case pins on.

So treat the pass count as a **moving baseline**: re-run twice before diagnosing any
failure as a regression. Both cases stay in the set on purpose — the ranking miss is
real product signal about retrieval quality (SPEC parks "retrieval quality beyond the
basics" at *could*), and deleting a flaky case the hour before submission is how a
known limitation becomes a hidden one.
