# Offline match-quality replay

From the repo root with workspace dependencies installed:

```sh
pnpm exec vitest run --config scripts/match-eval/vitest.config.ts
MATCH_EVAL_RANKINGS=1 pnpm exec vitest run --config scripts/match-eval/vitest.config.ts
pnpm exec tsc -p scripts/match-eval/tsconfig.json
```

The first command prints the scorecards; the optional second also prints the ordered listing IDs and the local scores/reasons. The replay is separate from `pnpm test`; only the metric unit tests are in that suite. It exercises the real `PersonalListBuilder` using the repo's in-memory DB, and cross-checks it against `understandLocally → matchLocally` after filtering. It does not start Postgres, apply migrations, run the scheduled worker or call mail, network, external classifiers or Chat. No production files or dependency settings change.

## Corpus and split

- **40 central-government facts:** the first two public [mr.gov.il tender search result pages](https://mr.gov.il/ilgstorefront/he/search/?s=TENDER) (default and `page=1`), captured December 22, 2026. Only listing titles, publishers, publication dates, deadlines and official links were copied; no detail/document pages were fetched.
- **20 municipal facts:** first 20 rows by CKAN record order from [“מכרזים בעיר באר שבע”](https://data.gov.il/dataset/tender-br7), data.gov.il / Be'er Sheva Municipality (“Other (Open)” in catalog metadata), CSV datastore resource `6a281768-6327-420b-a1c5-fb84af1fa8ae`, captured on the same date. CKAN has no publication date here; its last-update date is used as a proxy, as in the existing adapter. Row keys `bs-01` etc. correspond to the CKAN `_id`. Times are normalized using Asia/Jerusalem.
- **Four labeled synthetic probes:** a relay duplicate of a real listing, a recent undated notice, a stale undated notice, and a canceled undated notice. These are not extra coverage. Eight synthetic Hebrew profiles (no real people or contact information) represent several explicit occupations, a free-text profile and a deliberately uncovered violin-restoration niche.
- Frozen mornings: November 18 and December 23, 2026, at 07:00 Jerusalem (05:00 UTC). November uses older municipal rows as a *retrospective slice*, not an archived November capture. December uses current municipal and government rows. The scores are small-sample and descriptive; this does not measure retrieval or nationwide recall. The holdout is the second government page plus the December municipal batch, crossed with the infrastructure and building profiles. For tuning use only the non-holdout profiles and `nov-dev`/`dec-dev` rows; never promote near-duplicate notices into another split. The all-data draft table reports the holdout too, so use a fresh blinded holdout for any final release claim.
- Newest and field-only baselines share the worker's candidate, biddability, dedup, sent-history and hard-filter gates, then rank by recency; field-only adds lexical field overlap. This isolates ranking within this pool. Open notices are deliberately unclassified except fixture verdicts for the non-biddable notices: this is not an evaluation of Jev categories, classification accuracy or the live database path.

## Review only the flagged pairs

`labels.tsv` contains all 512 profile×listing pairs. Labeler 1 drafted every judgment with a one-line reason before scoring. **Ben only needs to review the seven rows with `unsure=yes`.** Use `profiles.ts` and `listings.json`, without looking at ranking output first. Enter `label_2` and a one-line `reason_2` (the final two columns, omitted in the text when empty); this supersedes label 1 and clears the pending flag in the scorecard without erasing the first opinion. Use `want` (would want to see), `maybe` (plausibly useful), `no` or `insufficient` (the listing doesn't establish enough). Judge trade fit independently of `biddable` and the semicolon-separated `constraints`, which describe expected send eligibility for that case. Do not consult tender PDFs. If both labels are blank, the pair is unjudged; an entirely blank scorecard reports unlabeled.

Precision@5/20 is useful / judged items actually shown in the first 5/20, not divided by unfilled slots. Recall@20 is useful shown / labeled eligible positives in this pool. nDCG@10 discounts by rank (gain 2 for want, 1 for maybe in the sensitivity view); unknowns award no gain. A missed digest is an empty ranked list on a profile-day with an eligible positive. Per-profile ratios pool their replay days; macro averages exclude undefined ratios and report how many profiles contributed. `unjudged` includes returned insufficient/blank judgments; `violations` counts duplicates and any returned item with an expected biddability/constraint failure, independent of relevance.

## First draft scores

All-data, strict `want` judgments, before Ben's review:

| Ranker | Macro P@5 | Macro P@20 | Macro R@20 | Macro nDCG@10 | Macro missed-digest rate | Violations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local | 18.7% | 18.7% | 80.0% | 73.9% | 20.0% | 0 |
| Newest eligible | 2.5% | 2.0% | 66.7% | 17.7% | 0.0% | 0 |
| Field-only | 32.3% | 32.3% | 80.0% | 72.0% | 20.0% | 0 |

| Local profile | P@5 and P@20 | R@20 |
| --- | ---: | ---: |
| Electrical | 2/5 | 2/2 |
| IT infrastructure | 1/3 | 1/1 |
| Youth education | 0/1 | 0/1 |
| Organizational consulting | 3/7 | 3/3 |
| Freight | 0/1 | — |
| Catering | 0/3 | — |
| Building | 1/3 | 1/1 |
| Violin restoration | 0/1 | — |

Local returned 24 items with seven strict positives and no unjudged items. Only five profiles had eligible strict positives; field-only precision averages seven rather than eight profiles because it returned nothing for violin restoration. Including `maybe`, local macro recall falls to 66.7% across six profiles. In the holdout, local shows one relevant result across two shown items, with only one labeled eligible positive. This is a draft, not a release threshold.

Inspect the youth-education miss (the extracurricular program `mr-4000624493`) and the violin profile's landscaping false positive (`bs-16`) first. Both illustrate why broad field or profession-word overlap should not be equated with work fit.
