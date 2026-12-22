import {
  canonicalOfficialUrl,
  currentUnderstanding,
  dedupeAcrossSources,
  isField,
  matchLocally,
  passesHardFilters,
  understandingHash,
  type Db,
  type MatchableTender,
  type OpenTender,
  type SubscriberMatchRow,
  type SubscriberProfile,
  type SubscriberUnderstanding,
  type TenderMatch,
  type TenderRow,
} from '@michrazon/core';
import { CHAT_MATCH_BATCH, ChatError, chatMatchHash, checkDailyBudget } from '@michrazon/llm';
import type { WorkerDeps } from '../deps.ts';

/** Newest open tenders considered per run. */
export const OPEN_TENDER_POOL = 500;
/** Longer lists continue in the next digest: only sent tenders are excluded. */
export const MAX_PERSONAL_ITEMS = 20;
/** Consecutive Chat failures after which the rest of the run stays local. */
const MAX_CHAT_FAILURES = 2;

/** Drops what this subscriber was already sent, in any earlier list. */
export async function withoutSent<T extends { tender: TenderRow }>(
  db: Db,
  subscriberId: string,
  items: readonly T[],
): Promise<T[]> {
  const sent = await db.listTendersSentTo(subscriberId);
  const ids = new Set(sent.map((t) => t.id));
  return items.filter(
    ({ tender }) =>
      !ids.has(tender.id) &&
      // Same notice from another source. Within one source a shared URL means
      // nothing: data.gov.il rows can all point at the dataset page.
      !sent.some(
        (s) =>
          s.source_id !== tender.source_id &&
          canonicalOfficialUrl(s.official_url) === canonicalOfficialUrl(tender.official_url),
      ),
  );
}

function toMatchable({ tender, classification: c }: OpenTender): MatchableTender {
  const details = Object.values(tender.open_data_fields ?? {}).filter((v) => typeof v === 'string');
  // The keyword classifier reads the same words as the matcher, so its field
  // is no extra evidence.
  const trusted = c && c.is_relevant && !c.uncertain && !c.model_id.startsWith('keyword');
  return {
    id: tender.id,
    title: tender.title,
    publisher: tender.publisher,
    submission_deadline: tender.submission_deadline,
    details: details.join(' '),
    category: trusted && isField(c.category) ? c.category : null,
  };
}

/**
 * Builds every subscriber's own list for one digest run, in two steps:
 * understand what the subscriber does, then match tenders to that. Each step
 * is local and free unless its Chat version is configured.
 */
export class PersonalListBuilder {
  readonly counts = { chat_tokens: 0, chat_understood: 0, chat_evaluated: 0, local_fallback: 0 };
  /** Why Chat was skipped for someone; the run is then recorded 'partial'. */
  chatProblem: string | null = null;
  private chatFailures = 0;

  private constructor(
    private readonly deps: WorkerDeps,
    private readonly open: OpenTender[],
    private readonly now: Date,
    private readonly tokensSpentToday: number,
  ) {}

  static async create(deps: WorkerDeps, now: Date, today: string): Promise<PersonalListBuilder> {
    const all = await deps.db.listOpenTenders(now, OPEN_TENDER_POOL);
    // A notice nobody can bid on (cancelled, awarded) is not an open tender.
    const biddable = all.filter(({ classification: c }) => !c || c.is_relevant || c.uncertain);
    const { kept } = dedupeAcrossSources(biddable.map((o) => ({ ...o.tender, open: o })));
    const spent = await deps.db.sumClassificationTokensOnDate(today);
    return new PersonalListBuilder(
      deps,
      kept.map((k) => k.open),
      now,
      spent.input + spent.output,
    );
  }

  async build(subscriberId: string, profile: SubscriberProfile): Promise<TenderMatch[]> {
    const understanding = await this.understand(subscriberId, profile);
    const tenders = (await withoutSent(this.deps.db, subscriberId, this.open))
      .map(toMatchable)
      .filter((t) => passesHardFilters(profile, t, this.now));

    const judged = await this.chatVerdicts(subscriberId, profile, understanding, tenders);
    const local = matchLocally(
      profile,
      understanding,
      tenders.filter((t) => !judged.has(t.id)),
      this.now,
    );
    const byId = new Map([...judged, ...local.map((m) => [m.tender_id, m] as const)]);
    return tenders // newest first, so equal scores stay newest first
      .map((t) => byId.get(t.id))
      .filter((m): m is TenderMatch => !!m)
      .sort((a, b) => b.score - a.score)
      .slice(0, MAX_PERSONAL_ITEMS);
  }

  /** Step 1. Chat is asked once per profile version; otherwise, and on any problem, local. */
  private async understand(
    subscriberId: string,
    profile: SubscriberProfile,
  ): Promise<SubscriberUnderstanding> {
    const { db, chatUnderstander: chat } = this.deps;
    const stored = await db.getUnderstanding(subscriberId);
    const isCurrent = stored?.profile_hash === understandingHash(profile);
    if (chat && !(isCurrent && stored?.source === chat.id)) {
      const result = await this.callChat(chat.estimate(profile), () => chat.understand(profile));
      if (result) {
        this.counts.chat_understood += 1;
        await db.saveUnderstanding(subscriberId, result.understanding);
        return result.understanding;
      }
    }
    return currentUnderstanding(profile, stored);
  }

  /** Step 2 with Chat: verdict per tender (null = does not fit). Missing ones are matched locally. */
  private async chatVerdicts(
    subscriberId: string,
    profile: SubscriberProfile,
    understanding: SubscriberUnderstanding,
    tenders: MatchableTender[],
  ): Promise<Map<string, TenderMatch | null>> {
    const { db, chatMatcher: chat } = this.deps;
    const verdicts = new Map<string, TenderMatch | null>();
    if (!chat) return verdicts;

    const hashOf = new Map(this.open.map((o) => [o.tender.id, o.tender.content_hash]));
    const profileHash = chatMatchHash(profile, understanding);
    for (const v of await db.listMatchVerdicts(
      subscriberId,
      tenders.map((t) => t.id),
    )) {
      if (
        v.tender_hash === hashOf.get(v.tender_id) &&
        v.profile_hash === profileHash &&
        v.matcher_id === chat.id
      ) {
        verdicts.set(
          v.tender_id,
          v.is_match ? { tender_id: v.tender_id, score: v.score, reasons: v.reasons } : null,
        );
      }
    }
    const batch = tenders.filter((t) => !verdicts.has(t.id)).slice(0, CHAT_MATCH_BATCH);
    if (batch.length === 0) return verdicts;

    const result = await this.callChat(chat.estimate(profile, understanding, batch), () =>
      chat.match(profile, understanding, batch),
    );
    if (!result) return verdicts;
    this.counts.chat_evaluated += batch.length;
    const byId = new Map(result.matches.map((m) => [m.tender_id, m]));
    const rows: SubscriberMatchRow[] = batch.map((t) => ({
      tender_id: t.id,
      tender_hash: hashOf.get(t.id)!,
      profile_hash: profileHash,
      matcher_id: chat.id,
      is_match: byId.has(t.id),
      score: byId.get(t.id)?.score ?? 0,
      reasons: byId.get(t.id)?.reasons ?? [],
    }));
    await db.saveMatchVerdicts(subscriberId, rows);
    for (const t of batch) verdicts.set(t.id, byId.get(t.id) ?? null);
    return verdicts;
  }

  /** Every Chat call goes through the daily budget. Null = not made or failed. */
  private async callChat<T extends { tokens: number }>(
    estimate: number,
    call: () => Promise<T>,
  ): Promise<T | null> {
    const planned = this.tokensSpentToday + this.counts.chat_tokens + estimate;
    if (this.chatFailures >= MAX_CHAT_FAILURES) {
      this.counts.local_fallback += 1;
      return null;
    }
    if (!checkDailyBudget(planned, this.deps.llmDailyBudgetTokens).allowed) {
      this.counts.local_fallback += 1;
      this.chatProblem ??= 'LLM_DAILY_BUDGET reached; the rest was done locally';
      return null;
    }
    try {
      const result = await call();
      this.counts.chat_tokens += result.tokens;
      this.chatFailures = 0;
      return result;
    } catch (e) {
      if (e instanceof ChatError) this.counts.chat_tokens += e.tokens;
      const reason = e instanceof Error ? e.message : String(e);
      this.chatFailures += 1;
      this.counts.local_fallback += 1;
      this.chatProblem ??= `chat failed; done locally: ${reason}`;
      this.deps.log.warn('chat failed; local logic used', { reason });
      return null;
    }
  }
}
