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
 * Disabled by default, three ways: no token in env, the `apify_gov_tenders`
 * sources row is seeded disabled (runIngest skips it), and the tick does not
 * schedule it yet. Turning it on is a deliberate, reviewed change.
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
