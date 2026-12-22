// Personal lists end to end on real Postgres: ingest -> build -> send. Mail is
// recorded, Chat is a fake provider, nothing touches the network.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  classificationKey,
  EMPTY_PROFILE,
  type LlmProvider,
  type OutboundEmail,
  type SubscriberProfile,
} from '@michrazon/core';
import { ChatMatcher, ChatUnderstander, KeywordClassifier } from '@michrazon/llm';
import { SuppressionAwareSender } from '@michrazon/mail';
import { MemoryAlertSink, RunRecorder } from '@michrazon/ops';
import { startTestDb, type TestDb } from '@michrazon/db/testing';
import type { WorkerDeps } from '../../apps/worker/src/deps';
import { runClassify } from '../../apps/worker/src/tasks/classify';
import { runDigestBuild, runDigestSend } from '../../apps/worker/src/tasks/digest';
import { silentLogger } from '../helpers/mockHttp';

const DAY1 = new Date('2026-01-18T05:00:00Z');
const DAY2 = new Date('2026-01-19T05:00:00Z');
let t: TestDb;
let sent: OutboundEmail[];

beforeAll(async () => {
  t = await startTestDb();
}, 120_000);
afterAll(async () => {
  await t.stop();
});
beforeEach(async () => {
  sent = [];
  await t.pool.query(
    'truncate subscribers, tenders, digests, pipeline_runs restart identity cascade',
  );
});

function deps(now: Date, over: Partial<WorkerDeps> = {}): WorkerDeps {
  return {
    db: t.db,
    http: {
      get: async () => {
        throw new Error('no network');
      },
    },
    adapters: {},
    classifier: new KeywordClassifier(),
    sender: new SuppressionAwareSender({
      transport: {
        send: async (e) => {
          sent.push(e);
          return { messageId: `m${sent.length}` };
        },
      },
      isSuppressed: async () => false,
    }),
    recorder: new RunRecorder({
      db: t.db,
      alerts: new MemoryAlertSink(),
      log: silentLogger,
      now: () => now,
    }),
    secrets: { k1: 's' },
    appBaseUrl: 'https://michrazon.example',
    unsubscribeMailto: 'u@example.com',
    publisherBlock: 'מכרזון',
    attributionBySource: async (id) => `attribution:${id}`,
    llmDailyBudgetTokens: 100_000,
    relevanceThreshold: 0.55,
    summariesEnabled: false,
    log: silentLogger,
    now: () => now,
    ...over,
  };
}

async function subscriber(email: string, p: Partial<SubscriberProfile> | null): Promise<string> {
  const s = await t.db.createPendingSubscriber({ email });
  await t.db.confirmSubscriber(s.id);
  if (p) await t.db.saveSubscriberProfile(s.id, { ...EMPTY_PROFILE, ...p });
  return s.id;
}

async function tender(
  id: string,
  title: string,
  over: { published_at?: string | null; submission_deadline?: string | null } = {},
) {
  const { tender: row } = await t.db.upsertTender({
    source_id: 'mrgov_listing',
    source_tender_id: id,
    title,
    publisher: 'משרד',
    published_at: '2026-01-15',
    submission_deadline: '2026-02-20T10:00:00Z',
    official_url: `https://mr.gov.il/p/${id}`,
    content_hash: `h-${id}`,
    ...over,
  });
  return row;
}

const mailTo = (email: string) => sent.filter((m) => m.to === email);

function fakeChat(reply: (tenders: { id: string; title: string }[]) => object[] | Error) {
  const seen: string[][] = [];
  const provider: LlmProvider = {
    id: 'fake',
    async complete(req) {
      const { tenders } = JSON.parse(req.user) as { tenders: { id: string; title: string }[] };
      seen.push(tenders.map((x) => x.title));
      const out = reply(tenders);
      if (out instanceof Error) throw out;
      return {
        text: JSON.stringify({ matches: out }),
        inputTokens: 50,
        outputTokens: 10,
        modelId: 'fake',
      };
    },
  };
  return { chatMatcher: new ChatMatcher(provider, 'fake'), seen };
}

describe('personal lists (local matcher)', () => {
  it('gives each subscriber their own list, and no email when nothing fits', async () => {
    await tender('reno', 'שיפוץ מבני ציבור');
    await tender('web', 'הקמת פורטל תושבים');
    await subscriber('reno@x.com', { profession: 'שיפוצים' });
    await subscriber('web@x.com', { keywords: ['פורטל'] });
    await subscriber('none@x.com', { keywords: ['blockchain'] });

    const build = await runDigestBuild(deps(DAY1));
    expect(build).toMatchObject({
      status: 'ok',
      counts: { personal: 2, personal_empty: 1, queued: 2, chat_tokens: 0 },
    });
    await runDigestSend(deps(DAY1));

    expect(sent).toHaveLength(2);
    const [mail] = mailTo('reno@x.com');
    expect(mail!.text).toContain('שיפוץ מבני');
    expect(mail!.text).not.toContain('פורטל');
    expect(mail!.text).toContain('המקצוע שלכם: שיפוצים');
    expect(mail!.text).toContain('attribution:mrgov_listing');
    expect(mailTo('web@x.com')[0]!.text).toContain('פורטל תושבים');
  });

  it('the visible unsubscribe link opens the page; the header keeps the one-click endpoint', async () => {
    await tender('web', 'הקמת פורטל');
    await subscriber('a@x.com', { keywords: ['פורטל'] });
    await runDigestBuild(deps(DAY1));
    await runDigestSend(deps(DAY1));
    expect(sent[0]!.html).toContain('https://michrazon.example/unsubscribe?t=');
    expect(sent[0]!.html).not.toContain('/api/unsubscribe');
    expect(sent[0]!.headers['List-Unsubscribe']).toContain('/api/unsubscribe?t=');
  });

  it('never repeats a sent tender, and offers an unsent one again', async () => {
    await tender('a', 'פורטל ראשון');
    await subscriber('a@x.com', { keywords: ['פורטל'] });
    await runDigestBuild(deps(DAY1));
    // DAY1 was built but never sent, so the tender is still owed.
    await runDigestBuild(deps(DAY2));
    await runDigestSend(deps(DAY2));
    expect(sent).toHaveLength(1);

    await tender('b', 'פורטל שני');
    const day3 = new Date('2026-01-20T05:00:00Z');
    await runDigestBuild(deps(day3));
    await runDigestSend(deps(day3));
    expect(sent).toHaveLength(2);
    expect(sent[1]!.text).toContain('פורטל שני');
    expect(sent[1]!.text).not.toContain('פורטל ראשון');
  });

  it('skips closed and stale undated tenders, and puts the newest first', async () => {
    await tender('old', 'פורטל ותיק', { published_at: '2026-01-02' });
    await tender('new', 'פורטל חדש', { published_at: '2026-01-17' });
    await tender('closed', 'פורטל סגור', { submission_deadline: '2026-01-10T10:00:00Z' });
    await tender('stale', 'פורטל נשכח', { published_at: '2025-06-01', submission_deadline: null });
    const open = await t.db.listOpenTenders(DAY1, 10);
    expect(open.map((o) => o.tender.source_tender_id)).toEqual(['new', 'old']);
    await subscriber('a@x.com', { keywords: ['פורטל'] });
    await runDigestBuild(deps(DAY1));
    await runDigestSend(deps(DAY1));
    expect(sent[0]!.text.indexOf('פורטל חדש')).toBeLessThan(sent[0]!.text.indexOf('פורטל ותיק'));
  });

  it('does not fall back to the general list when a personal list expires before sending', async () => {
    await tender('web', 'הקמת פורטל', { submission_deadline: '2026-01-18T05:10:00Z' });
    await subscriber('a@x.com', { keywords: ['פורטל'] });
    await runDigestBuild(deps(DAY1));
    const res = await runDigestSend(deps(new Date('2026-01-18T05:30:00Z')));
    expect(res?.counts).toMatchObject({ sent: 0, expired_list: 1 });
    expect(sent).toHaveLength(0);
  });
});

describe('personal lists (Chat, faked)', () => {
  it('Chat decides, and each tender is asked about only once', async () => {
    await tender('a', 'מערכת לניהול תורים');
    await tender('b', 'פורטל שלא מתאים');
    await subscriber('a@x.com', { keywords: ['פורטל'] });
    const { chatMatcher, seen } = fakeChat((ts) =>
      ts
        .filter((x) => x.title.includes('תורים'))
        .map((x) => ({ id: x.id, score: 0.9, reason_he: 'מתאים לניסיון' })),
    );
    const build = await runDigestBuild(deps(DAY1, { chatMatcher }));
    expect(build).toMatchObject({
      status: 'ok',
      counts: { chat_evaluated: 2, chat_tokens: 60, local_fallback: 0 },
    });
    await runDigestSend(deps(DAY1));
    expect(sent[0]!.text).toContain('ניהול תורים');
    expect(sent[0]!.text).toContain('מתאים לניסיון');
    expect(sent[0]!.text).not.toContain('שלא מתאים');

    await tender('c', 'מכרז חדש');
    await runDigestBuild(deps(DAY2, { chatMatcher }));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(['מכרז חדש']);
  });

  it('asks again after the profile changes', async () => {
    await tender('a', 'מערכת');
    const id = await subscriber('a@x.com', { keywords: ['פורטל'] });
    const { chatMatcher, seen } = fakeChat(() => []);
    await runDigestBuild(deps(DAY1, { chatMatcher }));
    await t.db.saveSubscriberProfile(id, { ...EMPTY_PROFILE, keywords: ['מערכת'] });
    await runDigestBuild(deps(DAY2, { chatMatcher }));
    expect(seen).toHaveLength(2);
  });

  it('falls back to local matching when Chat fails or the budget is short', async () => {
    await tender('a', 'הקמת פורטל');
    await subscriber('a@x.com', { keywords: ['פורטל'] });
    const failing = fakeChat(() => new Error('chat down'));
    const r1 = await runDigestBuild(deps(DAY1, { chatMatcher: failing.chatMatcher }));
    expect(r1).toMatchObject({ status: 'partial', counts: { personal: 1, local_fallback: 1 } });
    expect(r1?.error).toContain('chat down');

    const unused = fakeChat(() => []);
    const r2 = await runDigestBuild(
      deps(DAY2, { chatMatcher: unused.chatMatcher, llmDailyBudgetTokens: 100 }),
    );
    expect(r2).toMatchObject({ status: 'partial', counts: { personal: 1 } });
    expect(unused.seen).toHaveLength(0);
  });

  it('exclusions hold even if Chat would disagree: the tender is never shown to it', async () => {
    await tender('a', 'פורטל וחומרה');
    await subscriber('a@x.com', { keywords: ['פורטל'], exclude_keywords: ['חומרה'] });
    const { chatMatcher, seen } = fakeChat((ts) =>
      ts.map((x) => ({ id: x.id, score: 1, reason_he: 'כן' })),
    );
    await runDigestBuild(deps(DAY1, { chatMatcher }));
    expect(seen).toHaveLength(0);
  });
});

describe('understanding step (Chat, faked)', () => {
  function fakeUnderstander(reply: () => object | Error) {
    const seen: string[] = [];
    const provider: LlmProvider = {
      id: 'fake',
      async complete(req) {
        seen.push(req.user);
        const out = reply();
        if (out instanceof Error) throw out;
        return { text: JSON.stringify(out), inputTokens: 40, outputTokens: 10, modelId: 'fake' };
      },
    };
    return { chatUnderstander: new ChatUnderstander(provider, 'fake'), seen };
  }
  const DOG_TRAINER = {
    profession: 'אילוף כלבים',
    summary: 'מאלפת כלבים לגופים ציבוריים',
    fields: [],
    terms: ['כלבנות', 'אילוף'],
    avoid_terms: [],
  };

  it('finds tenders by what Chat understood, and asks once until the profile changes', async () => {
    await tender('dog', 'הקמת יחידת כלבנות');
    await tender('web', 'הקמת פורטל');
    const id = await subscriber('dog@x.com', {
      profession: 'מאלפת',
      about: 'dog@x.com 050-1234567',
    });
    const { chatUnderstander, seen } = fakeUnderstander(() => DOG_TRAINER);

    const r1 = await runDigestBuild(deps(DAY1, { chatUnderstander }));
    expect(r1).toMatchObject({
      status: 'ok',
      counts: { personal: 1, chat_understood: 1, chat_tokens: 50 },
    });
    expect(seen[0]).not.toMatch(/dog@x|050|כלבנות|פורטל/); // no contacts, no tenders
    await runDigestSend(deps(DAY1));
    expect(sent[0]!.text).toContain('יחידת כלבנות');
    expect(sent[0]!.text).toContain('קרוב למה שאתם עושים: כלבנות');
    expect(sent[0]!.text).not.toContain('פורטל');

    await runDigestBuild(deps(DAY2, { chatUnderstander }));
    expect(seen).toHaveLength(1);
    await t.db.saveSubscriberProfile(id, { ...EMPTY_PROFILE, profession: 'וטרינרית' });
    await runDigestBuild(deps(new Date('2026-01-20T05:00:00Z'), { chatUnderstander }));
    expect(seen).toHaveLength(2);
  });

  it('reads the profile locally when Chat fails or the budget is short', async () => {
    await tender('food', 'שירותי קייטרינג');
    const id = await subscriber('a@x.com', { profession: 'קייטרינג' });
    const down = fakeUnderstander(() => new Error('chat down'));
    const r1 = await runDigestBuild(deps(DAY1, { chatUnderstander: down.chatUnderstander }));
    expect(r1).toMatchObject({ status: 'partial', counts: { personal: 1, local_fallback: 1 } });
    expect(await t.db.getUnderstanding(id)).toBeNull(); // a failure is never stored

    const unused = fakeUnderstander(() => DOG_TRAINER);
    const r2 = await runDigestBuild(
      deps(DAY2, { chatUnderstander: unused.chatUnderstander, llmDailyBudgetTokens: 100 }),
    );
    expect(r2).toMatchObject({ status: 'partial', counts: { personal: 1 } });
    expect(unused.seen).toHaveLength(0);
  });

  it('is never called for a subscriber without a profile', async () => {
    await tender('food', 'שירותי קייטרינג');
    await subscriber('a@x.com', null);
    const { chatUnderstander, seen } = fakeUnderstander(() => DOG_TRAINER);
    await runDigestBuild(deps(DAY1, { chatUnderstander }));
    expect(seen).toHaveLength(0);
  });
});

describe('general list', () => {
  it('covers every field newest first, and leaves out notices nobody can bid on', async () => {
    await tender('garden', 'גינון בפארק העירוני', { published_at: '2026-01-10' });
    await tender('food', 'שירותי קייטרינג', { published_at: '2026-01-16' });
    await tender('odd', 'מכרז פומבי 12', { published_at: '2026-01-12' });
    await tender('gone', 'ביטול מכרז לניקיון', { published_at: '2026-01-17' });
    await subscriber('a@x.com', null);
    await runClassify(deps(DAY1));
    const build = await runDigestBuild(deps(DAY1));
    expect(build).toMatchObject({ counts: { items: 3, queued: 1, personal: 0 } });
    await runDigestSend(deps(DAY1));
    const { text, subject } = sent[0]!;
    expect(subject).toContain('3 מכרזים חדשים');
    const order = ['קייטרינג', 'פומבי 12', 'גינון'].map((w) => text.indexOf(w));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).toContain('תחום: מזון וקייטרינג');
    expect(text).toContain('זו הרשימה הכללית');
    expect(text).toContain('/prefs?t=');
    expect(text).not.toContain('ביטול');
  });

  /** One morning; `seen` is when ingest first saw the tenders added for it. */
  async function morning(now: Date, titles: string[] = []) {
    for (const title of titles) {
      const row = await tender(title, title, { published_at: now.toISOString().slice(0, 10) });
      const seen = new Date(now.getTime() - 100 * 60_000); // 05:20, before the 07:00 build
      await t.pool.query('update tenders set first_seen_at = $2 where id = $1', [row.id, seen]);
    }
    const before = sent.length;
    await runClassify(deps(now));
    const build = await runDigestBuild(deps(now));
    await runDigestSend(deps(now));
    const listed = (m: OutboundEmail) => [...m.text.matchAll(/^\d+\) (.*)$/gm)].map((x) => x[1]);
    return { build, mails: sent.slice(before).map((m) => ({ to: m.to, titles: listed(m) })) };
  }
  const DAY3 = new Date('2026-01-20T05:00:00Z');

  it('never repeats a tender on the next mornings', async () => {
    await subscriber('a@x.com', null);
    const day1 = await morning(DAY1, ['קייטרינג א', 'גינון א']);
    expect(day1.mails).toEqual([
      { to: 'a@x.com', titles: expect.arrayContaining(['קייטרינג א', 'גינון א']) },
    ]);
    expect((await morning(DAY2, ['שיפוץ ב'])).mails).toEqual([
      { to: 'a@x.com', titles: ['שיפוץ ב'] },
    ]);
    const quiet = await morning(DAY3);
    expect(quiet.mails).toEqual([]);
    expect(quiet.build).toMatchObject({ status: 'ok', counts: { queued: 0, general_empty: 1 } });
  });

  it('a subscriber whose email failed still gets that tender the next morning', async () => {
    await subscriber('ok@x.com', null);
    const id = await subscriber('failed@x.com', null);
    await morning(DAY1, ['קייטרינג א']);
    await t.pool.query("update digest_deliveries set status = 'failed' where subscriber_id = $1", [
      id,
    ]);
    const { mails } = await morning(DAY2, ['שיפוץ ב']);
    expect(mails.find((m) => m.to === 'ok@x.com')!.titles).toEqual(['שיפוץ ב']);
    expect(mails.find((m) => m.to === 'failed@x.com')!.titles).toEqual(['שיפוץ ב', 'קייטרינג א']);
  });

  it('a tender that arrives again from another source is not repeated', async () => {
    await subscriber('a@x.com', null);
    await morning(DAY1, ['קייטרינג א']);
    await t.db.upsertTender({
      source_id: 'apify_gov_tenders',
      source_tender_id: '999',
      title: 'קייטרינג, נוסח אחר',
      official_url: 'https://mr.gov.il/p/קייטרינג א',
      submission_deadline: '2026-02-20T10:00:00Z',
      content_hash: 'h-999',
    });
    expect((await morning(DAY2)).mails).toEqual([]);
  });

  it('sends at most 30, and the rest the next morning', async () => {
    await subscriber('a@x.com', null);
    const titles = Array.from({ length: 32 }, (_, i) => `גינון ${i}`);
    const first = (await morning(DAY1, titles)).mails[0]!.titles;
    const second = (await morning(DAY2)).mails[0]!.titles;
    expect([first.length, second.length]).toEqual([30, 2]);
    expect(new Set([...first, ...second]).size).toBe(32);
  });

  it('does not repeat what the previous release sent before the upgrade', async () => {
    await subscriber('a@x.com', null);
    await morning(DAY1, ['קייטרינג א']);
    await t.pool.query('delete from subscriber_digest_items'); // it only wrote digest_items
    expect((await morning(DAY2, ['שיפוץ ב'])).mails).toEqual([
      { to: 'a@x.com', titles: ['שיפוץ ב'] },
    ]);
  });

  it('sends a digest that the previous release built that morning', async () => {
    await subscriber('a@x.com', null);
    await tender('a', 'קייטרינג');
    await runClassify(deps(DAY1));
    await runDigestBuild(deps(DAY1));
    await t.pool.query('delete from subscriber_digest_items');
    await runDigestSend(deps(DAY1));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain('קייטרינג');
  });
});

/** A verdict of the software-only release (prompt v1). */
const row = (tender_id: string, over: object) => ({
  tender_id,
  input_hash: 'h-a',
  model_id: 'old',
  prompt_version: 'v1',
  is_relevant: false,
  confidence: 0.9,
  category: 'other_not_relevant',
  summary_he: null,
  facts_used: ['title'],
  uncertain: false,
  status: 'ok' as const,
  input_tokens: 0,
  output_tokens: 0,
  ...over,
});

describe('moving from the software-only classifier', () => {
  it('an old "not relevant" verdict is ignored, and kept beside the new one', async () => {
    const a = await tender('a', 'שירותי קייטרינג');
    await t.db.insertClassification(row(a.id, {}));
    await subscriber('p@x.com', { profession: 'קייטרינג' });
    expect(await runDigestBuild(deps(DAY1))).toMatchObject({ counts: { personal: 1 } });

    expect(await runClassify(deps(DAY1))).toMatchObject({ counts: { classified: 1 } });
    const eligible = await t.db.listDigestEligible([a.id], 0.55, DAY1);
    expect(eligible).toHaveLength(1);
    expect(eligible[0]!.classification).toMatchObject({ prompt_version: 'v2', category: 'food' });
  });

  it('a tender that needed review can be classified again', async () => {
    const a = await tender('a', 'שירותי קייטרינג');
    await t.db.insertClassification(
      row(a.id, {
        input_hash: classificationKey('h-a'),
        prompt_version: 'v2',
        status: 'needs_review',
      }),
    );
    expect(await runClassify(deps(DAY1))).toMatchObject({
      status: 'ok',
      counts: { classified: 1 },
    });
  });
});

describe('rolling back to the software-only release', () => {
  // The two queries that release (506b034) runs, verbatim.
  const OLD_UNCLASSIFIED = `select t.source_tender_id from tenders t
    where t.retired_at is null and (t.submission_deadline is null or t.submission_deadline >= $1)
      and not exists (
        select 1 from tender_classifications c
        where c.tender_id = t.id and c.input_hash = t.content_hash and c.status = 'ok')`;
  const OLD_ELIGIBLE = `select t.id as tender_id, t.source_tender_id, c.id as classification_id, c.prompt_version
    from tenders t
    join tender_classifications c on c.tender_id = t.id and c.input_hash = t.content_hash
    where c.status = 'ok' and c.is_relevant and not c.uncertain and c.confidence >= 0.55
      and (t.submission_deadline is null or t.submission_deadline >= $1)`;

  it('it finds its own verdicts untouched and can build a digest', async () => {
    const soft = await tender('a', 'פיתוח תוכנה');
    const food = await tender('b', 'שירותי קייטרינג');
    await t.db.insertClassification(row(soft.id, { is_relevant: true, category: 'software_dev' }));
    await t.db.insertClassification(row(food.id, { input_hash: 'h-b' }));
    await tender('c', 'גינון'); // first seen after the upgrade
    expect(await runClassify(deps(DAY1))).toMatchObject({ counts: { classified: 3 } });

    const eligible = await t.pool.query(OLD_ELIGIBLE, [DAY1]);
    expect(eligible.rows).toMatchObject([{ source_tender_id: 'a', prompt_version: 'v1' }]);
    const digest = await t.db.createDigest('2026-01-19');
    for (const [position, e] of eligible.rows.entries()) {
      await t.pool.query(
        'insert into digest_items(digest_id, tender_id, classification_id, position) values ($1,$2,$3,$4)',
        [digest.id, e.tender_id, e.classification_id, position],
      );
    }
    const todo = await t.pool.query(OLD_UNCLASSIFIED, [DAY1]);
    expect(todo.rows).toEqual([{ source_tender_id: 'c' }]);
  });
});

describe('subscriber data', () => {
  it('deleting a subscriber deletes the profile, verdicts and lists', async () => {
    await tender('a', 'פורטל');
    const id = await subscriber('a@x.com', { keywords: ['פורטל'] });
    await runDigestBuild(
      deps(
        DAY1,
        fakeChat((ts) => ts.map((x) => ({ id: x.id, score: 1, reason_he: 'כן' }))),
      ),
    );
    await t.db.saveUnderstanding(id, {
      profile_hash: 'x',
      source: 'fake',
      profession: null,
      summary: null,
      fields: [],
      terms: [],
      avoid_terms: [],
    });
    await t.pool.query('delete from subscribers where id = $1', [id]);
    for (const table of [
      'subscriber_profiles',
      'subscriber_understandings',
      'subscriber_matches',
      'subscriber_digest_items',
    ]) {
      expect((await t.pool.query(`select 1 from ${table}`)).rowCount, table).toBe(0);
    }
  });
});
