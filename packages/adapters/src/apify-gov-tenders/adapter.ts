import { jerusalemDate, type AdapterContext, type NormalizedTender, type SourceAdapter } from '@michrazon/core';
import type { AdapterRunCounts } from '../runCounts.ts';
import type { ApifyActorRunner } from './client.ts';
import { apifyRecordId, normalizeApifyRecord, type ApifyExclusion } from './map.ts';
import { APIFY_TENDER_TYPES, ApifyGovTenderFacts } from './schema.ts';

export const APIFY_GOV_TENDERS_ACTOR = 'nathanmyers/israel-gov-tenders-api';
/**
 * One run a day has to fit the Apify free plan: $5 a month at $0.004 a record
 * is 1,250 records, so 40 a day (the per-run free cap is 50).
 */
export const DEFAULT_APIFY_MAX_RESULTS = 40;
/** With a capped run, ask only for notices published this recently. */
export const APIFY_LOOKBACK_DAYS = 30;

export interface ApifyGovTendersOptions {
  runner: ApifyActorRunner;
  maxResults?: number;
}

/** Thrown when a run cannot be trusted; RunRecorder records it as failed. */
export class ApifyIngestError extends Error {
  constructor(
    readonly reason: 'empty_result' | 'nothing_usable',
    message: string,
  ) {
    super(message);
    this.name = 'ApifyIngestError';
  }
}

/** The Actor input this source sends (Ben, 2026-12-21), limited to recent notices. */
export function apifyGovTendersInput(maxResults: number, now: Date): Record<string, unknown> {
  return {
    query: '',
    tenderTypes: [...APIFY_TENDER_TYPES],
    includeExemptions: false,
    activeOnly: true,
    onlyNew: false,
    publishedSince: jerusalemDate(new Date(now.getTime() - APIFY_LOOKBACK_DAYS * 24 * 3600 * 1000)),
    maxResults,
  };
}

/**
 * apify-gov-tenders (yellow). One synchronous Actor run per ingest; records
 * are mapped to listing facts, deduplicated by publication id, and filtered
 * to open office/central tenders. An empty result fails the run, because the
 * government always has open tenders and an empty answer means the Actor or
 * its upstream is broken.
 */
export class ApifyGovTendersAdapter implements SourceAdapter {
  readonly id = 'apify_gov_tenders' as const;
  readonly tier = 'yellow' as const;
  readonly counts: AdapterRunCounts = { emitted: 0, skipped: 0 };
  /** Records dropped on purpose (not counted toward the skip rate). */
  readonly excluded: Record<ApifyExclusion, number> = {
    exemption: 0,
    expired: 0,
    excluded_publisher: 0,
    duplicate: 0,
  };

  constructor(private readonly opts: ApifyGovTendersOptions) {}

  async *fetchSince(ctx: AdapterContext, _since: Date): AsyncIterable<NormalizedTender> {
    this.counts.emitted = 0;
    this.counts.skipped = 0;
    for (const k of Object.keys(this.excluded) as ApifyExclusion[]) this.excluded[k] = 0;

    const now = ctx.now();
    const maxResults = this.opts.maxResults ?? DEFAULT_APIFY_MAX_RESULTS;
    const records = await this.opts.runner.runSyncGetItems(apifyGovTendersInput(maxResults, now));
    if (records.length === 0) {
      ctx.log.error('apify gov tenders returned 0 records');
      throw new ApifyIngestError(
        'empty_result',
        'Apify Actor returned 0 records for open office/central tenders',
      );
    }

    const seen = new Set<string>();
    for (const raw of records) {
      const key =
        raw && typeof raw === 'object' ? apifyRecordId(raw as Record<string, unknown>) : undefined;
      if (key && seen.has(key)) {
        this.excluded.duplicate += 1;
        continue;
      }
      if (key) seen.add(key);

      const outcome = normalizeApifyRecord(raw, now);
      if (outcome.excluded) {
        this.excluded[outcome.excluded] += 1;
        continue;
      }
      if (!outcome.item) {
        this.counts.skipped += 1;
        ctx.log.warn('apify record skipped', { reason: outcome.skipped });
        continue;
      }
      const parsed = ApifyGovTenderFacts.safeParse({ source_id: this.id, ...outcome.item });
      if (!parsed.success) {
        this.counts.skipped += 1;
        ctx.log.warn('apify record failed facts schema', {
          issues: parsed.error.issues.map((i) => i.path.join('.')),
        });
        continue;
      }
      this.counts.emitted += 1;
      yield parsed.data;
    }
    ctx.log.info('apify gov tenders run', {
      records: records.length,
      ...this.counts,
      excluded: this.excluded,
    });
    if (this.counts.emitted === 0 && this.counts.skipped === 0) {
      // Every record was an exemption, expired or a duplicate: the Actor did
      // not honor activeOnly / tenderTypes, so the run is not trustworthy.
      throw new ApifyIngestError(
        'nothing_usable',
        `Apify returned ${records.length} records but none were open office/central tenders`,
      );
    }
  }
}
