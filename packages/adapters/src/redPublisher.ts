// RED scope (README hard constraint): Tel Aviv-Yafo and Jerusalem municipal
// tenders are out of scope. Hosts are blocked by the source guard; this
// catches municipal notices that reach us through an allowed host (a
// mr.gov.il link) by publisher name or title, in Hebrew or English.

const SEP = String.raw`[\s\-\u05BE.,'"\u05F3\u05F4]*`; // spaces, hyphens, maqaf, geresh/gershayim, quotes
const TLV_HE = String.raw`(?:תל${SEP}אביב(?:${SEP}יפו)?|ת${SEP}א(?![\u05D0-\u05EA]))`;
const JLM_HE = String.raw`(?:ירושלים|י${SEP}ם(?![\u05D0-\u05EA]))`;
const MUNI_HE = String.raw`(?:עיריי?ת|עירייה|העירייה|רשות\s+מקומית)`;

const HEBREW_RE = new RegExp(`${MUNI_HE}${SEP}(?:${TLV_HE}|${JLM_HE})`);
const ENGLISH_RE =
  /\b(?:(?:tel[\s-]*aviv(?:[\s-]*(?:yafo|jaffa))?|jerusalem)\s+(?:municipality|city\s+(?:hall|council))|(?:municipality|city)\s+of\s+(?:tel[\s-]*aviv(?:[\s-]*(?:yafo|jaffa))?|jerusalem))\b/i;

// A publisher that is just the city's full name, with no "municipality" word,
// is the Tel Aviv-Yafo municipality (mr.gov.il lists it as "תל-אביב-יפו").
// Anchored to the whole trimmed text and requiring "יפו", so a ministry, a
// university or "משרד ... תל אביב" never matches.
const BARE_TLV_YAFO_RE = new RegExp(
  String.raw`^(?:תל${SEP}אביב${SEP}יפו|tel${SEP}aviv${SEP}(?:yafo|jaffa))$`,
  'i',
);

/**
 * True when a publisher name or title names the Tel Aviv-Yafo or Jerusalem
 * municipality, or is exactly the bare name "תל-אביב-יפו" (any separators).
 */
export function namesRedMunicipality(...texts: (string | undefined | null)[]): boolean {
  return texts.some(
    (t) => !!t && (HEBREW_RE.test(t) || ENGLISH_RE.test(t) || BARE_TLV_YAFO_RE.test(t.trim())),
  );
}
