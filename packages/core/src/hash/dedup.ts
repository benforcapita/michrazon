// Dedup helpers (LLD §7): natural key, cross-source secondary key, and
// "what changed" comparisons for classification invalidation.
import { canonicalJson, contentHash, normalizeWhitespace } from './canonical.ts';

/** Fields that make up the content hash for a normalized tender. */
export const TENDER_HASH_FIELDS = [
  'source_id',
  'source_tender_id',
  'title',
  'publisher',
  'published_at',
  'submission_deadline',
  'official_url',
  'open_data_fields',
] as const;

export function tenderContentHash(fields: {
  source_id: string;
  source_tender_id: string;
  title: string;
  publisher?: string | null;
  published_at?: string | null;
  submission_deadline?: string | null;
  official_url: string;
  open_data_fields?: Record<string, unknown> | null;
}): string {
  const subset: Record<string, unknown> = {};
  for (const key of TENDER_HASH_FIELDS) {
    subset[key] = (fields as Record<string, unknown>)[key] ?? null;
  }
  return contentHash(subset);
}

/**
 * `published_at` as YYYY-MM-DD, or '' when unknown. The type says string, but
 * node-postgres returns a `date` column as a Date (local midnight, no type
 * parser is registered), so a Date is read by its local calendar day and an
 * invalid Date or any other value counts as unknown. Never throws.
 */
export function publishedDay(value: unknown): string {
  if (typeof value === 'string') return value.trim().slice(0, 10);
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return '';
}

/** Secondary cross-source dedup key: normalize(title)+publisher+published_at. */
export function secondaryDedupKey(input: {
  title: string;
  publisher?: string | null;
  published_at?: string | Date | null;
}): string {
  const title = normalizeWhitespace(input.title).toLowerCase();
  const publisher = normalizeWhitespace(input.publisher ?? '').toLowerCase();
  const published = publishedDay(input.published_at);
  return contentHash({ title, publisher, published });
}

export interface DedupedTenderLike {
  source_id: string;
  title: string;
  publisher?: string | null;
  published_at?: string | Date | null;
}

/**
 * When the same tender appears in both sources, the GREEN (open-licence)
 * instance is preferred (LLD §7).
 */
export function preferGreen<T extends DedupedTenderLike>(a: T, b: T): T {
  return a.source_id === 'datagov_beersheva' ? a : b;
}

/**
 * Source preference when one tender reaches us from several sources: the
 * open-licence (green) row first, then the direct mr.gov.il listing, then the
 * Apify relay of the same notices. Unknown sources sort last.
 */
export const SOURCE_PREFERENCE = ['datagov_beersheva', 'mrgov_listing', 'apify_gov_tenders'] as const;

const sourceRank = (id: string): number => {
  const i = (SOURCE_PREFERENCE as readonly string[]).indexOf(id);
  return i === -1 ? SOURCE_PREFERENCE.length : i;
};

/**
 * Official URL as a comparison key: http and https count as the same page
 * (both become https), a leading `www.` is dropped, the host is lowercased,
 * and the fragment and trailing slashes go. Other schemes keep their own.
 */
export function canonicalOfficialUrl(raw: string): string {
  try {
    const u = new URL(raw);
    u.hash = '';
    const path = u.pathname.replace(/\/+$/, '');
    const web = u.protocol === 'http:' || u.protocol === 'https:';
    const scheme = web ? 'https:' : u.protocol;
    const host = web ? u.host.toLowerCase().replace(/^www\./, '') : u.host.toLowerCase();
    return `${scheme}//${host}${path}${u.search}`;
  } catch {
    return raw.trim();
  }
}

export interface CrossSourceDedupResult<T> {
  kept: T[];
  /** Items dropped because a preferred source carries the same tender. */
  dropped: T[];
}

/**
 * Collapse the same tender appearing under several sources (LLD §7). Two
 * items are the same tender when their official URLs match, or when
 * normalize(title)+publisher+published_at match (secondaryDedupKey, only when
 * published_at is known on both). Keeps the preferred source's item, in the
 * position of the first occurrence; same-source items are never merged.
 */
export function dedupeAcrossSources<
  T extends {
    source_id: string;
    title: string;
    publisher?: string | null;
    published_at?: string | Date | null;
    official_url: string;
  },
>(items: readonly T[]): CrossSourceDedupResult<T> {
  const slots: T[] = [];
  const dropped: T[] = [];
  const byKey = new Map<string, number>();
  for (const item of items) {
    const keys = [`url:${canonicalOfficialUrl(item.official_url)}`];
    if (publishedDay(item.published_at)) keys.push(`facts:${secondaryDedupKey(item)}`);
    const hit = keys.map((k) => byKey.get(k)).find((i) => i !== undefined);
    if (hit === undefined || slots[hit]!.source_id === item.source_id) {
      const idx = slots.push(item) - 1;
      for (const k of keys) if (!byKey.has(k)) byKey.set(k, idx);
      continue;
    }
    const current = slots[hit]!;
    if (sourceRank(item.source_id) < sourceRank(current.source_id)) {
      slots[hit] = item;
      dropped.push(current);
    } else {
      dropped.push(item);
    }
    for (const k of keys) if (!byKey.has(k)) byKey.set(k, hit);
  }
  return { kept: slots, dropped };
}

/** Which allowlisted fields differ between two tender fact sets. */
export function changedFields(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
  fields: readonly string[] = TENDER_HASH_FIELDS,
): string[] {
  const changed: string[] = [];
  for (const f of fields) {
    if (canonicalJson(prev[f] ?? null) !== canonicalJson(next[f] ?? null)) changed.push(f);
  }
  return changed;
}

/** Deadline-only changes re-enter the digest marked as "עודכן" (LLD §7). */
export function isDeadlineOnlyChange(
  prev: Record<string, unknown>,
  next: Record<string, unknown>,
): boolean {
  const changed = changedFields(prev, next);
  return changed.length === 1 && changed[0] === 'submission_deadline';
}
