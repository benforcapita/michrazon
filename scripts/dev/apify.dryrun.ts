// Local, no-email dry run of the Apify tenders source (ingest -> classify ->
// digest build -> digest send) against a throwaway embedded Postgres. The
// Actor is never called: its dataset items come from a local JSON file.
//
//   pnpm dryrun:local                                   # synthetic fixture
//   APIFY_FIXTURE=path/to/items.json pnpm dryrun:local  # a saved real response
//
// See dryrunHarness.ts for the no-network / no-mail / no-secrets guarantees.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ApifyGovTendersAdapter,
  ApifyActorClient,
  APIFY_GOV_TENDERS_ACTOR,
} from '@michrazon/adapters';
import { MemoryAlertSink } from '@michrazon/ops';
import { runIngest } from '../../apps/worker/src/tasks/ingest';
import { runClassify } from '../../apps/worker/src/tasks/classify';
import { runDigestBuild, runDigestSend } from '../../apps/worker/src/tasks/digest';
import { classifiedRows, noNetworkHttp, startHarness, type Harness } from './dryrunHarness';

const FIXTURE = resolve(
  process.env['APIFY_FIXTURE'] ?? 'tests/fixtures/apify/gov_tenders_items.synthetic.json',
);
const NOW = new Date(process.env['DRYRUN_AT'] ?? '2026-12-21T05:20:00Z');
const fileRunner = (items: unknown[]) => {
  const inputs: Record<string, unknown>[] = [];
  return {
    inputs,
    runSyncGetItems: async (input: Record<string, unknown>) => {
      inputs.push(input);
      return items;
    },
  };
};

let h: Harness;
const setEnabled = (on: boolean) =>
  h.tdb.pool.query('update sources set enabled = $1 where id = $2', [on, 'apify_gov_tenders']);

describe(`Apify tenders no-email dry run (${FIXTURE})`, () => {
  beforeAll(async () => {
    h = await startHarness();
  }, 180_000);
  afterAll(async () => {
    await h?.stop();
  });

  it('kill switch: apify_gov_tenders is seeded disabled, so the Actor is never called', async () => {
    const src = await h.tdb.db.getSource('apify_gov_tenders');
    const r = fileRunner(JSON.parse(readFileSync(FIXTURE, 'utf8')));
    const res = await runIngest(
      h.deps(noNetworkHttp, new MemoryAlertSink(), NOW),
      new ApifyGovTendersAdapter({ runner: r }),
    );
    console.log(
      `[apify kill switch] sources.enabled=${src?.enabled} tier=${src?.tier} -> runIngest=${JSON.stringify(res)}, actor calls=${r.inputs.length}`,
    );
    expect(src?.enabled).toBe(false);
    expect(res).toBeNull();
    expect(r.inputs).toHaveLength(0);
  });

  it('empty Actor result and an HTTP 401 both record a failed run with an alert', async () => {
    await setEnabled(true);
    const alerts = new MemoryAlertSink();
    const empty = await runIngest(
      h.deps(noNetworkHttp, alerts, NOW),
      new ApifyGovTendersAdapter({ runner: fileRunner([]) }),
    );
    await h.tdb.pool.query("delete from pipeline_runs where source_id = 'apify_gov_tenders'");

    // Real client, fake transport answering 401: proves the error path end to end.
    const client = new ApifyActorClient({
      token: 'dry-run-not-a-real-token',
      actorId: APIFY_GOV_TENDERS_ACTOR,
      fetchImpl: async () => ({
        status: 401,
        headers: { get: () => 'application/json' },
        text: async () => '{"error":{"type":"token-not-valid"}}',
      }),
    });
    const unauth = await runIngest(
      h.deps(noNetworkHttp, alerts, NOW),
      new ApifyGovTendersAdapter({ runner: client }),
    );
    await h.tdb.pool.query("delete from pipeline_runs where source_id = 'apify_gov_tenders'");

    console.log(`[apify empty] status=${empty?.status} error="${empty?.error}"`);
    console.log(`[apify 401] status=${unauth?.status} error="${unauth?.error}"`);
    console.log(
      `[apify alerts] ${alerts.alerts.map((a) => `${a.severity}: ${a.subject}`).join(' | ')}`,
    );
    expect(empty?.status).toBe('failed');
    expect(unauth?.status).toBe('failed');
    expect(unauth?.error).not.toContain('dry-run-not-a-real-token');
    expect(alerts.alerts).toHaveLength(2);
  });

  it('fixture ingest -> classify -> digest build -> digest send, with zero emails leaving', async () => {
    const items = JSON.parse(readFileSync(FIXTURE, 'utf8')) as unknown[];
    const r = fileRunner(items);
    const adapter = new ApifyGovTendersAdapter({ runner: r, maxResults: 50 });
    const d = h.deps(noNetworkHttp, new MemoryAlertSink(), NOW);
    const sub = await h.tdb.db.createPendingSubscriber({ email: 'dryrun@dryrun.invalid' });
    await h.tdb.db.confirmSubscriber(sub.id);

    const ingest = await runIngest(d, adapter);
    const again = await runIngest(d, adapter); // same day: idempotent skip
    const classify = await runClassify(d);
    const cls = await classifiedRows(h.tdb, 'apify_gov_tenders');
    const build = await runDigestBuild(d);
    const send = await runDigestSend(d);

    console.log('[apify actor input]', JSON.stringify(r.inputs[0]));
    console.log(
      `[apify records] received=${items.length} emitted=${adapter.counts.emitted} skipped=${adapter.counts.skipped} excluded=${JSON.stringify(adapter.excluded)}`,
    );
    console.log('[apify ingest]', JSON.stringify(ingest), '[rerun]', JSON.stringify(again));
    console.log('[apify classify]', JSON.stringify(classify));
    console.log(
      `[apify tenders] stored=${cls.length} relevant=${cls.filter((x) => x.is_relevant).length}`,
    );
    for (const x of cls) {
      console.log(
        `  ${x.is_relevant ? 'RELEVANT' : '        '} ${x.source_tender_id} | ${x.title} | ${x.publisher ?? '-'} | ${x.category} ${Number(x.confidence).toFixed(2)}`,
      );
    }
    console.log(
      '[apify digest build]',
      JSON.stringify(build),
      '[digest send]',
      JSON.stringify(send),
    );
    console.log(
      `[apify mail] would have sent ${h.sent.length} email(s) to local test addresses; fetch calls = ${h.fetchCalls()}`,
    );

    expect(ingest?.status).toBe('ok');
    expect(again).toBeNull();
    expect(h.fetchCalls()).toBe(0);
    for (const e of h.sent) expect(e.to).toMatch(/@dryrun\.invalid$/);
  });
});
