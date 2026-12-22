import {
  createToken,
  dedupeAcrossSources,
  FIELD_LABELS_HE,
  hasMatchingCriteria,
  isField,
  jerusalemDate,
  publishedDay,
  type SourceId,
  type TenderRow,
} from '@michrazon/core';
import {
  digestHeaders,
  digestSubject,
  MAX_GENERAL_ITEMS,
  renderDigestHtml,
  renderDigestText,
  type DigestItemView,
} from '@michrazon/mail';
import type { RunResult } from '@michrazon/ops';
import type { WorkerDeps } from '../deps.ts';
import { PersonalListBuilder, withoutSent } from './personalList.ts';

const MAX_SEND_ATTEMPTS = 3;

const sourceLabel = (id: string): string =>
  id === 'datagov_beersheva' ? 'data.gov.il (נתונים פתוחים)' : 'mr.gov.il (רישום מכרזים)';
// apify_gov_tenders records are mr.gov.il notices, so they share its label.

const itemView = (t: TenderRow): DigestItemView => ({
  title: t.title,
  tender_id: t.source_tender_id,
  publisher: t.publisher ?? undefined,
  published: t.published_at ?? undefined,
  deadline: t.submission_deadline?.slice(0, 10),
  official_url: t.official_url,
  source_label: sourceLabel(t.source_id),
});

const heDate = (ymd: string): string => ymd.split('-').reverse().join('.');

/**
 * Build today's digest. Subscribers who described themselves get their own list
 * of open tenders they were not sent yet; everyone else gets the general list:
 * the newest tenders of every field first seen since the last sent digest that
 * they were not sent yet. Both kinds are recorded per subscriber.
 */
export async function runDigestBuild(deps: WorkerDeps): Promise<RunResult | null> {
  return deps.recorder.runOnce('digest', null, async (): Promise<RunResult> => {
    const at = deps.now();
    const today = jerusalemDate(at);
    if (await deps.db.getDigestByDate(today)) {
      return { status: 'ok', counts: { items: 0, already_built: 1 } };
    }
    const since = (await deps.db.lastSentDigestDate()) ?? '1970-01-01';
    const tenders = await deps.db.listTendersFirstSeenSince(new Date(`${since}T00:00:00Z`));
    // Expired tenders (submission_deadline < at) never enter a digest.
    const candidates = await deps.db.listDigestEligible(
      tenders.map((t) => t.id),
      deps.relevanceThreshold,
      at,
    );
    // The same tender can arrive from mr.gov.il and from the Apify relay (or
    // data.gov.il): keep one item per tender, from the preferred source.
    const { kept, dropped } = dedupeAcrossSources(
      candidates.map((e) => ({ ...e.tender, entry: e })),
    );
    const eligible = kept
      .map((k) => k.entry)
      .sort((a, b) => publishedDay(b.tender.published_at).localeCompare(publishedDay(a.tender.published_at)));

    const digest = await deps.db.createDigest(today);
    await deps.db.replaceDigestItems(
      digest.id,
      eligible.map((e, i) => ({
        tender_id: e.tender.id,
        classification_id: e.classification.id,
        position: i,
      })),
    );
    let queued = 0;
    let personal = 0;
    let personalEmpty = 0;
    let generalEmpty = 0;
    let lists: PersonalListBuilder | undefined;
    for (const sub of await deps.db.listDeliverableSubscribers(deps.now())) {
      const profile = await deps.db.getSubscriberProfile(sub.id);
      if (profile && hasMatchingCriteria(profile)) {
        lists ??= await PersonalListBuilder.create(deps, at, today);
        const matches = await lists.build(sub.id, profile);
        if (matches.length === 0) {
          personalEmpty += 1; // nothing fits today: no email
          continue;
        }
        await deps.db.replaceSubscriberDigestItems(digest.id, sub.id, matches);
        personal += 1;
      } else {
        // The window above starts at the last digest's date, so it overlaps it.
        const unsent = await withoutSent(deps.db, sub.id, eligible);
        if (unsent.length === 0) {
          generalEmpty += 1; // nothing new today: no email
          continue;
        }
        await deps.db.replaceSubscriberDigestItems(
          digest.id,
          sub.id,
          unsent
            .slice(0, MAX_GENERAL_ITEMS)
            .map((e) => ({ tender_id: e.tender.id, score: 0, reasons: [] })),
        );
      }
      await deps.db.queueDelivery(digest.id, sub.id);
      queued += 1;
    }
    const counts = {
      items: eligible.length,
      queued,
      cross_source_duplicates: dropped.length,
      personal,
      personal_empty: personalEmpty,
      general_empty: generalEmpty,
      ...lists?.counts,
    };
    return lists?.chatProblem ? { status: 'partial', counts, error: lists.chatProblem } : { status: 'ok', counts };
  }, 'build');
}

async function sendDeliveries(
  deps: WorkerDeps,
  statuses: { queuedOnly?: boolean; failedRetry?: boolean },
): Promise<RunResult> {
  const at = deps.now();
  const today = jerusalemDate(at);
  const digest = await deps.db.getDigestByDate(today);
  if (!digest) return { status: 'ok', counts: { sent: 0, no_digest: 1 } };

  const items = await deps.db.getDigestItems(digest.id);
  const eligible = await deps.db.listDigestEligible(
    items.map((i) => i.tender_id),
    deps.relevanceThreshold,
    at,
  );
  const position = new Map(items.map((i) => [i.tender_id, i.position]));
  eligible.sort((a, b) => position.get(a.tender.id)! - position.get(b.tender.id)!);
  const generalItems = eligible.map((e) => ({
    tender: e.tender,
    ...itemView(e.tender),
    field: isField(e.classification.category) ? FIELD_LABELS_HE[e.classification.category] : undefined,
    // Pilot: digests never carry LLM summaries (PRO-812 §6).
    summary_he: deps.summariesEnabled ? e.classification.summary_he : null,
  }));
  const attributionsFor = async (tenders: TenderRow[]): Promise<string[]> =>
    Promise.all([...new Set(tenders.map((t) => t.source_id))].map((id) => deps.attributionBySource(id as SourceId)));

  const dateHe = heDate(today);
  const deliveries = statuses.queuedOnly
    ? await deps.db.listDeliveries(digest.id, 'queued')
    : (await deps.db.listDeliveries(digest.id, 'failed')).filter(
        (d) => d.attempts < MAX_SEND_ATTEMPTS,
      );

  const counts: Record<string, number> = { sent: 0, failed: 0, skipped_suppressed: 0 };
  for (const delivery of deliveries) {
    const sub = await deps.db.getSubscriberById(delivery.subscriber_id);
    if (!sub || sub.status !== 'active') {
      await deps.db.markDelivery(digest.id, delivery.subscriber_id, { status: 'skipped_suppressed' });
      counts['skipped_suppressed'] = (counts['skipped_suppressed'] ?? 0) + 1;
      continue;
    }
    const list = await deps.db.getSubscriberDigestItems(digest.id, sub.id);
    const personal = list.some((i) => i.score > 0);
    const onList = new Set(list.map((i) => i.tender.id));
    const views: (DigestItemView & { tender: TenderRow })[] = personal
      ? list
          .filter(({ tender: t }) => !t.submission_deadline || new Date(t.submission_deadline) >= at)
          .map((i) => ({ tender: i.tender, ...itemView(i.tender), match_reasons: i.reasons }))
      : list.length > 0
        ? generalItems.filter((i) => onList.has(i.tender.id))
        : generalItems; // built by a release that did not record general lists
    if (views.length === 0) {
      // Every deadline passed since the build. Never swap in another list.
      await deps.db.markDelivery(digest.id, sub.id, {
        status: 'failed',
        error: 'every tender on the list closed before sending',
        attempts: MAX_SEND_ATTEMPTS,
      });
      counts['expired_list'] = (counts['expired_list'] ?? 0) + 1;
      continue;
    }
    // Re-check suppression at send time (AC-17: race-safe, fail closed).
    const unsubToken = createToken({ sub: sub.id, act: 'unsubscribe', secrets: deps.secrets });
    const prefsToken = createToken({ sub: sub.id, act: 'prefs', secrets: deps.secrets });
    const unsubscribeUrl = `${deps.appBaseUrl}/api/unsubscribe?t=${encodeURIComponent(unsubToken)}`;
    const view = {
      date_he: dateHe,
      items: views,
      attributions: await attributionsFor(views.map((v) => v.tender)),
      // The visible link opens the page: /api/unsubscribe answers POST only.
      unsubscribe_url: `${deps.appBaseUrl}/unsubscribe?t=${encodeURIComponent(unsubToken)}`,
      prefs_url: `${deps.appBaseUrl}/prefs?t=${encodeURIComponent(prefsToken)}`,
      publisher_block: deps.publisherBlock,
      personal,
    };
    try {
      const res = await deps.sender.send({
        to: sub.email,
        subject: digestSubject(views.length, dateHe, personal),
        html: renderDigestHtml(view),
        text: renderDigestText(view),
        headers: digestHeaders({ unsubscribeUrl, unsubscribeMailto: deps.unsubscribeMailto }),
      });
      if (res.sent) {
        await deps.db.markDelivery(digest.id, sub.id, {
          status: 'sent',
          resendMessageId: res.messageId,
          attempts: delivery.attempts + 1,
        });
        counts['sent'] = (counts['sent'] ?? 0) + 1;
      } else {
        await deps.db.markDelivery(digest.id, sub.id, {
          status: 'skipped_suppressed',
          attempts: delivery.attempts + 1,
        });
        counts['skipped_suppressed'] = (counts['skipped_suppressed'] ?? 0) + 1;
      }
    } catch (e) {
      await deps.db.markDelivery(digest.id, sub.id, {
        status: 'failed',
        error: e instanceof Error ? e.message : String(e),
        attempts: delivery.attempts + 1,
      });
      counts['failed'] = (counts['failed'] ?? 0) + 1;
    }
  }
  return { status: (counts['failed'] ?? 0) > 0 ? 'partial' : 'ok', counts };
}

export async function runDigestSend(deps: WorkerDeps): Promise<RunResult | null> {
  return deps.recorder.runOnce('digest', null, () => sendDeliveries(deps, { queuedOnly: true }), 'send');
}

export async function runDigestRetry(deps: WorkerDeps): Promise<RunResult | null> {
  return deps.recorder.runOnce('digest', null, () => sendDeliveries(deps, { failedRetry: true }), 'retry');
}
