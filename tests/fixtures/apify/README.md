`gov_tenders_items.synthetic.json` is a hand-written stand-in for the dataset
items returned by the Apify Actor `nathanmyers/israel-gov-tenders-api`. Its
field names follow the Actor's README sample (`publicationId`, `tenderId`,
`tenderType`, `tenderTypeHe`, `pageTitle`, `publisher`, `sourceUrl`, money and
awardee fields). The date fields (`publishDate`, `claimDate`) are a guess: the
README names `claimDate`/`endDate` only in its input docs. Replace or extend
this file with a real response before the source is enabled.
