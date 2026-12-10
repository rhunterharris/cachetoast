# Named reader and review scopes

Each document route has one named reader. It gets Hunter's words and the headline source, and answers his use first. Hunter approved it on 2026-12-08 (Decision 1 (a), Full, of the cross-process document-generation retro).

## Review scopes

Orchestrators orchestrate; separate review agents review, near the worker. Hunter set three scopes on 2026-12-09 (retro Decisions 2a and 4a, Full, every route):

- **Work, "did we do the work?"** The Work-Orchestrator launches the Stage 3 reviewer, this named reader, a separate readability and use-question reader, and the changed-number re-check. Stage 3 and the re-check use another model family than the author.
- **Repo, "does this cleanly fit into the repo?"** The Core Repo-Orchestrator checks repo rules, gates, and a clean landing.
- **Fleet, "is this presentable for the inbox?"** The Meta-Orchestrator checks the rendered page, links, inbox rules, and that each recorded work-scope outcome is a pass: named reader Yes with source, readability pass (executive-brief copy: custody check only, Playbook §4), Stage 3 approved, each changed-number re-check passed. A No, FAIL, pending outcome, or content miss goes back to the Work-Orchestrator. Meta does no content review and asks for no new table, metric, or section; it asks Hunter instead.

**Changed numbers.** The review record lists each number changed after the last cross-family review. A separate work-scope agent re-checks each one against its own primary source (the record or count behind it), not whether the sums add up. The two-round cap does not waive it: "a - but a separate review, not the meta orchestrator" (Hunter, 2026-12-09).

## Where it runs

In the existing named-reader slot of each route, at work scope: the copy (executive brief) blind cold-buyer read; the gacha UX Pass 2 skeptical critique; Stage 3 for content_mine data documents and for fleet-ops reports. Orchestrator sessions are not review slots (Hunter, 2026-12-08). It adds no reader.

## Packet

Give the reader:

1. Hunter's words with their date, verbatim from the Item Brief.
2. Each orchestrator restatement, labeled `Orchestrator translation` or `Meta translation`.
3. The primary source for the headline claim: a CRM extract for a count, the source notes for a copy claim, the paired shipped frames for UX.
4. The candidate document.

Keep the reader blind: no author drafts, earlier versions, author reasoning, or earlier review threads (Hunter, 2026-12-07).

## Output contract

1. First line: "Can Hunter use this for that, as is?" Yes or no, naming the use from Hunter's words.
2. Quote the primary-source line, or name the frame, that supports the headline, or say none does.
3. Then other critique.

If the packet lacks Hunter's dated words or a headline source, say so in the first line; the reader does not invent them. The reader can still find and check sources, as the cited-proof gate asks.

Each repo owns this in its own reader prompt and tests.
