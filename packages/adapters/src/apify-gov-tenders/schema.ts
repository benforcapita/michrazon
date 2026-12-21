import { z } from 'zod';

// Facts-only contract for tenders that reach us through the Apify Actor
// nathanmyers/israel-gov-tenders-api. The Actor's records point to mr.gov.il
// notices, so the same yellow rules as mrgov-listing apply: listing facts and
// an official link only. Money, awardees, regulation and the like are dropped
// before this schema; .strict() rejects anything that slips through.
export const ApifyGovTenderFacts = z
  .object({
    source_id: z.literal('apify_gov_tenders'),
    source_tender_id: z.string().min(1).max(64),
    title: z.string().min(1).max(500),
    publisher: z.string().max(200).optional(),
    published_at: z.string().date().optional(),
    submission_deadline: z.string().datetime({ offset: true }).optional(),
    official_url: z.string().url().max(1000),
  })
  .strict();

export type ApifyGovTenderFactsT = z.infer<typeof ApifyGovTenderFacts>;

/** Tender categories Ben asked for. Exemptions (פטור ממכרז) are excluded. */
export const APIFY_TENDER_TYPES = ['office', 'central'] as const;
