`gov_tenders_items.live-shape.json` follows the record shape of the Apify Actor
`nathanmyers/israel-gov-tenders-api` as seen in Ben's live read-only probe on
2026-12-21 (`maxResults: 5`, 5/5 records mapped): `publicationId` (number),
`tenderId`, `tenderType`, `pageTitle`, `publisher`, `publicationDate`
(`YYYY-MM-DD`), `claimDate` (`YYYY-MM-DDTHH:mm:ss`, Israel local time),
`sourceUrl` (`https://mr.gov.il/ilgstorefront/he/p/<id>`), `status`,
`decision`, `subjects` and `lastUpdateDate`. It is sanitized and built from
that described schema, not copied from the raw response: ids, titles,
publishers and every `status`/`decision`/`subjects` value are placeholders.
The first record also carries `description`, money and awardee fields so the
test can prove they are dropped.

`gov_tenders_items.synthetic.json` is the older hand-written stand-in, written
from the Actor's README before the live probe (`publishDate`, Israeli
`dd/mm/yyyy` dates, exemptions, duplicates, an attachment link). It stays to
cover the mapper's fallbacks and filters.
