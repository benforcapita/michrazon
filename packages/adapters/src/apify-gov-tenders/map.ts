import { isDocumentLike, jerusalemWallToUtc } from '@michrazon/core';
import { isoDate, parseIsraeliDate } from '../datagov-beersheva/parse.ts';
import { cleanText } from '../mrgov-listing/parse.ts';
import { namesRedMunicipality } from '../redPublisher.ts';
import type { ApifyGovTenderFactsT } from './schema.ts';

// Map one Apify dataset record to listing facts. A live read-only probe
// (Ben, 2026-12-21, maxResults 5, 5/5 mapped) confirmed the record shape:
// publicationId (number), tenderId, tenderType, pageTitle, publisher,
// publicationDate "YYYY-MM-DD", claimDate "YYYY-MM-DDTHH:mm:ss" in Israel
// local time, sourceUrl https://mr.gov.il/ilgstorefront/he/p/<id>, plus
// status, decision, subjects and lastUpdateDate, which are not kept. The
// other date names stay as fallbacks in case the Actor renames a field.

const PUBLISHED_KEYS = ['publicationDate', 'publishDate', 'publishedAt', 'startDate'] as const;
const DEADLINE_KEYS = ['claimDate', 'endDate', 'submissionDeadline', 'lastDate'] as const;


export type ApifySkip = 'not_object' | 'missing_id' | 'missing_title' | 'bad_url' | 'bad_dates';
export type ApifyExclusion = 'exemption' | 'expired' | 'excluded_publisher' | 'duplicate';

export interface ApifyOutcome {
  item?: Omit<ApifyGovTenderFactsT, 'source_id'>;
  skipped?: ApifySkip;
  excluded?: ApifyExclusion;
}

const str = (v: unknown): string | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string') return undefined;
  return cleanText(v);
};

const firstOf = (rec: Record<string, unknown>, keys: readonly string[]): string | undefined => {
  for (const k of keys) {
    const v = str(rec[k]);
    if (v) return v;
  }
  return undefined;
};

/** Dedup key within one run: the storefront publication id. */
export function apifyRecordId(rec: Record<string, unknown>): string | undefined {
  const pub = str(rec['publicationId']);
  if (pub && /^\d{1,20}$/.test(pub)) return pub;
  const tid = str(rec['tenderId']);
  const type = str(rec['tenderType']);
  return tid ? `${type ?? 'tender'}:${tid}` : undefined;
}

/** "YYYY-MM-DD", "YYYY-MM-DDTHH:mm[:ss][Z|±hh:mm]" or Israeli dd/mm/yyyy [HH:mm]. */
export function parseApifyDate(
  value: string | undefined,
): { date: string; instant?: Date; hasTime: boolean } | null {
  if (!value) return null;
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      value,
    );
  if (iso) {
    const [, y, mo, d, h, mi, , tz] = iso;
    const Y = Number(y),
      M = Number(mo),
      D = Number(d);
    if (M < 1 || M > 12 || D < 1 || D > 31) return null;
    if (h === undefined) return { date: isoDate(Y, M, D), hasTime: false };
    const instant = tz
      ? new Date(value.replace(' ', 'T'))
      : jerusalemWallToUtc(Y, M, D, Number(h), Number(mi));
    if (Number.isNaN(instant.getTime())) return null;
    return { date: isoDate(Y, M, D), instant, hasTime: true };
  }
  const il = parseIsraeliDate(value);
  if (!il) return null;
  const date = isoDate(il.year, il.month, il.day);
  if (il.hour === undefined) return { date, hasTime: false };
  return {
    date,
    instant: jerusalemWallToUtc(il.year, il.month, il.day, il.hour, il.minute ?? 0),
    hasTime: true,
  };
}

const isOfficialMrGovUrl = (raw: string | undefined): URL | null => {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') return null;
  if (host !== 'mr.gov.il' && !host.endsWith('.mr.gov.il')) return null;
  if (isDocumentLike(url)) return null;
  return url;
};

export function normalizeApifyRecord(raw: unknown, now: Date): ApifyOutcome {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return { skipped: 'not_object' };
  const rec = raw as Record<string, unknown>;

  const type = str(rec['tenderType'])?.toLowerCase();
  const typeHe = str(rec['tenderTypeHe']) ?? '';
  if (type === 'exemptions' || type === 'exemption' || /פטור/.test(typeHe))
    return { excluded: 'exemption' };

  const id = apifyRecordId(rec);
  if (!id || id.length > 64) return { skipped: 'missing_id' };

  const title = str(rec['pageTitle']) ?? str(rec['title']) ?? str(rec['tenderName']);
  if (!title) return { skipped: 'missing_title' };

  const url = isOfficialMrGovUrl(str(rec['sourceUrl']) ?? str(rec['url']));
  if (!url) return { skipped: 'bad_url' };

  const publisher = str(rec['publisher']);
  // Tel Aviv-Yafo and Jerusalem municipalities are out of scope (README).
  if (namesRedMunicipality(publisher, title)) return { excluded: 'excluded_publisher' };

  const item: NonNullable<ApifyOutcome['item']> = {
    source_tender_id: id,
    title: title.slice(0, 500),
    official_url: url.href.slice(0, 1000),
  };
  if (publisher) item.publisher = publisher.slice(0, 200);

  const publishedRaw = firstOf(rec, PUBLISHED_KEYS);
  const published = parseApifyDate(publishedRaw);
  if (publishedRaw && !published) return { skipped: 'bad_dates' };
  if (published) item.published_at = published.date;

  const deadlineRaw = firstOf(rec, DEADLINE_KEYS);
  const deadline = parseApifyDate(deadlineRaw);
  if (deadlineRaw && !deadline) return { skipped: 'bad_dates' };
  if (deadline) {
    const [y, m, d] = deadline.date.split('-').map(Number) as [number, number, number];
    // A date-only deadline counts until 23:59 Jerusalem time that day.
    const at = deadline.instant ?? jerusalemWallToUtc(y, m, d, 23, 59);
    if (at.getTime() < now.getTime()) return { excluded: 'expired' };
    item.submission_deadline = at.toISOString();
  }
  return { item };
}
