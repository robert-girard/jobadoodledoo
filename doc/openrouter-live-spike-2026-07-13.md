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
- After the v2 prompt/schema-description update, a bounded DeepSeek V4 Flash
  check against a retrievable LinkedIn candidate returned valid structured
  output with one request/source URL, 4,019 prompt tokens, 1,987 completion
  tokens, and reported USD 0.001101047. This refreshes only a contract check;
  it is not factual-quality evaluation.
- The same v2 check did not yield parseable structured output for Kimi K2.5,
  GLM 5.2, or MiniMax M2.7. Those catalog entries are therefore disabled rather
  than offered to users; this is a compatibility regression from the earlier
  v1 check, not evidence that they are permanently unsuitable.
- A follow-up GLM 5.2 check removed every JSON Schema description annotation
  while preserving the v2 prompt, strict schema shape, and source page. It
  still returned invalid structured output, so descriptions are not the
  identified cause of the v2 GLM failure.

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

## v2 local-staging confirmation

After the v2 prompt/schema-description update and per-user USD 0.25 budget
addition, a second isolated local-staging run completed through the real HTTP
settings, credential, run, worker, application, and cost APIs. DeepSeek V4
Flash created exactly one temporary application with prompt version job-entry-v2
and reported USD 0.00095942 (3,755 prompt, 1,549 completion, 5,304 total
tokens) in about 54 seconds. The run did not invoke repair, remained below the
configured budget, and emitted only the redacted structured log event. The
temporary server/database/session/credential artifacts were removed.
