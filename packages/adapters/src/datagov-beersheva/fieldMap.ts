import { isDocumentLike, jerusalemWallToUtc } from '@michrazon/core';
import { isoDate, parseIsraeliDate } from './parse.ts';
import type { DatagovTender } from './schema.ts';

// Field mapping (LLD §4.1, "מיפוי שדות: TBD"): the exact CKAN column names are
// dataset-dependent, so each normalized field accepts an ordered list of
// candidate source keys (Hebrew + English + underscored variants).

export interface DatagovFieldMap {
  source_tender_id: readonly string[];
  title: readonly string[];
  publisher: readonly string[];
  published_at: readonly string[];
  submission_deadline: readonly string[];
  official_url: readonly string[];
}

export const DEFAULT_FIELD_MAP: DatagovFieldMap = {
  source_tender_id: [
    'מספר מכרז',
    'מספר_מכרז',
    'מספר מכרז במנהל הרכש',
    'מס/פר מכרז',
    'tender_id',
    'tender_number',
    'מס׳ מכרז',
    'מס׳_מכרז',
  ],
  title: [
    'שם המכרז',
    'שם_המכרז',
    'שם מכרז',
    'שם_מכרז',
    'נושא המכרז',
    'כותרת',
    'tender_name',
    'title',
    'שם',
  ],
  publisher: ['מפרסם', 'גורם מפרסם', 'publisher', 'יחידה', 'אגף'],
  published_at: [
    'תאריך פרסום',
    'תאריך_פרסום',
    'תאריך פתיחה',
    'publish_date',
    'published_at',
    // Live Beersheva CKAN resource has no publish date; last-update is the
    // closest signal, so it is a fallback only.
    'תאריך עדכון',
    'תאריך_עדכון',
  ],
  submission_deadline: [
    'מועד אחרון להגשה',
    'מועד_אחרון_להגשה',
    'מועד אחרון להגשת הצעה',
    'תאריך אחרון להגשה',
    'תאריך_אחרון_להגשה',
    'תאריך הגשה',
    'submission_deadline',
    'deadline',
  ],
  official_url: ['קישור', 'לינק', 'url', 'link', 'official_url'],
};

const norm = (s: string): string => s.trim().replace(/\s+/g, ' ');

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: '\u00a0',
};

const fromCodePoint = (cp: number, raw: string): string =>
  Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
    ? String.fromCodePoint(cp)
    : raw;

/**
 * Decode the HTML entities live CKAN text carries (e.g. `הליך מס&#39; 37/2026`):
 * decimal `&#NN;`, hex `&#xHH;` and the common named ones. Single pass, so
 * `&amp;#39;` decodes to the literal `&#39;`; unknown entities stay as-is.
 * Values are plain text from here on — mail templates HTML-escape on render.
 */
export function decodeHtmlEntities(s: string): string {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (raw, body: string) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      return fromCodePoint(Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10), raw);
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? raw;
  });
}

/** Entity-decoded, whitespace-collapsed text value. */
const text = (v: unknown): string => norm(decodeHtmlEntities(String(v)));

/**
 * Normalize a source column name for matching: whitespace-collapsed and
 * case-insensitive (so CKAN's `URL` matches the `url` candidate). Lowercasing
 * leaves Hebrew untouched. Used for keys only, never for values.
 */
const normKey = (s: string): string => norm(s).toLowerCase();

function pick(record: Record<string, unknown>, candidates: readonly string[]): unknown {
  const lookup = new Map<string, string>();
  for (const k of Object.keys(record)) {
    const nk = normKey(k);
    if (!lookup.has(nk)) lookup.set(nk, k);
  }
  for (const c of candidates) {
    const key = lookup.get(normKey(c));
    if (key !== undefined && record[key] !== '' && record[key] != null) return record[key];
  }
  return undefined;
}

export interface NormalizeOutcome {
  tender?: DatagovTender;
  skipped?: 'missing_id' | 'missing_title' | 'document_url';
}

export interface NormalizeOptions {
  datasetUrl: string;
  fieldMap?: Partial<DatagovFieldMap>;
  /** Source keys allowed into open_data_fields; default: all unmapped keys. */
  openDataAllowlist?: readonly string[];
}

/**
 * Map one raw CKAN record to a normalized tender. Fails closed: a record
 * missing id/title or pointing at a document is skipped, never emitted.
 */
export function normalizeRecord(
  record: Record<string, unknown>,
  opts: NormalizeOptions,
): NormalizeOutcome {
  const map: DatagovFieldMap = { ...DEFAULT_FIELD_MAP, ...opts.fieldMap };

  const idRaw = pick(record, map.source_tender_id);
  // Ids keep their inner spacing (natural key); only entities and ends change.
  const id = idRaw == null ? '' : decodeHtmlEntities(String(idRaw)).trim();
  if (id === '') return { skipped: 'missing_id' };

  const titleRaw = pick(record, map.title);
  const title = titleRaw == null ? '' : text(titleRaw);
  if (!title) return { skipped: 'missing_title' };

  let officialUrl = pick(record, map.official_url);
  officialUrl = officialUrl == null ? '' : String(officialUrl).trim();
  let url: URL;
  try {
    url = new URL(officialUrl || opts.datasetUrl);
  } catch {
    url = new URL(opts.datasetUrl);
  }
  if (isDocumentLike(url)) return { skipped: 'document_url' };

  const tender: DatagovTender = {
    source_id: 'datagov_beersheva',
    source_tender_id: id,
    title,
    official_url: url.href,
  };

  const publisher = pick(record, map.publisher);
  if (publisher != null && text(publisher) !== '') {
    tender.publisher = text(publisher);
  }

  const published = parseIsraeliDate(pick(record, map.published_at));
  if (published) {
    tender.published_at = isoDate(published.year, published.month, published.day);
  }

  const rawDeadline = pick(record, map.submission_deadline);
  if (rawDeadline != null && String(rawDeadline).trim() !== '') {
    const s = String(rawDeadline).trim();
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) {
      const d = new Date(s);
      if (!Number.isNaN(d.getTime())) tender.submission_deadline = d.toISOString();
    } else {
      const p = parseIsraeliDate(s);
      if (p) {
        // Date-only deadlines close at end of day, Asia/Jerusalem wall time.
        const utc = jerusalemWallToUtc(p.year, p.month, p.day, p.hour ?? 23, p.minute ?? 59);
        tender.submission_deadline = utc.toISOString();
      }
    }
  }

  const mapped = new Set(
    [
      ...map.source_tender_id,
      ...map.title,
      ...map.publisher,
      ...map.published_at,
      ...map.submission_deadline,
      ...map.official_url,
    ].map(normKey),
  );
  const allow = opts.openDataAllowlist?.map(normKey);
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k.startsWith('_') || v === '' || v == null) continue; // CKAN internals (_id)
    const nk = normKey(k);
    if (mapped.has(nk)) continue;
    if (allow && !allow.includes(nk)) continue;
    extra[k] = v;
  }
  if (Object.keys(extra).length > 0) tender.open_data_fields = extra;

  return { tender };
}
