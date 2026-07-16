# PROMPTS — your AI trail

How you drive AI tools is part of what we assess — we *want* you using them, and we want to see how. Keep this honest and lightweight: paste or export the exchanges that mattered, as you go.

This includes the **questions you asked** — of the [context-brain/](context-brain/), of your tools about the problem itself, of us by email. An engineer interrogating "who is this for and what makes it trustworthy?" before building reads very differently from one who opened with "build the thing."

For each significant exchange, a short entry like:

```
## [time] tool: claude-code
**Asked:** paste or summarize the prompt
**Got:** one line on what came back
**Did with it:** took it / rejected it because … / redirected it by …
```

What we're reading for:

- What you **delegated** to the tool vs. kept for yourself
- Whether you **verified** its output before building on it (and how)
- Where you **overrode or redirected** it — the moments the tool was wrong and you caught it
- What you asked to **understand the customer and the problem**, not just to produce code

**Commit the raw session export too.** Claude Code, Cursor, and friends can export full session transcripts — drop them in `prompts/` as-is. **We treat the raw log as the source of truth** and this file as your annotated index on top of it. Don't sanitize the export: dead ends, tool errors, and wrong turns read as experience, not failure. A trail with no wrong turns and no timestamps reads as reconstructed — the only bad version of this file.

---

*(your entries start here)*

*One entry per session export in `prompts/` — the raw `.jsonl` logs are the source of truth; times are local (EEST, UTC+3). Nothing below is sanitized; the dead ends are in the raw logs.*

## 10:29 tool: claude-code — `raw-session-85d5fce3…`
**Asked:** "You're a task reviewer, reviewing the following repo and understanding what the requirements are, and coming up with a sequence of questions for me. And we'll work through this together."
**Got:** An orientation pass over README/SPEC/context-brain and the checkpoint questions (use case, reader, cuts, data model) worked through interactively.
**Did with it:** The answers became the first six decision entries in DECISIONS.md, quoted verbatim there.

## 12:08 tool: claude-code — `raw-session-7684ca89…`
**Asked:** "You're tasked with reviewing the following work… I want us to slow down, review what we've done, after we actually formulate a set of questions that are crucial…" (typed on a keyboard with a dying `e`/`d` key — the raw log is legible anyway).
**Got:** A verified status review of the sprint; it surfaced the context-brain/data/ inconsistencies (the "Dana Whitfield" persona names a person who doesn't exist in the corpus) and shaped the five questions worth spending on the product owner.
**Did with it:** The five questions went to Sacha by email; the persona drift finding became the reader rename (Dana Whitfield → Hema Varadarajan) logged in DECISIONS.md.

## 12:35 tool: claude-code — `raw-session-6bb8fc85…`
**Asked:** "You are an excellent designer of a second brain that helps assess people based on documents… Review the current status of our project against [the requirements]."
**Got:** A design/status review of the pipeline and product surfaces mid-build.
**Did with it:** Fed the sprint that followed; see the raw log for the exchange.

## 12:54 tool: claude-code — `raw-session-d77cf5a9…`
**Asked:** "Build the must as stated in the following thread" — with the status-review handoff pasted in as the work order.
**Got:** The quote-provenance auditor (`packages/core/src/quote-audit.ts`), wired into profile generation and the dashboard. Four of its bugs produced confident, wrong verdicts and were caught only by testing against the real corpus (all four documented in DECISIONS.md, "Bugs this found in itself").
**Did with it:** Kept it after end-to-end verification: the PC2 forged-attribution trap is caught at both surfaces; PC1 (the negative control) stays clean.

## 13:45 tool: claude-code — `raw-session-bc0f2434…`
**Asked:** Pasted Sacha's emailed answers to the five questions ("Hi Sacha, …") and asked to reconcile them against the build.
**Got:** A scoring of the five answers (two already built, one built that session, two decided-not-built); an eval run at 10/15 where cross-run comparison showed two cases flipping in opposite directions on identical code — flaky assertions, not regressions; the Profiler split into its own tab.
**Did with it:** Committed as 3d110e1; carried forward "treat 10/15 as a moving baseline — re-run before diagnosing any eval failure."

## 14:01 tool: claude-code — `raw-session-637faa3d…`
**Asked:** "Why do we have empty uploads and corrupted uploads in our Documents folder of the second brain running right now?"
**Got:** They are the deliberate failure demonstrations — Pillar 1's must is that a bad file fails *itself*, visibly, without taking the pipeline down.
**Did with it:** Kept them; the wrap-up session later folded them into `npm run seed` so a clean clone reproduces them instead of depending on a deleted scratch script.

## 14:07 tool: claude-code — `raw-session-7e58bc2a…`
**Asked:** "You are a sophisticated full stack engineer in collaboration with a product manager… tap the product manager first to review the particular state of our repo… then you will wrap it up. Make sure that we have something and we can submit!"
**Got:** A PM review against SPEC tiers plus live re-verification of all four pillar musts by parallel agents. It caught: the "two deliberately failed documents" story was no longer reproducible from a clean clone (the script that created them was deleted); a PC3 false positive in the quote audit (a source *locator* parsed as a speaker, producing exactly the unfounded accusation the feature exists to avoid); four TypeScript errors; and count inconsistencies in DECISIONS.md.
**Did with it:** All four fixed and re-verified against a `make reset` clean run before the final commit. This index was written by the agent in that session — the raw logs in `prompts/` are the check against it.
