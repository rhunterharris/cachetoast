# Named reader

Each document route has one named reader. This pattern gives that reader Hunter's words and the primary source for the headline claim, and makes it answer his use first. Hunter approved it on 2026-12-08 (Decision 1, option (a) Full, of the cross-process document-generation retro).

## Where it runs

It runs inside the existing named-reader slot of each route, at work scope or repo scope:

- copy (executive brief): the blind cold-buyer read;
- gacha UX: the Pass 2 skeptical critique;
- content_mine data documents: Stage 3;
- fleet-ops reports: Stage 3.

It runs in the session of that slot. Meta-Orchestrator and Core Repo-Orchestrator sessions are not review slots: Hunter ruled on 2026-12-08 that the skill comes from fleet-ops and the review stays at work scope. The pattern adds no reader and no orchestrator-layer round.

## Packet

Give the reader:

1. Hunter's words with their date, verbatim from the Item Brief.
2. Each orchestrator restatement, labeled `Orchestrator translation` or `Meta translation`.
3. The primary source for the headline claim: a CRM extract for a count, the source notes for a copy claim, the paired shipped frames for UX.
4. The candidate document.

Keep the reader blind. The packet has no author drafts, earlier versions, author reasoning, or earlier review threads. Hunter asked for blind reviews to prevent context poisoning (2026-12-07).

## Output contract

Answer in this order:

1. First line: "Can Hunter use this for that, as is?" Answer yes or no, and name the use from Hunter's words.
2. Quote the exact line of the primary source, or name the exact frame, that supports the headline. If no line or frame supports it, say so.
3. Then give other critique.

## Missing input

If the packet has no dated words from Hunter, or no source for the headline, say so in the first line. The reader does not invent the missing words or source. It can still find and check sources on its own, as the cited-proof gate asks.

## Wiring

Each repo wires this pattern into its own reader prompt. That repo owns the prompt and its tests.
