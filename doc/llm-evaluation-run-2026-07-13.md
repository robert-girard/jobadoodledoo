# LLM evaluation baseline — 2026-07-13

This is private staging evidence, not release sign-off. The private corpus and
holdout files remain ignored under `data/` and are intentionally not described
here with job URLs or applicant data.

## Corpus review

Four application sources were fetched again. Each source's live title contained
the recorded company and role. Three cases were placed in the evaluation corpus
and one was reserved as a holdout. Only those two factual fields are scored;
historical job-description sections were not treated as labels because they
could not be independently verified from a stable, current source.

## Runs

The enabled-model release-gate run used `deepseek/deepseek-v4-flash` and passed
all three cases: valid schema, correct checked company and role, retained source
URL, and no checked forbidden claims. Reported cost was $0.000888–$0.001028 per
case.

The subsequent diagnostic run included all four curated models against the same
three cases. It was intentionally allowed to include disabled models and did
not change the production catalog:

| Model | Baseline observation | Catalog decision |
| --- | --- | --- |
| DeepSeek V4 Flash | Passed the initial three-case gate; a repeat showed an invalid output on one case. | Remains the only enabled model, pending more soak evidence. |
| Kimi K2.5 | No valid evaluated case; malformed or invalid structured output. | Disabled. |
| GLM 5.2 | At least one valid case, but inconsistent/invalid output on the remainder. | Disabled. |
| MiniMax M2.7 | Two valid cases and one invalid case. | Disabled. |

This variability is why a single passing run is not a promotion criterion.

## Instrumented benchmark

The instrumented rerun used the three approved private cases. The fourth
verified listing remains the holdout. It records source-acquisition time,
provider/end-to-end time, reported usage/cost, request count, and repair count
without recording URLs, prompts, page contents, or raw provider responses.

| Model | Release-gate success | Schema valid | Latency p50 / p95 | Reported cost p50 | Decision |
| --- | ---: | ---: | ---: | ---: | --- |
| Kimi K2.5 | 0/3 | 0/3 | 9.6s / 11.2s | $0.005215 | Disabled: invalid output. |
| GLM 5.2 | 2/3 | 2/3 | 11.4s / 11.8s | $0.017139 | Disabled: not consistently valid. |
| DeepSeek V4 Flash | 2/3 | 2/3 | 24.5s / 35.5s | $0.000817 | Only enabled model; requires further soak before promotion confidence. |
| MiniMax M2.7 | 1/3 | 1/3 | 5.7s / 5.9s | $0.003614 | Disabled: not consistently valid. |

Median source acquisition was about 0.6–0.7 seconds, so provider generation is
the dominant latency. The generated private artifacts are
`output/llm-benchmark.json` and `output/llm-benchmark-report.html`; `output/`
is ignored and the files have owner-only permissions.

## Optimization benchmark requirement

Before prompt or model tuning, add a reproducible comparison matrix for every
model × prompt variant × corpus case. It must record source-acquisition time,
end-to-end elapsed time, provider-request and repair-request counts, reported
token/cost data, schema validity, factual/section accuracy, forbidden claims,
and error code. Aggregate results should include success rate, cost, p50/p95
latency, and box plots for latency and cost. Evaluate the held-out case only
after choosing a candidate from the evaluation split.
