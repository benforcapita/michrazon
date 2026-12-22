// The `Db` port (interface only — W0). The Postgres implementation lives in
// packages/db (MZ-W1-A). Web and worker code against this port; no raw SQL
// outside packages/db.

import type { StoredUnderstanding, SubscriberProfile, TenderMatch } from '../match/index.ts';
import type { SourceId } from '../types.ts';
import type {
  ConsentEvent,
  DeliveryStatus,
  DigestDeliveryRow,
  DigestItemRow,
  DigestRow,
  PipelineRunRow,
  PlanType,
  RunKind,
  RunStatus,
  SourceRow,
  SubscriberMatchRow,
  SubscriberRow,
  SubscriberStatus,
  SuppressionReason,
  TenderClassificationRow,
  TenderRow,
} from './rows.ts';

export type UpsertTenderOutcome = 'inserted' | 'unchanged' | 'updated';

export interface UpsertTenderInput {
  source_id: SourceId;
  source_tender_id: string;
  title: string;
  publisher?: string | null;
  published_at?: string | null;
  submission_deadline?: string | null;
  official_url: string;
  open_data_fields?: Record<string, unknown> | null;
  content_hash: string;
}

export interface DigestEligibleItem {
  tender: TenderRow;
  classification: TenderClassificationRow;
}

export interface OpenTender {
  tender: TenderRow;
  /** 'ok' classification of the current prompt version, if any. */
  classification: TenderClassificationRow | null;
}

export interface Db {
  /** Run `fn` inside a single DB transaction; commits on success, rolls back on throw. */
  withTransaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;

  // ---- settings / flags ----
  getSetting(key: string): Promise<unknown | null>;
  setSetting(key: string, value: unknown): Promise<void>;

  // ---- sources ----
  getSource(id: string): Promise<SourceRow | null>;
  listEnabledSources(): Promise<SourceRow[]>;

  // ---- subscribers & consent ----
  findSubscriberByEmailNorm(emailNorm: string): Promise<SubscriberRow | null>;
  getSubscriberById(id: string): Promise<SubscriberRow | null>;
  createPendingSubscriber(input: {
    email: string;
    plan?: PlanType;
    pilotEndsAt?: Date | null;
    keywords?: string[];
  }): Promise<SubscriberRow>;
  updateSubscriberStatus(id: string, status: SubscriberStatus): Promise<void>;
  confirmSubscriber(id: string): Promise<void>; // -> active + confirmed_at
  /** AC-20: unsubscribed -> pending on the same row (new double opt-in). Null if not unsubscribed. */
  reopenForResubscribe(id: string): Promise<SubscriberRow | null>;
  updateSubscriberKeywords(id: string, keywords: string[]): Promise<void>;
  /** Profile plus subscribers.keywords; EMPTY_PROFILE values when no profile row. Null if no such subscriber. */
  getSubscriberProfile(id: string): Promise<SubscriberProfile | null>;
  /** Replaces the whole profile, keywords included. */
  saveSubscriberProfile(id: string, profile: SubscriberProfile): Promise<void>;
  /** What Chat last understood; may be about an older profile (compare profile_hash). */
  getUnderstanding(subscriberId: string): Promise<StoredUnderstanding | null>;
  saveUnderstanding(subscriberId: string, u: StoredUnderstanding): Promise<void>;
  appendConsent(input: {
    subscriberId: string;
    event: ConsentEvent;
    textVersion: string;
  }): Promise<void>;
  listDeliverableSubscribers(now: Date): Promise<SubscriberRow[]>; // active, pilot not expired
  /** Pilot ended -> cancelled. Returns rows cancelled (housekeeping, AC-23). */
  endExpiredPilots(now: Date): Promise<number>;
  /** Housekeeping: delete never-confirmed pendings; revert stale resubscribe requests to unsubscribed. */
  purgePendingOlderThan(cutoff: Date): Promise<number>;

  // ---- suppression ----
  getSuppression(emailNorm: string): Promise<{ email_norm: string; reason: SuppressionReason } | null>;
  upsertSuppression(emailNorm: string, reason: SuppressionReason): Promise<void>;
  /** Removes suppression; only lawful for 'unsubscribe'/'cancel' reasons — caller re-checks. */
  deleteSuppression(emailNorm: string): Promise<void>;

  // ---- tenders ----
  upsertTender(input: UpsertTenderInput): Promise<{ tender: TenderRow; outcome: UpsertTenderOutcome }>;
  getTenderByNaturalKey(sourceId: string, sourceTenderId: string): Promise<TenderRow | null>;
  /** Tenders first seen since `since` (digest membership window, LLD §11). */
  listTendersFirstSeenSince(since: Date): Promise<TenderRow[]>;
  /** Tenders lacking an 'ok' classification of the current prompt version for
   *  their current content (see classificationKey),
   *  excluding those whose submission_deadline is before `asOf` (default now).
   *  Newest published first (undated last), then soonest deadline. */
  listUnclassified(limit: number, asOf?: Date): Promise<TenderRow[]>;
  /** Tenders still open at `asOf`, newest published first. Undated-deadline
   *  tenders count as open for UNDATED_OPEN_DAYS after publication. */
  listOpenTenders(asOf: Date, limit: number): Promise<OpenTender[]>;
  countNewTendersSince(sourceId: string, since: Date): Promise<number>;

  // ---- classifications ----
  /** Replaces an earlier row with the same key; input_hash is a classificationKey. */
  insertClassification(
    row: Omit<TenderClassificationRow, 'id' | 'created_at'>,
  ): Promise<TenderClassificationRow>;
  /** Judged by the current prompt version: relevant, confidence >= threshold,
   *  not uncertain, and not expired (submission_deadline null or >= `asOf`,
   *  default now) — for digests. */
  listDigestEligible(
    tenderIds: string[],
    threshold: number,
    asOf?: Date,
  ): Promise<DigestEligibleItem[]>;
  /** Token spend for the LLM daily budget (LLD §8.5) on a Jerusalem date. */
  sumClassificationTokensOnDate(dateYmd: string): Promise<{ input: number; output: number }>;

  // ---- digests ----
  getDigestByDate(digestDate: string): Promise<DigestRow | null>;
  createDigest(digestDate: string): Promise<DigestRow>; // unique on digest_date
  replaceDigestItems(digestId: string, items: Omit<DigestItemRow, 'digest_id'>[]): Promise<void>;
  getDigestItems(digestId: string): Promise<DigestItemRow[]>;
  lastSentDigestDate(): Promise<string | null>;

  // ---- personal lists ----
  listMatchVerdicts(subscriberId: string, tenderIds: string[]): Promise<SubscriberMatchRow[]>;
  saveMatchVerdicts(subscriberId: string, rows: SubscriberMatchRow[]): Promise<void>;
  /** Tenders in any digest this subscriber was actually sent (personal or general). */
  listTendersSentTo(subscriberId: string): Promise<Pick<TenderRow, 'id' | 'source_id' | 'official_url'>[]>;
  replaceSubscriberDigestItems(digestId: string, subscriberId: string, items: TenderMatch[]): Promise<void>;
  /** The exact list this subscriber gets, in order. Items of the general list
   *  have score 0: they were not matched to anyone. Empty only for a digest
   *  built before general lists were recorded. */
  getSubscriberDigestItems(
    digestId: string,
    subscriberId: string,
  ): Promise<{ tender: TenderRow; score: number; reasons: string[] }[]>;

  // ---- deliveries (idempotency via PK (digest_id, subscriber_id)) ----
  queueDelivery(digestId: string, subscriberId: string): Promise<void>; // no-op if exists
  listDeliveries(digestId: string, status?: DeliveryStatus): Promise<DigestDeliveryRow[]>;
  markDelivery(
    digestId: string,
    subscriberId: string,
    patch: { status: DeliveryStatus; resendMessageId?: string; error?: string; attempts?: number },
  ): Promise<void>;

  // ---- pipeline runs ----
  startRun(kind: RunKind, sourceId?: string | null, task?: string | null): Promise<number>;
  finishRun(
    id: number,
    result: { status: RunStatus; counts?: Record<string, number>; error?: string },
  ): Promise<void>;
  /** Whether a run of `kind` (and optional source) already finished on `dateYmd` (Asia/Jerusalem). */
  hasFinishedRunOnDate(kind: RunKind, sourceId: string | null, dateYmd: string, task?: string | null): Promise<boolean>;
  lastRunOfKind(kind: RunKind, sourceId?: string | null): Promise<PipelineRunRow | null>;

  // ---- per-source advisory lock (LLD §7: no concurrent ingest per host) ----
  tryAcquireSourceLock(sourceId: string): Promise<boolean>;
  releaseSourceLock(sourceId: string): Promise<void>;

  // ---- health ----
  healthCheck(): Promise<boolean>;
}
