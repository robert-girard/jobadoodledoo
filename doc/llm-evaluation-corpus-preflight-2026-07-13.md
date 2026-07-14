# Evaluation corpus preflight

Date: 2026-07-13

The approved local application export was converted into an ignored draft corpus
with 13 cases. This preflight made no provider/LLM calls and retained no fetched
page content.

| Result | Count |
| --- | ---: |
| Original draft cases | 13 |
| Currently retrievable through the bounded fetcher | 6 |
| Unavailable or expired source pages | 7 |
| Retrievable cases with company and role text present | 4 |
| Retrievable cases with a company or role mismatch | 2 |

The retrievable candidates are five LinkedIn listings and one Kaseya listing.
The unavailable cases are Monster and Glassdoor listings. This does not establish
factual correctness of detailed sections, work mode, or compensation. Before a
live evaluation, review the four viable candidates against their current source
pages, remove unsupported expected fields, and reserve at least one holdout case.
