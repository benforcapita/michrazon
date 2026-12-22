import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { classificationKey, dedupeAcrossSources, PROMPT_VERSION, type SourceId } from '@michrazon/core';
import {
  fieldsIn, matchLocally, passesHardFilters, understandLocally, workText,
  type MatchableTender,
} from '@michrazon/core/match';
import { MAX_PERSONAL_ITEMS, OPEN_TENDER_POOL, PersonalListBuilder, withoutSent } from '../../apps/worker/src/tasks/personalList';
import type { WorkerDeps } from '../../apps/worker/src/deps';
import { makeFakeDb } from '../../tests/helpers/fakeDb';
import { silentLogger } from '../../tests/helpers/mockHttp';
import listingFixture from './listings.json';
import { LABELS, metricNames, score, value, type Judgment, type Label, type Mode } from './metrics';
import { profiles, holdoutProfiles, type ProfileId } from './profiles';

interface Listing {
  id: string;
  source_id: SourceId;
  title: string;
  publisher: string;
  published_at: string;
  submission_deadline: string | null;
  official_url: string;
  batch: string;
  biddable: boolean;
}
const listings = listingFixture as Listing[];
const profileIds = Object.keys(profiles) as ProfileId[];
const allowedFlags = ['expired', 'short-lead', 'stale-undated', 'duplicate', 'previously-sent', 'excluded'];
const keys = (profile: ProfileId, id: string) => `${profile}/${id}`;

function loadJudgments() {
  const rows = readFileSync(new URL('./labels.tsv', import.meta.url), 'utf8').trimEnd().split(/\r?\n/);
  const header = ['profile', 'listing', 'biddable', 'constraints', 'label_1', 'reason_1', 'unsure', 'label_2', 'reason_2'];
  expect(rows.shift()?.split('\t')).toEqual(header);
  const pairs = new Map<string, Judgment & { flags: string[]; unsure: boolean }>();
  const board = new Map(listings.map((l) => [l.id, l]));
  for (const row of rows) {
    const cells = row.split('\t');
    const [p, id, bid, flags, a, whyA, unsure, b, whyB] = cells;
    if (!p || !id || !profileIds.includes(p as ProfileId) || !board.has(id) || cells.length > 9) {
      throw new Error(`Unknown or malformed pair: ${row}`);
    }
    const key = keys(p as ProfileId, id);
    expect(pairs.has(key), key).toBe(false);
    expect(bid, key).toBe(String(board.get(id)!.biddable));
    expect(['', 'no', 'yes'], key).toContain(unsure ?? '');
    for (const [label, reason] of [[a, whyA], [b, whyB]]) {
      expect(!label || LABELS.includes(label as Label), key).toBe(true);
      expect(Boolean(label), key).toBe(Boolean(reason?.trim()));
    }
    const rules = flags?.split(';').filter(Boolean) ?? [];
    for (const flag of rules) expect(allowedFlags, key).toContain(flag);
    pairs.set(key, { label: (b || a || null) as Label | null, eligible: bid === 'true' && rules.length === 0, flags: rules, unsure: unsure === 'yes' && !b });
  }
  expect(pairs.size).toBe(profileIds.length * listings.length);
  return pairs;
}

type Board = { name: string; at: string; listings: Listing[]; profiles: ProfileId[] };
const november = '2026-11-18T05:00:00Z';
const december = '2026-12-23T05:00:00Z';
const boards: Board[] = [
  { name: 'nov-replay', at: november, listings: listings.filter((l) => l.batch === 'nov-dev'), profiles: profileIds },
  { name: 'dec-replay', at: december, listings: listings.filter((l) => l.batch !== 'nov-dev'), profiles: profileIds },
  { name: 'holdout', at: december, listings: listings.filter((l) => l.batch === 'dec-holdout'), profiles: profileIds.filter((id) => holdoutProfiles.has(id)) },
];
const variants = ['local', 'newest', 'field'] as const;
type Variant = (typeof variants)[number];
type Measures = ReturnType<typeof score>;
type Cases = { profile: ProfileId; variant: Variant; metrics: Measures }[];

async function replay(board: Board, pairs: ReturnType<typeof loadJudgments>) {
  const now = new Date(board.at);
  const { db } = makeFakeDb({ now: () => now });
  for (const l of [...board.listings].sort((a, b) => a.published_at.localeCompare(b.published_at) || a.id.localeCompare(b.id))) {
    expect(l.published_at <= board.at.slice(0, 10), l.id).toBe(true);
    const { tender } = await db.upsertTender({ ...l, source_tender_id: l.id, content_hash: l.id });
    if (!l.biddable) {
      await db.insertClassification({
        tender_id: tender.id, input_hash: classificationKey(l.id), model_id: 'eval-fixture', prompt_version: PROMPT_VERSION,
        is_relevant: false, confidence: 1, category: 'other', summary_he: null, facts_used: [],
        uncertain: false, status: 'ok', input_tokens: 0, output_tokens: 0,
      });
    }
    for (const profile of board.profiles) {
      if (!pairs.get(keys(profile, l.id))?.flags.includes('previously-sent')) continue;
      const digest = await db.createDigest('2026-12-22');
      await db.replaceSubscriberDigestItems(digest.id, profile, [{ tender_id: tender.id, score: 1, reasons: [] }]);
      await db.queueDelivery(digest.id, profile);
      await db.markDelivery(digest.id, profile, { status: 'sent' });
    }
  }
  const offline = () => { throw new Error('External dependency is unavailable in offline replay'); };
  const deps: WorkerDeps = {
    db, adapters: {}, now: () => now, log: silentLogger,
    get http() { return offline(); },
    get classifier() { return offline(); },
    get sender() { return offline(); },
    get recorder() { return offline(); },
    secrets: {}, appBaseUrl: '', unsubscribeMailto: '', publisherBlock: '',
    attributionBySource: async () => offline(),
    llmDailyBudgetTokens: 0, relevanceThreshold: 0, summariesEnabled: false,
  };
  const builder = await PersonalListBuilder.create(deps, now, board.at.slice(0, 10));
  const open = await db.listOpenTenders(now, OPEN_TENDER_POOL);
  const available = dedupeAcrossSources(open
    .filter(({ classification }) => !classification || classification.is_relevant || classification.uncertain)
    .map(({ tender }) => ({ ...tender, tender }))).kept;

  return Promise.all(board.profiles.map(async (id) => {
    const profile = profiles[id];
    const understanding = understandLocally(profile);
    const candidates: MatchableTender[] = (await withoutSent(db, id, available))
      .map(({ tender: t }) => ({ ...t, id: t.source_tender_id }))
      .filter((t) => passesHardFilters(profile, t, now));
    const sourceIds = new Map(open.map(({ tender }) => [tender.id, tender.source_tender_id]));
    const local = (await builder.build(id, profile)).map((match) => ({ ...match, tender_id: sourceIds.get(match.tender_id)! }));
    expect(local).toEqual(matchLocally(profile, understanding, candidates, now).slice(0, MAX_PERSONAL_ITEMS));
    const fieldOnly = candidates
      .filter((t) => fieldsIn(workText(t.title, t.details)).some((f) => understanding.fields.includes(f)));
    const ranked = {
      local,
      newest: candidates.slice(0, MAX_PERSONAL_ITEMS).map((t) => ({ tender_id: t.id })),
      field: fieldOnly.slice(0, MAX_PERSONAL_ITEMS).map((t) => ({ tender_id: t.id })),
    };
    const judgments = new Map(board.listings.map((l) => [l.id, pairs.get(keys(id, l.id))!]));
    return { profile: id, board: board.name, judgments, ranked };
  }));
}

function summarize(cases: Cases) {
  return variants.flatMap((variant) => {
    const byProfile = new Map<ProfileId, Measures[]>();
    for (const c of cases.filter((c) => c.variant === variant)) {
      const casesForProfile = byProfile.get(c.profile) ?? [];
      casesForProfile.push(c.metrics);
      byProfile.set(c.profile, casesForProfile);
    }
    const rows = [...byProfile].map(([profile, measures]) => {
      const totals = Object.fromEntries(metricNames.map((m) => [m, {
        numerator: measures.reduce((n, x) => n + x[m].numerator, 0),
        denominator: measures.reduce((n, x) => n + x[m].denominator, 0),
      }])) as Record<(typeof metricNames)[number], Measures['p5']>;
      const fmt = (n: number) => Number(n.toFixed(2));
      return {
        variant, profile,
        ratios: metricNames.map((m) => value(totals[m])),
        ...Object.fromEntries(metricNames.map((m) => [m, totals[m].denominator
          ? `${fmt(totals[m].numerator)}/${fmt(totals[m].denominator)}` : 'n/a'])),
        shown: measures.reduce((n, m) => n + m.shown, 0),
        unjudged: measures.reduce((n, m) => n + m.unjudged, 0),
        violations: measures.reduce((n, m) => n + m.violations, 0),
      };
    });
    const macro = Object.fromEntries(metricNames.map((name, i) => {
      const known = rows.flatMap((r) => r.ratios[i] == null ? [] : [r.ratios[i]]);
      return [name, known.length ? `${(100 * known.reduce((a, b) => a + b, 0) / known.length).toFixed(1)}% (n=${known.length})` : 'n/a'];
    }));
    return [...rows.map(({ ratios: _ratios, ...row }) => row), {
      variant, profile: 'macro', ...macro,
      shown: rows.reduce((n, r) => n + r.shown, 0),
      unjudged: rows.reduce((n, r) => n + r.unjudged, 0),
      violations: rows.reduce((n, r) => n + r.violations, 0),
    }];
  });
}

it('replays the frozen local match-quality benchmark', async () => {
  const pairs = loadJudgments();
  const labeled = [...pairs.values()].filter((p) => p.label !== null).length;
  const unsure = [...pairs.values()].filter((p) => p.unsure).length;
  console.log(labeled ? `Labeled pairs: ${labeled}/${pairs.size}; flagged for review: ${unsure}` : 'Unlabeled: relevance scores unavailable.');
  const replayed = (await Promise.all(boards.map((board) => replay(board, pairs)))).flat();
  if (process.env['MATCH_EVAL_RANKINGS'] === '1') {
    console.log(JSON.stringify(replayed.map(({ profile, board, ranked }) => ({ profile, board, ranked })), null, 2));
  }
  for (const board of ['all', 'holdout'] as const) {
    for (const mode of ['strict', 'include-maybe'] as const satisfies readonly Mode[]) {
      const cases = replayed.filter((r) => board === 'all' ? r.board !== 'holdout' : r.board === 'holdout').flatMap((r) =>
        variants.map((variant) => ({
          profile: r.profile, variant, metrics: score(r.ranked[variant].map((t) => t.tender_id), r.judgments, mode),
        })),
      );
      if (labeled) {
        console.log(`${board} / ${mode}`);
        console.table(summarize(cases));
      }
    }
  }
  const violations = replayed.flatMap(({ board, profile, ranked, judgments }) =>
    variants.flatMap((variant) => ranked[variant].flatMap(({ tender_id }, i, list) => {
      const judgment = judgments.get(tender_id);
      const repeat = list.findIndex((t) => t.tender_id === tender_id) !== i;
      return !judgment?.eligible || repeat ? [{
        board, profile, variant, tender_id, repeat, flags: judgment?.flags, biddability: judgment?.eligible === false && judgment.flags.length === 0,
      }] : [];
    })),
  );
  expect(violations).toEqual([]);
});
