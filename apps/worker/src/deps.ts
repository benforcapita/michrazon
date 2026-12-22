import type {
  Db,
  GuardedHttp,
  Logger,
  SourceAdapter,
  SourceId,
  TokenSecrets,
} from '@michrazon/core';
import type { ChatMatcher, ChatUnderstander, TenderClassifier } from '@michrazon/llm';
import type { RunRecorder } from '@michrazon/ops';
import type { SuppressionAwareSender } from '@michrazon/mail';

// Everything a task needs; built once in main.ts (prod) or per-test.

export interface WorkerDeps {
  db: Db;
  http: GuardedHttp;
  adapters: Partial<Record<SourceId, SourceAdapter>>;
  classifier: TenderClassifier;
  /** Set only with UNDERSTANDING_PROVIDER=chat; otherwise profiles are read locally. */
  chatUnderstander?: ChatUnderstander;
  /** Set only with MATCHER_PROVIDER=chat; otherwise personal lists are matched locally. */
  chatMatcher?: ChatMatcher;
  sender: SuppressionAwareSender;
  recorder: RunRecorder;
  secrets: TokenSecrets;
  /** Digest rendering inputs. */
  appBaseUrl: string;
  unsubscribeMailto: string;
  publisherBlock: string;
  attributionBySource: (sourceId: SourceId) => Promise<string>;
  llmDailyBudgetTokens: number;
  relevanceThreshold: number;
  /** Pilot digests render without LLM summaries (PRO-812). */
  summariesEnabled: boolean;
  log: Logger;
  now(): Date;
}

export const consoleLogger: Logger = {
  debug: (msg, meta) => console.debug(msg, meta ?? ''),
  info: (msg, meta) => console.info(msg, meta ?? ''),
  warn: (msg, meta) => console.warn(msg, meta ?? ''),
  error: (msg, meta) => console.error(msg, meta ?? ''),
};
