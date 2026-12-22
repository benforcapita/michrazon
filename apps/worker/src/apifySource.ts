import type { AppConfig } from '@michrazon/core';
import {
  APIFY_GOV_TENDERS_ACTOR,
  ApifyActorClient,
  ApifyGovTendersAdapter,
  DEFAULT_APIFY_MAX_RESULTS,
  type ApifyFetch,
} from '@michrazon/adapters';

/**
 * Builds the Apify tenders source, or null when APIFY_TOKEN is unset.
 *
 * The tick runs it once a day (05:30 Asia/Jerusalem, before classify), and it
 * stays off two ways: no token in env means no adapter, and the
 * `apify_gov_tenders` sources row is seeded disabled (runIngest skips it).
 * Turning it on is a deliberate `update sources set enabled = true`, never a
 * migration.
 */
export function buildApifyGovTendersAdapter(
  cfg: Pick<AppConfig, 'apifyToken' | 'apifyTendersActor' | 'apifyTendersMaxResults'>,
  fetchImpl: ApifyFetch = globalFetch,
): ApifyGovTendersAdapter | null {
  if (!cfg.apifyToken) return null;
  const runner = new ApifyActorClient({
    token: cfg.apifyToken,
    actorId: cfg.apifyTendersActor ?? APIFY_GOV_TENDERS_ACTOR,
    fetchImpl,
  });
  return new ApifyGovTendersAdapter({
    runner,
    maxResults: cfg.apifyTendersMaxResults ?? DEFAULT_APIFY_MAX_RESULTS,
  });
}

const globalFetch: ApifyFetch = async (url, init) => {
  const res = await globalThis.fetch(url, init);
  return {
    status: res.status,
    headers: { get: (n) => res.headers.get(n) },
    text: () => res.text(),
  };
};
