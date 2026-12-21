import type {
  AdapterContext,
  NormalizedTender,
  SourceAdapter,
} from '@michrazon/core';
import type { AdapterRunCounts } from '../runCounts.ts';
import type { MrGovParserConfig } from './parse.ts';
import { DEFAULT_PARSER, normalizeListingItem, parseListing } from './parse.ts';
import { checkRobots } from './robots.ts';
import { MrGovFacts } from './schema.ts';

export interface MrGovListingOptions {
  /**
   * Listing page URL for page index N, newest first. N starts at
   * `firstPage` (default 1); SAP Commerce storefronts often count from 0.
   */
  listingPageUrl: (page: number) => string;
  /** Index of the first listing page passed to `listingPageUrl`. Default 1. */
  firstPage?: number;
  /** Listing path prefix checked against robots.txt Disallow. */
  listingPath?: string;
  parser?: Partial<MrGovParserConfig>;
  /** Stop paginating once one of these tender ids appears (incremental). */
  knownIds?: ReadonlySet<string>;
  maxPages?: number;
}

const DEFAULT_MAX_PAGES = 10;

/**
 * Thrown when the run cannot be trusted: the first listing page parsed to
 * zero items, or robots.txt stopped the run. RunRecorder turns a throw into a
 * `failed` pipeline run, which raises an ops alert, so an empty or blocked
 * source never looks like a healthy run with nothing new.
 */
export class MrGovIngestError extends Error {
  constructor(
    readonly reason: 'empty_first_page' | 'robots_disallow' | 'robots_unreachable',
    message: string,
  ) {
    super(message);
    this.name = 'MrGovIngestError';
  }
}

/**
 * mrgov-listing (yellow). Emits ONLY the MrGovFacts contract fields plus a
 * link to the official page — never document content (LLD §6). Behaves as
 * if robots.txt exists; stops if a real robots file disallows the listing.
 */
export class MrGovListingAdapter implements SourceAdapter {
  readonly id = 'mrgov_listing' as const;
  readonly tier = 'yellow' as const;
  readonly counts: AdapterRunCounts = { emitted: 0, skipped: 0 };

  constructor(private readonly opts: MrGovListingOptions) {}

  async *fetchSince(
    ctx: AdapterContext,
    _since: Date,
  ): AsyncIterable<NormalizedTender> {
    this.counts.emitted = 0;
    this.counts.skipped = 0;

    const listingPath = this.opts.listingPath ?? new URL(this.opts.listingPageUrl(1)).pathname;
    const robots = await checkRobots(ctx, [listingPath]);
    if (!robots.allowed) {
      ctx.log.warn('mrgov ingest stopped by robots.txt', { reason: robots.reason });
      throw new MrGovIngestError(
        robots.unreachable ? 'robots_unreachable' : 'robots_disallow',
        `mrgov ingest stopped: ${robots.reason}`,
      );
    }

    const cfg: MrGovParserConfig = { ...DEFAULT_PARSER, ...this.opts.parser };
    const maxPages = this.opts.maxPages ?? DEFAULT_MAX_PAGES;
    const firstPage = this.opts.firstPage ?? 1;
    const known = this.opts.knownIds;

    let sawKnown = false;
    for (let i = 0; i < maxPages && !sawKnown; i += 1) {
      const pageUrl = this.opts.listingPageUrl(firstPage + i);
      const res = await ctx.http.get(pageUrl, this.id);
      const items = parseListing(await res.text(), cfg);
      if (items.length === 0) {
        // The live listing always has open tenders, so an empty first page
        // means the markup changed or the page did not render — fail loudly.
        if (i === 0) {
          ctx.log.error('mrgov first listing page parsed to 0 items', { url: pageUrl });
          throw new MrGovIngestError(
            'empty_first_page',
            `mrgov first listing page parsed to 0 items (${pageUrl}) — markup changed or page empty`,
          );
        }
        break;
      }
      for (const raw of items) {
        const outcome = normalizeListingItem(raw, res.url);
        if (outcome.excluded) {
          ctx.log.info('mrgov item excluded', { reason: outcome.excluded });
          continue;
        }
        if (!outcome.item) {
          this.counts.skipped += 1;
          ctx.log.warn('mrgov item skipped', { reason: outcome.skipped });
          continue;
        }
        // Facts-only gate: .strict() rejects anything beyond the contract.
        const parsed = MrGovFacts.safeParse({ source_id: this.id, ...outcome.item });
        if (!parsed.success) {
          this.counts.skipped += 1;
          ctx.log.warn('mrgov item failed facts schema', {
            issues: parsed.error.issues.map((i) => i.path.join('.')),
          });
          continue;
        }
        if (known?.has(parsed.data.source_tender_id)) {
          sawKnown = true;
          break;
        }
        this.counts.emitted += 1;
        yield parsed.data;
      }
    }
  }
}

export const createMrGovListingAdapter = (opts: MrGovListingOptions) =>
  new MrGovListingAdapter(opts);
