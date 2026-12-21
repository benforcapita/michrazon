// Local, no-email dry run of the mr.gov.il pipeline (ingest -> classify ->
// digest build -> digest send) against a throwaway embedded Postgres.
//
//   pnpm dryrun:mrgov                       # synthetic test fixture
//   MRGOV_FIXTURE=path/to/listing.html pnpm dryrun:mrgov
//
// Safety, enforced in code below:
// - Never touches the network: listing pages come from a local HTML file,
//   and globalThis.fetch is replaced with a function that throws.
// - Never sends mail: the transport only records what it would have sent.
// - Uses no env secrets: the DB is an ephemeral local cluster, the classifier
//   is the keyword classifier (no LLM key), and the run fails if a production
//   credential is present in the environment.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GuardedHttp, OutboundEmail } from '@michrazon/core';
import { MrGovListingAdapter } from '@michrazon/adapters';
import { KeywordClassifier } from '@michrazon/llm';
import { SuppressionAwareSender } from '@michrazon/mail';
import { MemoryAlertSink, RunRecorder } from '@michrazon/ops';
import { startTestDb, type TestDb } from '@michrazon/db/testing';
import type { WorkerDeps } from '../../apps/worker/src/deps';
import { runIngest } from '../../apps/worker/src/tasks/ingest';
import { runClassify } from '../../apps/worker/src/tasks/classify';
import { runDigestBuild, runDigestSend } from '../../apps/worker/src/tasks/digest';

const FIXTURE = resolve(process.env['MRGOV_FIXTURE'] ?? 'tests/fixtures/mrgov/listing.html');
const ROBOTS = 'https://mr.gov.il/robots.txt';
const BASE = 'https://mr.gov.il/ilgstorefront/he/search/?s=TENDER';
const pageUrl = (p: number) => `${BASE}&page=${p}`;
// Inside the digest_build window would not matter here: tasks run directly.
const NOW = new Date(process.env['DRYRUN_AT'] ?? new Date().toISOString());

const FORBIDDEN_ENV = [
  'DB_URL_WORKER', 'DB_URL_WEB', 'RESEND_API_KEY', 'TYPESAFE_API_KEY', 'LLM_API_KEY',
  'TOKEN_HMAC_SECRET', 'RAILWAY_TOKEN', 'RAILWAY_API_TOKEN',
];

function localHttp(pages: Record<string, string>): { http: GuardedHttp; requested: string[] } {
  const requested: string[] = [];
  return {
    requested,
    http: {
      async get(url) {
        requested.push(url);
        const body = url === ROBOTS ? '<html>home page (no robots.txt)</html>' : pages[url];
        if (body === undefined) return { status: 200, url, headers: {}, text: async () => '<html><body></body></html>' };
        return { status: 200, url, headers: { 'content-type': 'text/html' }, text: async () => body };
      },
    },
  };
}

let tdb: TestDb;
const sent: OutboundEmail[] = [];
let fetchCalls = 0;
const realFetch = globalThis.fetch;

function deps(http: GuardedHttp, alerts: MemoryAlertSink): WorkerDeps {
  const sender = new SuppressionAwareSender({
    transport: {
      send: async (e) => {
        sent.push(e); // recorded only; no provider, no network
        return { messageId: `dryrun-${sent.length}` };
      },
    },
    isSuppressed: async (e) => (await tdb.db.getSuppression(e.toLowerCase())) !== null,
  });
  const log = { debug() {}, info() {}, warn() {}, error() {} };
  return {
    db: tdb.db,
    http,
    adapters: {},
    classifier: new KeywordClassifier(),
    sender,
    recorder: new RunRecorder({ db: tdb.db, alerts, log, now: () => NOW }),
    secrets: { k1: 'dry-run-local-only' },
    appBaseUrl: 'https://dryrun.invalid',
    unsubscribeMailto: 'unsubscribe@dryrun.invalid',
    publisherBlock: 'מכרזון',
    attributionBySource: async (id) => (await tdb.db.getSource(id))?.attribution_text ?? '',
    llmDailyBudgetTokens: 1_000_000,
    relevanceThreshold: 0.55,
    summariesEnabled: false,
    log,
    now: () => NOW,
  };
}

const setEnabled = (on: boolean) =>
  tdb.pool.query('update sources set enabled = $1 where id = $2', [on, 'mrgov_listing']);

describe(`mr.gov.il no-email dry run (${FIXTURE})`, () => {
  beforeAll(async () => {
    const leaked = FORBIDDEN_ENV.filter((k) => process.env[k]);
    if (leaked.length) throw new Error(`refusing to run with production env set: ${leaked.join(', ')}`);
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      throw new Error('dry run: network disabled');
    }) as typeof fetch;
    tdb = await startTestDb();
  }, 180_000);

  afterAll(async () => {
    globalThis.fetch = realFetch;
    await tdb?.stop();
  });

  it('kill switch: mrgov_listing is disabled after migrations, so nothing is fetched', async () => {
    const src = await tdb.db.getSource('mrgov_listing');
    const { http, requested } = localHttp({ [pageUrl(1)]: readFileSync(FIXTURE, 'utf8') });
    const res = await runIngest(deps(http, new MemoryAlertSink()), new MrGovListingAdapter({ listingPageUrl: pageUrl }));
    console.log(`[kill switch] sources.enabled=${src?.enabled} -> runIngest=${JSON.stringify(res)}, requests=${requested.length}`);
    expect(src?.enabled).toBe(false);
    expect(res).toBeNull();
    expect(requested).toHaveLength(0);
  });

  it('empty listing page: the run is recorded as failed and an alert is raised', async () => {
    await setEnabled(true);
    const alerts = new MemoryAlertSink();
    const { http } = localHttp({ [pageUrl(1)]: '<html><body><p>אין תוצאות</p></body></html>' });
    const res = await runIngest(deps(http, alerts), new MrGovListingAdapter({ listingPageUrl: pageUrl }));
    const { rows } = await tdb.pool.query(
      "select status, error from pipeline_runs where source_id = 'mrgov_listing' order by id desc limit 1",
    );
    console.log(`[empty page] status=${res?.status} error="${res?.error}" alerts=${alerts.alerts.map((a) => a.subject).join(' | ')}`);
    expect(res?.status).toBe('failed');
    expect(rows[0]?.status).toBe('failed');
    expect(alerts.alerts.some((a) => a.severity === 'critical')).toBe(true);
    // Clear today's failed run so the real ingest below is not treated as done.
    await tdb.pool.query("delete from pipeline_runs where source_id = 'mrgov_listing'");
  });

  it('fixture ingest -> classify -> digest build -> digest send, with zero emails leaving', async () => {
    const alerts = new MemoryAlertSink();
    const { http, requested } = localHttp({ [pageUrl(1)]: readFileSync(FIXTURE, 'utf8') });
    const d = deps(http, alerts);

    // one local test subscriber so the send path is exercised end to end
    const sub = await tdb.db.createPendingSubscriber({ email: 'dryrun@dryrun.invalid' });
    await tdb.db.confirmSubscriber(sub.id);

    const ingest = await runIngest(d, new MrGovListingAdapter({ listingPageUrl: pageUrl }));
    const classify = await runClassify(d);
    const { rows: cls } = await tdb.pool.query(
      `select t.source_tender_id, t.title, t.publisher, t.submission_deadline, c.is_relevant, c.confidence, c.category
         from tenders t join tender_classifications c on c.tender_id = t.id
        where t.source_id = 'mrgov_listing' order by t.source_tender_id`,
    );
    const build = await runDigestBuild(d);
    const send = await runDigestSend(d);

    const relevant = cls.filter((r) => r.is_relevant);
    console.log('[ingest]', JSON.stringify(ingest));
    console.log('[classify]', JSON.stringify(classify));
    console.log(`[tenders] parsed=${cls.length} relevant=${relevant.length}`);
    for (const r of cls) {
      console.log(`  ${r.is_relevant ? 'RELEVANT' : '        '} ${r.source_tender_id} | ${r.title} | ${r.publisher ?? '-'} | ${r.category} ${Number(r.confidence).toFixed(2)}`);
    }
    console.log('[digest build]', JSON.stringify(build));
    console.log('[digest send]', JSON.stringify(send));
    console.log(`[mail] would have sent ${sent.length} email(s); provider calls (fetch) = ${fetchCalls}`);
    console.log(`[http] listing requests: ${requested.filter((u) => u !== ROBOTS).join(', ')}`);

    expect(ingest?.status).not.toBe('failed');
    expect(fetchCalls).toBe(0);
    for (const e of sent) expect(e.to).toMatch(/@dryrun\.invalid$/);
  });
});
