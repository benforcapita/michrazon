import { isDocumentLike, jerusalemWallToUtc } from '@michrazon/core';
import { isoDate, parseIsraeliDate } from '../datagov-beersheva/parse.ts';
import { namesRedMunicipality } from '../redPublisher.ts';

// Listing-page parsing (LLD §4.2). Matches the live mr.gov.il SAP Commerce
// storefront markup (`<div class="result-container">` cards with Hebrew
// label/value spans) and falls back to the legacy `<article class="tender">`
// fixture shape when no result-container blocks are present.

export interface MrGovParserConfig {
  /** Global regex matching one tender item block in the listing HTML. */
  itemBlock: RegExp;
  /** First capture group = detail-page href within a block. */
  href: RegExp;
  /** Optional per-field extractors (first capture group) within a block. */
  tenderId?: RegExp;
  title?: RegExp;
  publisher?: RegExp;
  publishedAt?: RegExp;
  deadline?: RegExp;
}

export const DEFAULT_PARSER: MrGovParserConfig = {
  itemBlock: /<article\b[^>]*\bclass="[^"]*\btender\b[^"]*"[\s\S]*?<\/article>/gi,
  href: /<a\b[^>]*\bhref="([^"]+)"/i,
  tenderId: /\bdata-tender-id="([^"]+)"/i,
  title: /<a\b[^>]*\bhref="[^"]+"[^>]*>([\s\S]*?)<\/a>/i,
  publisher: /\bclass="[^"]*\bpublisher\b[^"]*"[^>]*>([\s\S]*?)</i,
  publishedAt: /\bclass="[^"]*\bpublished\b[^"]*"[^>]*>([\s\S]*?)</i,
  deadline: /\bclass="[^"]*\bdeadline\b[^"]*"[^>]*>([\s\S]*?)</i,
};

export const LIVE_STOREFRONT_FIELDS: Omit<MrGovParserConfig, 'itemBlock'> = {
  href: /<a\b[^>]*\bhref="([^"]+)"/i,
  tenderId: /מס(?:'|&#39;|&apos;|׳)?\s*פרסום\s*:[\s\S]*?<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i,
  title: /<a\b[^>]*\bhref="[^"]+"[^>]*>([\s\S]*?)<\/a>/i,
  publisher: /שם\s+המפרסם\s*:[\s\S]*?<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i,
  publishedAt: /תאריך\s+פרסום\s*:[\s\S]*?<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i,
  deadline: /מועד\s+אחרון\s+להגשה\s*:[\s\S]*?<\/span>\s*<span\b[^>]*>([\s\S]*?)<\/span>/i,
};

const RESULT_CONTAINER_OPEN = /<div\b[^>]*\bclass="[^"]*\bresult-container\b[^"]*"[^>]*>/gi;
const DIV_TAG = /<\/?div\b[^>]*>/gi;

/**
 * Extract balanced `<div class="result-container">...</div>` blocks from the
 * live mr.gov.il storefront HTML. Tag-depth balancing handles nested `<div>`
 * elements inside each card without bleeding into subsequent sections.
 */
export function extractResultContainerBlocks(html: string): string[] {
  const blocks: string[] = [];
  const openRe = new RegExp(RESULT_CONTAINER_OPEN.source, RESULT_CONTAINER_OPEN.flags);
  let startMatch: RegExpExecArray | null;
  while ((startMatch = openRe.exec(html)) !== null) {
    const start = startMatch.index;
    const tagRe = new RegExp(DIV_TAG.source, DIV_TAG.flags);
    tagRe.lastIndex = start + startMatch[0].length;
    let depth = 1;
    let tagMatch: RegExpExecArray | null;
    let end = html.length;
    while ((tagMatch = tagRe.exec(html)) !== null) {
      if (tagMatch[0].startsWith('</')) {
        depth -= 1;
        if (depth === 0) {
          end = tagMatch.index + tagMatch[0].length;
          break;
        }
      } else if (!tagMatch[0].endsWith('/>')) {
        depth += 1;
      }
    }
    blocks.push(html.slice(start, end));
    openRe.lastIndex = end;
  }
  return blocks;
}

export interface RawListingItem {
  href: string;
  block: string;
  fields: Record<string, string | undefined>;
}

// Tags become a space so "line<br>break" stays two words.
const stripTags = (s: string): string => s.replace(/<[^>]*>/g, ' ');

export const cleanText = (s: string | undefined): string | undefined => {
  if (s == null) return undefined;
  const out = stripTags(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
  return out === '' ? undefined : out;
};

function extractItemsFromBlocks(
  blocks: readonly string[],
  fieldsCfg: Omit<MrGovParserConfig, 'itemBlock'>,
): RawListingItem[] {
  const items: RawListingItem[] = [];
  for (const block of blocks) {
    const hrefMatch = fieldsCfg.href.exec(block);
    if (!hrefMatch?.[1]) continue;
    const fields: Record<string, string | undefined> = {};
    for (const key of ['tenderId', 'title', 'publisher', 'publishedAt', 'deadline'] as const) {
      const pattern = fieldsCfg[key];
      fields[key] = pattern ? cleanText(pattern.exec(block)?.[1]) : undefined;
    }
    items.push({ href: hrefMatch[1], block, fields });
  }
  return items;
}

/** Extract raw item blocks + fields from one listing page. */
export function parseListing(html: string, cfg: MrGovParserConfig = DEFAULT_PARSER): RawListingItem[] {
  if (cfg.itemBlock === DEFAULT_PARSER.itemBlock) {
    const containers = extractResultContainerBlocks(html);
    if (containers.length > 0) {
      const fieldsCfg: Omit<MrGovParserConfig, 'itemBlock'> = {
        href: cfg.href === DEFAULT_PARSER.href ? LIVE_STOREFRONT_FIELDS.href : cfg.href,
        tenderId: cfg.tenderId === DEFAULT_PARSER.tenderId ? LIVE_STOREFRONT_FIELDS.tenderId : cfg.tenderId,
        title: cfg.title === DEFAULT_PARSER.title ? LIVE_STOREFRONT_FIELDS.title : cfg.title,
        publisher: cfg.publisher === DEFAULT_PARSER.publisher ? LIVE_STOREFRONT_FIELDS.publisher : cfg.publisher,
        publishedAt: cfg.publishedAt === DEFAULT_PARSER.publishedAt ? LIVE_STOREFRONT_FIELDS.publishedAt : cfg.publishedAt,
        deadline: cfg.deadline === DEFAULT_PARSER.deadline ? LIVE_STOREFRONT_FIELDS.deadline : cfg.deadline,
      };
      return extractItemsFromBlocks(containers, fieldsCfg);
    }
  }

  const blocks: string[] = [];
  const re = new RegExp(cfg.itemBlock.source, cfg.itemBlock.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    blocks.push(m[0]);
  }
  return extractItemsFromBlocks(blocks, cfg);
}

export interface NormalizedListingItem {
  source_tender_id: string;
  title: string;
  publisher?: string;
  published_at?: string;
  submission_deadline?: string;
  official_url: string;
}

export type ListingSkip = 'no_href' | 'document_url' | 'missing_id' | 'missing_title';

export interface ListingOutcome {
  item?: NormalizedListingItem;
  skipped?: ListingSkip;
  /** Dropped on purpose (out of scope); not counted toward the skip rate. */
  excluded?: 'excluded_publisher';
}

const DEFAULT_TENDER_ID_FROM_URL = /(\d{4,}|[0-9]{1,4}\/[0-9]{2,4})(?=[/?#]|$)/;

/**
 * Normalize one raw listing item to listing facts. Fails closed: no tender
 * number or no title => skip; a document-like detail URL => skip.
 */
export function normalizeListingItem(
  raw: RawListingItem,
  baseUrl: string,
  tenderIdFromUrl: RegExp = DEFAULT_TENDER_ID_FROM_URL,
): ListingOutcome {
  let url: URL;
  try {
    url = new URL(raw.href, baseUrl);
  } catch {
    return { skipped: 'no_href' };
  }
  if (isDocumentLike(url)) return { skipped: 'document_url' };

  const id = raw.fields.tenderId ?? tenderIdFromUrl.exec(url.pathname)?.[1];
  if (!id || id.length > 64) return { skipped: 'missing_id' };

  const title = raw.fields.title;
  if (!title) return { skipped: 'missing_title' };
  // Tel Aviv-Yafo and Jerusalem municipalities are out of scope (README).
  if (namesRedMunicipality(raw.fields.publisher, title)) return { excluded: 'excluded_publisher' };

  const item: NormalizedListingItem = {
    source_tender_id: id.slice(0, 64),
    title: title.slice(0, 500),
    official_url: url.href.slice(0, 1000),
  };
  if (raw.fields.publisher) item.publisher = raw.fields.publisher.slice(0, 200);

  const published = parseIsraeliDate(raw.fields.publishedAt);
  if (published) item.published_at = isoDate(published.year, published.month, published.day);

  if (raw.fields.deadline) {
    const p = parseIsraeliDate(raw.fields.deadline);
    if (p) {
      item.submission_deadline = jerusalemWallToUtc(
        p.year, p.month, p.day, p.hour ?? 23, p.minute ?? 59,
      ).toISOString();
    }
  }
  return { item };
}