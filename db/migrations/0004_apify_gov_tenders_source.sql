-- 0004_apify_gov_tenders_source.sql — Apify Actor nathanmyers/israel-gov-tenders-api
-- as a yellow (facts + official link only) source. Seeded DISABLED: ingest
-- skips it until `update sources set enabled = true where id = 'apify_gov_tenders'`
-- is run deliberately, staging first. Records link to mr.gov.il notices.
insert into sources(id,tier,host,enabled,min_interval_s,max_requests_per_run,attribution_text,notes) values
 ('apify_gov_tenders','yellow','api.apify.com',false,60,1,
  'פרטי המכרז מוצגים כעובדות מרישום המכרזים הממשלתי (mr.gov.il), עם קישור למקור. שירות פרטי, אינו קשור לגוף ממשלתי.',
  'Apify Actor nathanmyers/israel-gov-tenders-api: office+central, activeOnly, no exemptions. One run per ingest.')
on conflict (id) do nothing;
