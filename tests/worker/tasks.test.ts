import { describe, expect, it } from 'vitest';
import { classificationKey } from '@michrazon/core';
import type { LlmProvider, NormalizedTender, OutboundEmail, SourceAdapter, SourceRow } from '@michrazon/core';
import { ApifyError, ApifyGovTendersAdapter, MrGovListingAdapter } from '@michrazon/adapters';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ChatCompletionsClassifier,
  JevClassifier,
  KeywordClassifier,
  KeywordFallbackClassifier,
} from '@michrazon/llm';
import { MemoryAlertSink, RunRecorder } from '@michrazon/ops';
import { SuppressionAwareSender } from '@michrazon/mail';
import type { WorkerDeps } from '../../apps/worker/src/deps';
import { runIngest } from '../../apps/worker/src/tasks/ingest';
import { runClassify } from '../../apps/worker/src/tasks/classify';
import { runDigestBuild, runDigestSend } from '../../apps/worker/src/tasks/digest';
import { runHousekeeping } from '../../apps/worker/src/tasks/housekeeping';
import { runTick } from '../../apps/worker/src/tick';
import { makeFakeDb } from '../helpers/fakeDb';
import { makeMockHttp, silentLogger } from '../helpers/mockHttp';

const NOW = new Date('2026-01-18T05:10:00Z'); // Sun 05:10 UTC = 07:10 JLM? (winter +2 => 07:10)

function adapterWith(tenders: NormalizedTender[], id: 'datagov_beersheva' | 'mrgov_listing' = 'datagov_beersheva'): SourceAdapter {
  return {
    id,
    tier: id === 'datagov_beersheva' ? 'green' : 'yellow',
    counts: { emitted: 0, skipped: 0 },
    async *fetchSince() {
      for (const t of tenders) {
        this.counts.emitted += 1;
        yield t;
      }
    },
  };
}

const GOOD_LLM: LlmProvider = {
  id: 'mock',
  async complete() {
    return {
      text: JSON.stringify({
        is_relevant: true, confidence: 0.95, category: 'software_it',
        summary_he: 'מכרז רלוונטי.', facts_used: ['title'], uncertain: false,
      }),
      inputTokens: 10, outputTokens: 5, modelId: 'mock',
    };
  },
};

type TestSourceId = 'datagov_beersheva' | 'mrgov_listing' | 'apify_gov_tenders';
const HOSTS: Record<TestSourceId, string> = {
  datagov_beersheva: 'data.gov.il',
  mrgov_listing: 'mr.gov.il',
  apify_gov_tenders: 'api.apify.com',
};
const sourceRow = (id: TestSourceId, enabled = true): SourceRow => ({
  id,
  tier: id === 'datagov_beersheva' ? 'green' : 'yellow',
  host: HOSTS[id],
  enabled,
  min_interval_s: 10,
  max_requests_per_run: 60,
  attribution_text: 'attribution',
  notes: null,
});

function workerDeps(overrides?: Partial<WorkerDeps>) {
  const fake = makeFakeDb({ now: () => NOW });
  // Both sources enabled by default; kill-switch tests flip them off.
  fake.sources.set('datagov_beersheva', sourceRow('datagov_beersheva'));
  fake.sources.set('mrgov_listing', sourceRow('mrgov_listing'));
  fake.sources.set('apify_gov_tenders', sourceRow('apify_gov_tenders'));
  const sent: OutboundEmail[] = [];
  const alerts = new MemoryAlertSink();
  const sender = new SuppressionAwareSender({
    transport: { send: async (e) => { sent.push(e); return { messageId: 'm-1' }; } },
    isSuppressed: async (e) => (await fake.db.getSuppression(e.toLowerCase())) !== null,
  });
  const deps: WorkerDeps = {
    db: fake.db,
    http: { get: async () => { throw new Error('no network in tests'); } },
    adapters: {},
    classifier: new ChatCompletionsClassifier(GOOD_LLM, { summariesEnabled: true }),
    sender,
    recorder: new RunRecorder({ db: fake.db, alerts, log: silentLogger, now: () => NOW }),
    secrets: { k1: 'secret' },
    appBaseUrl: 'https://michrazon.example',
    unsubscribeMailto: 'unsub@example.com',
    publisherBlock: 'מכרזון',
    attributionBySource: async () => 'attribution',
    llmDailyBudgetTokens: 1000,
    relevanceThreshold: 0.8,
    summariesEnabled: true,
    log: silentLogger,
    now: () => NOW,
    ...overrides,
  };
  return { deps, fake, sent, alerts };
}

const TENDER: NormalizedTender = {
  source_id: 'datagov_beersheva',
  source_tender_id: 'T-1',
  title: 'פיתוח מערכת',
  official_url: 'https://data.gov.il/dataset/x',
};

describe('ingest task', () => {
  it('upserts normalized tenders with content hash (idempotent on rerun)', async () => {
    const { deps, fake } = workerDeps();
    const adapter = adapterWith([TENDER]);
    const res = await runIngest(deps, adapter);
    expect(res?.status).toBe('ok');
    expect(fake.tenders.size).toBe(1);
    expect(fake.tenders.get('datagov_beersheva|T-1')!.content_hash).toBeTruthy();

    // second run same day: skipped by pipeline_runs idempotency
    const again = await runIngest(deps, adapter);
    expect(again).toBeNull();
    expect(fake.tenders.size).toBe(1);
  });
});

describe('ingest kill switch (sources.enabled)', () => {
  const spyAdapter = (id: 'datagov_beersheva' | 'mrgov_listing') => {
    const a = adapterWith([{ ...TENDER, source_id: id }], id);
    let calls = 0;
    const inner = a.fetchSince.bind(a);
    a.fetchSince = (ctx, since) => {
      calls += 1;
      return inner(ctx, since);
    };
    return { adapter: a, calls: () => calls };
  };

  it('does not fetch a source whose sources.enabled is false', async () => {
    const { deps, fake, alerts } = workerDeps();
    fake.sources.set('mrgov_listing', sourceRow('mrgov_listing', false));
    const { adapter, calls } = spyAdapter('mrgov_listing');
    const res = await runIngest(deps, adapter);
    expect(res).toBeNull();
    expect(calls()).toBe(0);
    expect(fake.tenders.size).toBe(0);
    expect(fake.runs).toHaveLength(0); // no pipeline_runs row, no alert
    expect(alerts.alerts).toHaveLength(0);
  });

  it('fails closed when the source has no sources row', async () => {
    const { deps, fake } = workerDeps();
    fake.sources.delete('mrgov_listing');
    const { adapter, calls } = spyAdapter('mrgov_listing');
    expect(await runIngest(deps, adapter)).toBeNull();
    expect(calls()).toBe(0);
  });

  it('runs the source again once it is re-enabled', async () => {
    const { deps, fake } = workerDeps();
    fake.sources.set('mrgov_listing', sourceRow('mrgov_listing', false));
    const { adapter, calls } = spyAdapter('mrgov_listing');
    expect(await runIngest(deps, adapter)).toBeNull();
    fake.sources.set('mrgov_listing', sourceRow('mrgov_listing', true));
    expect((await runIngest(deps, adapter))?.status).toBe('ok');
    expect(calls()).toBe(1);
  });

  it('a disabled source in the tick is skipped while other tasks still run', async () => {
    const { deps, fake } = workerDeps();
    fake.sources.set('datagov_beersheva', sourceRow('datagov_beersheva', false));
    const { adapter, calls } = spyAdapter('datagov_beersheva');
    deps.adapters['datagov_beersheva'] = adapter;
    // 2026-01-18 03:00 UTC = 05:00 JLM -> ingest window
    await runTick(deps, new MemoryAlertSink(), new Date('2026-01-18T03:00:00Z'));
    expect(calls()).toBe(0);
    expect(fake.tenders.size).toBe(0);
  });
});

describe('mrgov ingest never reports an empty run as success', () => {
  const ROBOTS = 'https://mr.gov.il/robots.txt';
  const page = (p: number) => `https://mr.gov.il/ilgstorefront/he/search/?page=${p}`;

  it('records a failed run and raises an alert when page 1 parses to 0 items', async () => {
    const { http } = makeMockHttp({
      [ROBOTS]: { body: '<html>home</html>' },
      [page(1)]: { body: '<html><body><div>no tenders here</div></body></html>' },
    });
    const { deps, fake, alerts } = workerDeps({ http });
    const res = await runIngest(deps, new MrGovListingAdapter({ listingPageUrl: page }));
    expect(res?.status).toBe('failed');
    expect(res?.error).toMatch(/0 items/);
    expect(fake.runs.at(-1)?.status).toBe('failed');
    expect(alerts.alerts.some((a) => a.severity === 'critical' && a.subject.includes('mrgov_listing'))).toBe(true);
  });
});

describe('apify gov tenders through the ingest pipeline', () => {
  const ITEMS = JSON.parse(
    readFileSync(join(__dirname, '../fixtures/apify/gov_tenders_items.synthetic.json'), 'utf8'),
  ) as unknown[];
  const at = new Date('2026-12-21T10:00:00Z');
  const runner = (items: unknown[] | Error) => {
    let calls = 0;
    return {
      calls: () => calls,
      runSyncGetItems: async () => {
        calls += 1;
        if (items instanceof Error) throw items;
        return items;
      },
    };
  };

  it('is skipped while its sources row is disabled (the seeded default)', async () => {
    const { deps, fake } = workerDeps({ now: () => at });
    fake.sources.set('apify_gov_tenders', sourceRow('apify_gov_tenders', false));
    const r = runner(ITEMS);
    expect(await runIngest(deps, new ApifyGovTendersAdapter({ runner: r }))).toBeNull();
    expect(r.calls()).toBe(0);
  });

  it('upserts open office/central tenders once, idempotent across runs', async () => {
    const { deps, fake } = workerDeps({ now: () => at });
    const res = await runIngest(deps, new ApifyGovTendersAdapter({ runner: runner(ITEMS) }));
    expect(res?.status).toBe('ok');
    expect(res?.counts).toMatchObject({ inserted: 3, emitted: 3, skipped: 1 });
    const keys = [...fake.tenders.keys()].sort();
    expect(keys).toEqual([
      'apify_gov_tenders|4000700101',
      'apify_gov_tenders|4000700102',
      'apify_gov_tenders|4000700103',
    ]);
    for (const t of fake.tenders.values()) expect(t.open_data_fields ?? null).toBeNull();
  });

  it('records a failed run with an alert when Apify returns nothing', async () => {
    const { deps, alerts } = workerDeps({ now: () => at });
    const res = await runIngest(deps, new ApifyGovTendersAdapter({ runner: runner([]) }));
    expect(res?.status).toBe('failed');
    expect(res?.error).toMatch(/0 records/);
    expect(alerts.alerts.some((a) => a.severity === 'critical' && a.subject.includes('apify_gov_tenders'))).toBe(true);
  });

  it('records a failed run when Apify rejects the token', async () => {
    const { deps, alerts } = workerDeps({ now: () => at });
    const err = new ApifyError('auth', 'Apify returned HTTP 401', 401);
    const res = await runIngest(deps, new ApifyGovTendersAdapter({ runner: runner(err) }));
    expect(res?.status).toBe('failed');
    expect(res?.error).toBe('Apify returned HTTP 401');
    expect(alerts.alerts).toHaveLength(1);
  });
});

describe('tick: daily apify_gov_tenders ingest', () => {
  const LIVE = JSON.parse(
    readFileSync(join(__dirname, '../fixtures/apify/gov_tenders_items.live-shape.json'), 'utf8'),
  ) as unknown[];
  const at = new Date('2026-12-21T10:00:00Z');
  // 2026-12-21 is a Monday; Jerusalem is +02:00 in winter.
  const at0530 = new Date('2026-12-21T03:30:00Z'); // 05:30 JLM, Apify window
  const at0545 = new Date('2026-12-21T03:45:00Z'); // still inside the window
  const at0600 = new Date('2026-12-21T04:00:00Z'); // 06:00 JLM, classify
  const at0500 = new Date('2026-12-21T03:00:00Z'); // 05:00 JLM, datagov only
  const countingRunner = () => {
    let calls = 0;
    return {
      calls: () => calls,
      runSyncGetItems: async () => {
        calls += 1;
        return LIVE;
      },
    };
  };

  it('runs once in the 05:30 Jerusalem ingest window, before classify', async () => {
    const { deps, fake, alerts } = workerDeps({ now: () => at });
    const r = countingRunner();
    deps.adapters['apify_gov_tenders'] = new ApifyGovTendersAdapter({ runner: r });

    expect(await runTick(deps, alerts, at0500)).toEqual([]);
    expect(r.calls()).toBe(0);
    expect(await runTick(deps, alerts, at0530)).toEqual(['ingest_apify_gov_tenders']);
    expect(r.calls()).toBe(1);
    expect([...fake.tenders.keys()].sort()).toEqual([
      'apify_gov_tenders|4000800001',
      'apify_gov_tenders|4000800002',
    ]);
    // a second tick inside the window is a no-op: one Actor run per day
    await runTick(deps, alerts, at0545);
    expect(r.calls()).toBe(1);
    // classify runs at 06:00 without calling Apify again
    expect(await runTick(deps, alerts, at0600)).toEqual(['classify']);
    expect(r.calls()).toBe(1);
    expect(alerts.alerts).toHaveLength(0);
  });

  it('never calls Apify while the sources row is disabled (kill switch)', async () => {
    const { deps, fake } = workerDeps({ now: () => at });
    fake.sources.set('apify_gov_tenders', sourceRow('apify_gov_tenders', false));
    const r = countingRunner();
    deps.adapters['apify_gov_tenders'] = new ApifyGovTendersAdapter({ runner: r });
    await runTick(deps, new MemoryAlertSink(), at0530);
    expect(r.calls()).toBe(0);
    expect(fake.tenders.size).toBe(0);
    expect(fake.runs).toHaveLength(0);
  });

  it('schedules nothing when there is no Apify adapter (APIFY_TOKEN unset)', async () => {
    const { deps } = workerDeps({ now: () => at });
    expect(await runTick(deps, new MemoryAlertSink(), at0530)).toEqual([]);
  });

  it('leaves datagov_beersheva on its own 05:00 window', async () => {
    const { deps } = workerDeps({ now: () => at });
    deps.adapters['datagov_beersheva'] = adapterWith([]);
    const r = countingRunner();
    deps.adapters['apify_gov_tenders'] = new ApifyGovTendersAdapter({ runner: r });
    expect(await runTick(deps, new MemoryAlertSink(), at0500)).toEqual(['ingest_datagov_beersheva']);
    expect(r.calls()).toBe(0);
  });
});

describe('digest build: cross-source dedup', () => {
  it('puts one item in the digest when mr.gov.il and Apify carry the same tender', async () => {
    const at = new Date('2026-12-21T05:10:00Z'); // Mon 07:10 Jerusalem
    const { deps, fake } = workerDeps({ now: () => at });
    const url = 'https://mr.gov.il/ilgstorefront/he/p/4000700101';
    const base = { title: 'פיתוח מערכת מידע', publisher: 'משרד הכלכלה', official_url: url };
    await runIngest(
      deps,
      adapterWith([{ ...base, source_id: 'mrgov_listing', source_tender_id: '12-2026' }], 'mrgov_listing'),
    );
    await runIngest(deps, {
      ...adapterWith([{ ...base, source_id: 'apify_gov_tenders', source_tender_id: '4000700101' }]),
      id: 'apify_gov_tenders',
      tier: 'yellow',
    });
    expect(fake.tenders.size).toBe(2);
    await runClassify(deps);
    const res = await runDigestBuild(deps);
    expect(res?.counts).toMatchObject({ items: 1, cross_source_duplicates: 1 });
    const digest = [...fake.digests.values()][0]!;
    const items = await fake.db.getDigestItems(digest.id);
    expect(items).toHaveLength(1);
    const kept = [...fake.tenders.values()].find((t) => t.id === items[0]!.tender_id)!;
    expect(kept.source_id).toBe('mrgov_listing');
  });
});

describe('classify task', () => {
  it('classifies unclassified tenders and enforces the daily budget (AC-25)', async () => {
    const { deps, fake, alerts } = workerDeps({ llmDailyBudgetTokens: 15 });
    await runIngest(deps, adapterWith([TENDER, { ...TENDER, source_tender_id: 'T-2', title: 'אתר' }]));
    const res = await runClassify(deps);
    expect(res?.status).toBe('partial'); // budget exhausted mid-batch
    expect(alerts.alerts.length).toBeGreaterThan(0);
    expect(fake.classifications.length).toBeGreaterThan(0);
  });
});

describe('digest build + send', () => {
  it('builds a digest from eligible tenders and sends once per subscriber (AC-26)', async () => {
    const { deps, fake, sent } = workerDeps();
    await runIngest(deps, adapterWith([TENDER]));
    await runClassify(deps);
    // active subscriber
    const sub = await fake.db.createPendingSubscriber({ email: 'u@u.com' });
    await fake.db.confirmSubscriber(sub.id);

    const build = await runDigestBuild(deps);
    expect(build?.status).toBe('ok');
    const today = '2026-01-18';
    const digest = await fake.db.getDigestByDate(today);
    expect(digest?.item_count).toBe(1);

    const send = await runDigestSend(deps);
    expect(send?.status).toBe('ok');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    const delivery = (await fake.db.listDeliveries(digest!.id))[0]!;
    expect(delivery.status).toBe('sent');

    // re-running send is idempotent — nothing queued left
    const resend = await runDigestSend(deps);
    expect(resend).toBeNull(); // run recorded already today
    expect(sent).toHaveLength(1);
  });
});

const JEV_OK = {
  model: 'jev-test',
  answers: {
    relevance: { type: 'choice', choice: 'relevant', confidence: 0.9 },
    category: { type: 'choice', choice: 'software_it', confidence: 0.9 },
  },
  usage: { input_tokens: 10, output_tokens: 5 },
};

describe('jev classify path (PRO-812)', () => {
  it('classifies a Beersheva tender through the Jev provider', async () => {
    const jev = new JevClassifier({ systemOne: async () => JEV_OK });
    const { deps, fake } = workerDeps({
      classifier: jev,
      relevanceThreshold: 0.55,
      summariesEnabled: false,
    });
    await runIngest(deps, adapterWith([TENDER]));
    const res = await runClassify(deps);
    expect(res?.status).toBe('ok');
    const cls = fake.classifications[0]!;
    expect(cls.model_id).toBe('jev-test');
    expect(cls.is_relevant).toBe(true);
    expect(cls.summary_he).toBeNull();
    // 0.9 confidence clears the 0.55 jev gate → digest eligible
    const eligible = await fake.db.listDigestEligible([...fake.tenders.values()].map((t) => t.id), 0.55);
    expect(eligible).toHaveLength(1);
  });

  it('falls back to keyword scoring and records the reason on the run', async () => {
    const cls = new KeywordFallbackClassifier(
      new JevClassifier({
        systemOne: async () => {
          throw new Error('typesafe api error (503): overloaded');
        },
      }),
      new KeywordClassifier(),
      silentLogger,
    );
    const { deps, fake } = workerDeps({ classifier: cls });
    await runIngest(deps, adapterWith([{ ...TENDER, title: 'פיתוח מערכת מידע' }]));
    const res = await runClassify(deps);
    expect(res?.status).toBe('partial');
    expect(res?.counts['keyword_fallback']).toBe(1);
    expect(res?.error).toContain('503');
    expect(fake.classifications[0]?.model_id).toBe('keyword_fallback');
    expect(fake.classifications[0]?.is_relevant).toBe(true);
  });
});

describe('digest without summaries (PRO-812 §6)', () => {
  it('renders title, publisher, deadline and link — no summary_he text', async () => {
    const { deps, fake, sent } = workerDeps({ summariesEnabled: false });
    await runIngest(deps, adapterWith([{ ...TENDER, publisher: 'עיריית באר שבע' }]));
    await runClassify(deps); // classification row still stores summary_he
    expect(fake.classifications[0]?.summary_he).toBeTruthy();
    const sub = await fake.db.createPendingSubscriber({ email: 'nosum@u.com' });
    await fake.db.confirmSubscriber(sub.id);
    await runDigestBuild(deps);
    await runDigestSend(deps);
    expect(sent).toHaveLength(1);
    const mail = sent[0]!;
    expect(mail.html).toContain('פיתוח מערכת');
    expect(mail.html).toContain('עיריית באר שבע');
    expect(mail.html).toContain('למקור הרשמי');
    expect(mail.html).not.toContain('מכרז רלוונטי');
    expect(mail.text).not.toContain('מכרז רלוונטי');
    expect(mail.text).not.toContain('סיכום:');
  });
});

describe('housekeeping', () => {
  it('purges stale pendings and ends expired pilots', async () => {
    const { deps, fake } = workerDeps();
    const old = await fake.db.createPendingSubscriber({ email: 'old@o.com' });
    old.created_at = new Date(NOW.getTime() - 8 * 24 * 3600 * 1000).toISOString();
    const pilot = await fake.db.createPendingSubscriber({ email: 'p@p.com', pilotEndsAt: new Date(NOW.getTime() - 1000) });
    await fake.db.confirmSubscriber(pilot.id);

    const res = await runHousekeeping(deps);
    expect(res?.status).toBe('ok');
    expect(res?.counts['purged_pending']).toBe(1);
    expect(res?.counts['pilots_ended']).toBe(1);
  });
});

describe('tick dispatch', () => {
  it('runs only tasks inside their Jerusalem window', async () => {
    const { deps } = workerDeps();
    deps.adapters['datagov_beersheva'] = adapterWith([]);
    const alerts = new MemoryAlertSink();
    // 2026-01-18 is Sunday; 03:00 UTC = 05:00 JLM (winter) -> ingest window
    const at0500 = await runTick(deps, alerts, new Date('2026-01-18T03:00:00Z'));
    expect(at0500).toEqual(['ingest_datagov_beersheva']);
    // classify window 06:00 JLM = 04:00 UTC
    const at0600 = await runTick(deps, alerts, new Date('2026-01-18T04:00:00Z'));
    expect(at0600).toEqual(['classify']);
  });
});

describe('expired tenders (first live Beersheva run)', () => {
  const EXPIRED: NormalizedTender = {
    ...TENDER,
    source_tender_id: 'T-old',
    title: 'פיתוח מערכת ישנה',
    submission_deadline: '2026-01-10T10:00:00.000Z', // before NOW
  };
  const OPEN: NormalizedTender = {
    ...TENDER,
    source_tender_id: 'T-open',
    title: 'פיתוח מערכת פתוחה',
    submission_deadline: '2026-01-30T10:00:00.000Z', // after NOW
  };
  const UNDATED: NormalizedTender = { ...TENDER, source_tender_id: 'T-undated', title: 'פיתוח אתר' };

  const idOf = (fake: ReturnType<typeof makeFakeDb>, sourceTenderId: string) =>
    fake.tenders.get(`datagov_beersheva|${sourceTenderId}`)!.id;

  it('listUnclassified skips expired tenders and puts open ones first', async () => {
    const { deps, fake } = workerDeps();
    await runIngest(deps, adapterWith([EXPIRED, UNDATED, OPEN]));
    const ids = (await fake.db.listUnclassified(10, NOW)).map((t) => t.source_tender_id);
    expect(ids).toEqual(['T-open', 'T-undated']);
    // the deadline boundary is inclusive
    const atDeadline = new Date('2026-01-10T10:00:00.000Z');
    expect((await fake.db.listUnclassified(10, atDeadline)).map((t) => t.source_tender_id)).toContain(
      'T-old',
    );
  });

  it('classify never spends the batch on expired tenders', async () => {
    const { deps, fake } = workerDeps();
    await runIngest(deps, adapterWith([EXPIRED, UNDATED, OPEN]));
    await runClassify(deps);
    const classified = fake.classifications.map((c) => c.tender_id);
    expect(classified).toContain(idOf(fake, 'T-open'));
    expect(classified).toContain(idOf(fake, 'T-undated'));
    expect(classified).not.toContain(idOf(fake, 'T-old'));
  });

  it('listDigestEligible and the digest build exclude expired tenders', async () => {
    const { deps, fake } = workerDeps();
    await runIngest(deps, adapterWith([EXPIRED, UNDATED, OPEN]));
    // classify every tender as relevant, the expired one included
    for (const t of fake.tenders.values()) {
      await fake.db.insertClassification({
        tender_id: t.id,
        input_hash: classificationKey(t.content_hash),
        model_id: 'mock',
        prompt_version: 'v2',
        is_relevant: true,
        confidence: 0.95,
        category: 'software_it',
        summary_he: null,
        facts_used: ['title'],
        uncertain: false,
        status: 'ok',
        input_tokens: 0,
        output_tokens: 0,
      });
    }
    const all = [...fake.tenders.values()].map((t) => t.id);
    const eligible = (await fake.db.listDigestEligible(all, 0.8, NOW)).map(
      (e) => e.tender.source_tender_id,
    );
    expect(eligible.sort()).toEqual(['T-open', 'T-undated']);

    const build = await runDigestBuild(deps);
    expect(build?.counts['items']).toBe(2);
    const digest = await fake.db.getDigestByDate('2026-01-18');
    const items = await fake.db.getDigestItems(digest!.id);
    expect(items.map((i) => i.tender_id)).not.toContain(idOf(fake, 'T-old'));
  });
});
