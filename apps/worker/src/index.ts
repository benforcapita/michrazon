#!/usr/bin/env node
// Michrazon worker entrypoint (Railway cron, every 30 min, Asia/Jerusalem).
// Built with `pnpm build:worker` (tsc -> dist/); Railway runs
// `node --conditions=dist dist/index.js --once`: one tick, exit 0 ok / 1 failed.
// See cli.ts for flags.

import { GuardedHttpImpl, loadConfig, type AppConfig, type SourceHttpLimits, type SourceId, type TokenSecrets } from '@michrazon/core';
import { PostgresDb } from '@michrazon/db';
import { DatagovBeershevaAdapter, MrGovListingAdapter } from '@michrazon/adapters';
import {
  ChatCompletionsClassifier,
  ChatMatcher,
  ChatUnderstander,
  createJevSystemOneClient,
  DEFAULT_RELEVANCE_THRESHOLD,
  JevClassifier,
  KeywordClassifier,
  KeywordFallbackClassifier,
  type JevFetch,
  type TenderClassifier,
} from '@michrazon/llm';
import { EmailAlertSink, RunRecorder } from '@michrazon/ops';
import { ResendTransport, SuppressionAwareSender } from '@michrazon/mail';
import { Pool } from 'pg';
import { consoleLogger, type WorkerDeps } from './deps.ts';
import { ChatCompletionsProvider } from './llmProvider.ts';
import { buildApifyGovTendersAdapter } from './apifySource.ts';
import { runWorkerCli } from './cli.ts';

const DEFAULT_SOURCE_LIMITS: Record<SourceId, SourceHttpLimits> = {
  datagov_beersheva: { minIntervalMs: 5_000, maxPerRun: 20 },
  mrgov_listing: { minIntervalMs: 10_000, jitterMs: 3_000, maxPerRun: 60 },
  // Not used by GuardedHttp: the Apify source calls api.apify.com through
  // ApifyActorClient (one POST per run). Listed so the record stays total.
  apify_gov_tenders: { minIntervalMs: 60_000, maxPerRun: 1 },
};

/**
 * LLM_PROVIDER=jev selects the TypeSafe System One classifier wrapped in the
 * keyword-only fallback — the tick never fails because Jev is down or its key
 * is unset (PRO-812 §4). Any other value keeps the chat-completions path.
 */
function buildClassifier(cfg: AppConfig, fetchJson: JevFetch): TenderClassifier {
  if (cfg.llmProvider === 'jev') {
    return new KeywordFallbackClassifier(
      new JevClassifier({
        systemOne: createJevSystemOneClient({
          apiKey: cfg.typesafeApiKey,
          model: cfg.typesafeModel,
          fetchImpl: fetchJson,
          timeoutMs: cfg.jevTimeoutMs,
        }),
        minConfidence: cfg.jevMinConfidence,
        model: cfg.typesafeModel,
      }),
      new KeywordClassifier(),
      consoleLogger,
    );
  }
  return new ChatCompletionsClassifier(
    new ChatCompletionsProvider({
      apiKey: cfg.llmApiKey ?? '',
      model: cfg.llmModel ?? 'gpt-4o-mini',
      fetchImpl: fetchJson,
      id: cfg.llmProvider ?? 'chat_completions',
    }),
    { summariesEnabled: cfg.summariesEnabled },
  );
}

/** Chat for personal lists: each step only when asked for, and only with a key. */
function buildChat(
  cfg: AppConfig,
  fetchJson: JevFetch,
): Pick<WorkerDeps, 'chatUnderstander' | 'chatMatcher'> {
  if (cfg.understandingProvider !== 'chat' && cfg.matcherProvider !== 'chat') return {};
  if (!cfg.llmApiKey) {
    consoleLogger.warn('Chat is configured without LLM_API_KEY; personal lists are built locally');
    return {};
  }
  const model = cfg.llmModel ?? 'gpt-4o-mini';
  const provider = new ChatCompletionsProvider({
    apiKey: cfg.llmApiKey,
    model,
    fetchImpl: fetchJson,
  });
  return {
    ...(cfg.understandingProvider === 'chat'
      ? { chatUnderstander: new ChatUnderstander(provider, model) }
      : {}),
    ...(cfg.matcherProvider === 'chat' ? { chatMatcher: new ChatMatcher(provider, model) } : {}),
  };
}

export function buildWorkerDeps(env: Record<string, string | undefined>): {
  deps: WorkerDeps;
  alerts: EmailAlertSink;
  close: () => Promise<void>;
} {
  const cfg = loadConfig(env);
  if (!cfg.dbUrlWorker) throw new Error('DB_URL_WORKER is required');
  if (!cfg.tokenHmacSecret) throw new Error('TOKEN_HMAC_SECRET is required');

  const pool = new Pool({ connectionString: cfg.dbUrlWorker });
  const db = new PostgresDb(pool);
  const secrets: TokenSecrets = { [cfg.tokenHmacKid ?? 'k1']: cfg.tokenHmacSecret };

  const fetchJson = async (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
  ) => {
    const res = await globalThis.fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: init.signal,
    });
    return { status: res.status, json: () => res.json() as Promise<unknown> };
  };

  const transport = new ResendTransport({
    apiKey: cfg.resendApiKey ?? '',
    from: `מכרזון <alerts@${cfg.sendingDomain ?? 'example.com'}>`,
    replyTo: cfg.replyTo,
    fetchImpl: fetchJson,
  });
  const sender = new SuppressionAwareSender({
    transport,
    isSuppressed: async (email) => (await db.getSuppression(email.toLowerCase())) !== null,
  });
  const alerts = new EmailAlertSink(
    transport,
    cfg.opsAlertTo ?? 'ops@example.com',
    `מכרזון ops <alerts@${cfg.sendingDomain ?? 'example.com'}>`,
  );

  const http = new GuardedHttpImpl({
    userAgent: `MichrazonBot/1.0 (+${cfg.uaProductUrl ?? 'https://example.com'}; contact: ${cfg.uaContact ?? 'contact@example.com'})`,
    limits: DEFAULT_SOURCE_LIMITS,
  });

  const apify = buildApifyGovTendersAdapter(cfg);

  const deps: WorkerDeps = {
    db,
    http,
    adapters: {
      ...(cfg.datagovDatasetUrl || cfg.datagovResourceUrl || cfg.datagovResourceId
        ? {
            datagov_beersheva: new DatagovBeershevaAdapter({
              resourceId: cfg.datagovResourceId,
              resourceUrl: cfg.datagovResourceUrl,
              datasetUrl: cfg.datagovDatasetUrl ?? cfg.datagovResourceUrl ?? '',
            }),
          }
        : {}),
      ...(cfg.mrgovListingUrl
        ? {
            mrgov_listing: new MrGovListingAdapter({
              firstPage: cfg.mrgovPageBase ?? 1,
              listingPageUrl: (p) =>
                cfg.mrgovListingUrl!.includes('{page}')
                  ? cfg.mrgovListingUrl!.replace('{page}', String(p))
                  : `${cfg.mrgovListingUrl}${cfg.mrgovListingUrl!.includes('?') ? '&' : '?'}page=${p}`,
            }),
          }
        : {}),
      ...(apify ? { apify_gov_tenders: apify } : {}),
    },
    classifier: buildClassifier(cfg, fetchJson),
    ...buildChat(cfg, fetchJson),
    sender,
    recorder: new RunRecorder({ db, alerts, log: consoleLogger }),
    secrets,
    appBaseUrl: cfg.appBaseUrl ?? 'https://example.com',
    unsubscribeMailto: `unsubscribe@${cfg.sendingDomain ?? 'example.com'}`,
    publisherBlock: 'מכרזון',
    attributionBySource: async (sourceId) =>
      ((await db.getSource(sourceId))?.attribution_text ?? ''),
    llmDailyBudgetTokens: cfg.llmDailyBudget ?? 100_000,
    // Jev path gates digests on JEV_MIN_CONFIDENCE (default 0.55); the
    // chat-completions path keeps the calibrated 0.8 (PRO-812 §1).
    relevanceThreshold:
      cfg.llmProvider === 'jev'
        ? cfg.jevMinConfidence
        : DEFAULT_RELEVANCE_THRESHOLD,
    summariesEnabled: cfg.summariesEnabled,
    log: consoleLogger,
    now: () => new Date(),
  };
  return { deps, alerts, close: async () => pool.end() };
}

const isMain = process.argv[1]?.endsWith('index.ts') || process.argv[1]?.endsWith('index.js');
if (isMain) {
  process.exitCode = await runWorkerCli(process.argv.slice(2), process.env, { build: buildWorkerDeps });
}
