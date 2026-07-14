# OpenRouter live spike — 2026-07-13

This opt-in check used the ignored development key and a public Greenhouse
posting. It did not create an application record or retain page content.

## Result

- Key validation passed.
- Direct ordinary chat completion passed for `z-ai/glm-5.2`.
- Server-tool requests failed with provider errors (HTTP 500 and 404 variants)
  even though the key and ordinary completion worked. v1 therefore selected the
  bounded application-owned fetch fallback documented in
  [`llm-job-entry-decisions.md`](./llm-job-entry-decisions.md).
- The current catalog's strict fallback contract completed with observable
  output for all four models: Kimi K2.5 (2,741 prompt tokens, 4,114 completion
  tokens, USD 0.01258794), GLM 5.2 (3,388 prompt tokens, 1,819 completion
  tokens, USD 0.006295394), DeepSeek V4 Flash (3,362 prompt tokens, 1,191
  completion tokens, USD 0.000798416), and MiniMax M2.7 (3,755 prompt tokens,
  1,386 completion tokens, USD 0.00223176).
- The earlier Kimi K2.6 catalog entry returned no structured message content
  after roughly 28 seconds and was replaced with pinned Kimi K2.5, which passed
  after roughly 73 seconds. This is within the v1 90-second provider limit but
  is the maximum observed latency so far.
- `minimax/minimax-m3` and `minimax/minimax-m2.7` were unavailable through the
  server-tool path; only M2.7 passed through the fallback path.

This is a compatibility spike, not the curated factual-quality evaluation.
LinkedIn blocking behavior, complete latency/cost distributions, provider
billing reconciliation, and source quality against an approved corpus remain
release gates.

## Isolated HTTP-to-worker confirmation

An isolated password-authenticated app, temporary SQLite database, and
temporary encrypted user credential completed one DeepSeek V4 Flash URL-entry
run through the real settings, run, polling, worker, application, and cost
APIs. It created exactly one application linked to the successful run, exposed
the expected generation metadata, and recorded USD 0.0009646 (2,762 prompt and
2,064 completion tokens). The run took about 62 seconds, within the v1
90-second provider limit. The temporary database, session, credential, and
server were removed after inspection.
