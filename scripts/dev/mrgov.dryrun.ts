// Local, no-email dry run of the mr.gov.il pipeline (ingest -> classify ->
// digest build -> digest send) against a throwaway embedded Postgres.
//
//   pnpm dryrun:local                                    # synthetic fixtures
//   MRGOV_FIXTURE=path/to/listing.html pnpm dryrun:local # a saved real page
//
// See dryrunHarness.ts for the no-network / no-mail / no-secrets guarantees.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GuardedHttp } from '@michrazon/core';
import { MrGovListingAdapter } from '@michrazon/adapters';
import { MemoryAlertSink } from '@michrazon/ops';
import { runIngest } from '../../apps/worker/src/tasks/ingest';
import { runClassify } from '../../apps/worker/src/tasks/classify';
import { runDigestBuild, runDigestSend } from '../../apps/worker/src/tasks/digest';
import { classifiedRows, startHarness, type Harness } from './dryrunHarness';

const FIXTURE = resolve(process.env['MRGOV_FIXTURE'] ?? 'tests/fixtures/mrgov/listing.clean.html');
// The unit-test fixture holds 2 good items, a PDF link and an item with no
// tender number on purpose: 50% skipped, so the skip-rate guard must fail it.
const MIXED_FIXTURE = resolve('tests/fixtures/mrgov/listing.html');
const ROBOTS = 'https://mr.gov.il/robots.txt';
const BASE = 'https://mr.gov.il/ilgstorefront/he/search/?s=TENDER';
const pageUrl = (p: number) => `${BASE}&page=${p}`;
const NOW = new Date(process.env['DRYRUN_AT'] ?? '2026-01-15T05:20:00Z');

function localHttp(pages: Record<string, string>): { http: GuardedHttp; requested: string[] } {
  const requested: string[] = [];
  return {
    requested,
    http: {
      async get(url) {
        requested.push(url);
        const body = url === ROBOTS ? '<html>home page (no robots.txt)</html>' : pages[url];
        if (body === undefined)
          return { status: 200, url, headers: {}, text: async () => '<html><body></body></html>' };
        return {
          status: 200,
          url,
          headers: { 'content-type': 'text/html' },
          text: async () => body,
        };
      },
    },
  };
}

let h: Harness;
const setEnabled = (on: boolean) =>
  h.tdb.pool.query('update sources set enabled = $1 where id = $2', [on, 'mrgov_listing']);

describe(`mr.gov.il no-email dry run (${FIXTURE})`, () => {
  beforeAll(async () => {
    h = await startHarness();
  }, 180_000);
  afterAll(async () => {
    await h?.stop();
  });

  it('kill switch: mrgov_listing is disabled after migrations, so nothing is fetched', async () => {
    const src = await h.tdb.db.getSource('mrgov_listing');
    const { http, requested } = localHttp({ [pageUrl(1)]: readFileSync(FIXTURE, 'utf8') });
    const res = await runIngest(
      h.deps(http, new MemoryAlertSink(), NOW),
      new MrGovListingAdapter({ listingPageUrl: pageUrl }),
    );
    console.log(
      `[mrgov kill switch] sources.enabled=${src?.enabled} -> runIngest=${JSON.stringify(res)}, requests=${requested.length}`,
    );
    expect(src?.enabled).toBe(false);
    expect(res).toBeNull();
    expect(requested).toHaveLength(0);
  });

  it('empty listing page: the run is recorded as failed and an alert is raised', async () => {
    await setEnabled(true);
    const alerts = new MemoryAlertSink();
    const { http } = localHttp({ [pageUrl(1)]: '<html><body><p>אין תוצאות</p></body></html>' });
    const res = await runIngest(
      h.deps(http, alerts, NOW),
      new MrGovListingAdapter({ listingPageUrl: pageUrl }),
    );
    const { rows } = await h.tdb.pool.query(
      "select status, error from pipeline_runs where source_id = 'mrgov_listing' order by id desc limit 1",
    );
    console.log(
      `[mrgov empty page] status=${res?.status} error="${res?.error}" alerts=${alerts.alerts.map((a) => a.subject).join(' | ')}`,
    );
    expect(res?.status).toBe('failed');
    expect(rows[0]?.status).toBe('failed');
    expect(alerts.alerts.some((a) => a.severity === 'critical')).toBe(true);
    // Clear today's failed run so the real ingest below is not treated as done.
    await h.tdb.pool.query("delete from pipeline_runs where source_id = 'mrgov_listing'");
  });

  it('mostly broken page: a skip rate over 30% records a failed run and an alert', async () => {
    const alerts = new MemoryAlertSink();
    const { http } = localHttp({ [pageUrl(1)]: readFileSync(MIXED_FIXTURE, 'utf8') });
    const res = await runIngest(h.deps(http, alerts, NOW), new MrGovListingAdapter({ listingPageUrl: pageUrl }));
    console.log(`[mrgov skip guard] status=${res?.status} counts=${JSON.stringify(res?.counts)} error="${res?.error}"`);
    expect(res?.status).toBe('failed');
    expect(res?.error).toMatch(/skip rate 50%/);
    expect(alerts.alerts.some((a) => a.severity === 'critical')).toBe(true);
    // Drop the half-ingested rows and the failed run so the clean ingest starts fresh.
    await h.tdb.pool.query("delete from tenders where source_id = 'mrgov_listing'");
    await h.tdb.pool.query("delete from pipeline_runs where source_id = 'mrgov_listing'");
  });

  it('fixture ingest -> classify -> digest build -> digest send, with zero emails leaving', async () => {
    const alerts = new MemoryAlertSink();
    const { http, requested } = localHttp({ [pageUrl(1)]: readFileSync(FIXTURE, 'utf8') });
    const d = h.deps(http, alerts, NOW);
    const sub = await h.tdb.db.createPendingSubscriber({ email: 'dryrun@dryrun.invalid' });
    await h.tdb.db.confirmSubscriber(sub.id);

    const ingest = await runIngest(d, new MrGovListingAdapter({ listingPageUrl: pageUrl }));
    const classify = await runClassify(d);
    const cls = await classifiedRows(h.tdb, 'mrgov_listing');
    const build = await runDigestBuild(d);
    const send = await runDigestSend(d);

    console.log('[mrgov ingest]', JSON.stringify(ingest));
    console.log('[mrgov classify]', JSON.stringify(classify));
    console.log(
      `[mrgov tenders] parsed=${cls.length} relevant=${cls.filter((r) => r.is_relevant).length}`,
    );
    for (const r of cls) {
      console.log(
        `  ${r.is_relevant ? 'RELEVANT' : '        '} ${r.source_tender_id} | ${r.title} | ${r.publisher ?? '-'} | ${r.category} ${Number(r.confidence).toFixed(2)}`,
      );
    }
    console.log(
      '[mrgov digest build]',
      JSON.stringify(build),
      '[digest send]',
      JSON.stringify(send),
    );
    console.log(
      `[mrgov mail] would have sent ${h.sent.length} email(s) to local test addresses; fetch calls = ${h.fetchCalls()}`,
    );
    console.log(
      `[mrgov http] listing requests: ${requested.filter((u) => u !== ROBOTS).join(', ')}`,
    );

    expect(ingest?.status).toBe('ok');
    expect(cls.length).toBeGreaterThan(0);
    expect(h.fetchCalls()).toBe(0);
    for (const e of h.sent) expect(e.to).toMatch(/@dryrun\.invalid$/);
  });
});
