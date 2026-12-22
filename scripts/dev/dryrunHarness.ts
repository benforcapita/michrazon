// Shared harness for the local, no-email dry runs in this folder.
//
// Safety, enforced here:
// - No network: globalThis.fetch is replaced with a function that throws and
//   counts calls; sources are fed from local files by the caller.
// - No mail: the transport only records what it would have sent.
// - No secrets: an ephemeral embedded Postgres, the keyword classifier (no LLM
//   key), and a hard stop if a production credential is in the environment.

import type { GuardedHttp, OutboundEmail } from '@michrazon/core';
import { KeywordClassifier } from '@michrazon/llm';
import { SuppressionAwareSender } from '@michrazon/mail';
import { MemoryAlertSink, RunRecorder } from '@michrazon/ops';
import { startTestDb, type TestDb } from '@michrazon/db/testing';
import type { WorkerDeps } from '../../apps/worker/src/deps';

export const FORBIDDEN_ENV = [
  'DB_URL_WORKER',
  'DB_URL_WEB',
  'RESEND_API_KEY',
  'TYPESAFE_API_KEY',
  'LLM_API_KEY',
  'TOKEN_HMAC_SECRET',
  'RAILWAY_TOKEN',
  'RAILWAY_API_TOKEN',
  'APIFY_TOKEN',
];

export interface Harness {
  tdb: TestDb;
  sent: OutboundEmail[];
  fetchCalls: () => number;
  deps(http: GuardedHttp, alerts: MemoryAlertSink, now: Date): WorkerDeps;
  stop(): Promise<void>;
}

export const noNetworkHttp: GuardedHttp = {
  async get() {
    throw new Error('dry run: GuardedHttp disabled');
  },
};

export async function startHarness(): Promise<Harness> {
  const leaked = FORBIDDEN_ENV.filter((k) => process.env[k]);
  if (leaked.length)
    throw new Error(`refusing to run with production env set: ${leaked.join(', ')}`);
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('dry run: network disabled');
  }) as typeof fetch;
  const tdb = await startTestDb();
  const sent: OutboundEmail[] = [];
  const log = { debug() {}, info() {}, warn() {}, error() {} };

  return {
    tdb,
    sent,
    fetchCalls: () => fetchCalls,
    deps(http, alerts, now) {
      const sender = new SuppressionAwareSender({
        transport: {
          send: async (e) => {
            sent.push(e); // recorded only; no provider, no network
            return { messageId: `dryrun-${sent.length}` };
          },
        },
        isSuppressed: async (e) => (await tdb.db.getSuppression(e.toLowerCase())) !== null,
      });
      // Postgres stamps finished runs with the real time, while the recorder asks
      // "did this run today?" on the simulated date. Stamp them on the simulated
      // clock too, so the dry run gives the same answer on any calendar day.
      const recorderDb = Object.create(tdb.db) as TestDb['db'];
      recorderDb.finishRun = async (id, result) => {
        await tdb.db.finishRun(id, result);
        await tdb.pool.query('update pipeline_runs set finished_at = $2 where id = $1', [id, now]);
      };
      return {
        db: tdb.db,
        http,
        adapters: {},
        classifier: new KeywordClassifier(),
        sender,
        recorder: new RunRecorder({ db: recorderDb, alerts, log, now: () => now }),
        secrets: { k1: 'dry-run-local-only' },
        appBaseUrl: 'https://dryrun.invalid',
        unsubscribeMailto: 'unsubscribe@dryrun.invalid',
        publisherBlock: 'מכרזון',
        attributionBySource: async (id) => (await tdb.db.getSource(id))?.attribution_text ?? '',
        llmDailyBudgetTokens: 1_000_000,
        relevanceThreshold: 0.55,
        summariesEnabled: false,
        log,
        now: () => now,
      };
    },
    async stop() {
      globalThis.fetch = realFetch;
      await tdb.stop();
    },
  };
}

/** Classified rows for one source, for the printed report. */
export async function classifiedRows(tdb: TestDb, sourceId: string) {
  const { rows } = await tdb.pool.query(
    `select t.source_tender_id, t.title, t.publisher, t.submission_deadline, c.is_relevant, c.confidence, c.category
       from tenders t join tender_classifications c on c.tender_id = t.id
      where t.source_id = $1 order by t.source_tender_id`,
    [sourceId],
  );
  return rows as {
    source_tender_id: string;
    title: string;
    publisher: string | null;
    is_relevant: boolean;
    confidence: string | number;
    category: string;
  }[];
}
