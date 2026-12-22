import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  APIFY_GOV_TENDERS_ACTOR,
  ApifyActorClient,
  ApifyError,
  ApifyGovTenderFacts,
  ApifyGovTendersAdapter,
  DEFAULT_APIFY_MAX_RESULTS,
  FORBIDDEN_MRGOV_KEYS,
  apifyGovTendersInput,
  normalizeApifyRecord,
  parseApifyDate,
  type ApifyFetch,
  type ApifyFetchResponse,
} from '@michrazon/adapters';
import { loadConfig } from '@michrazon/core';
import { buildApifyGovTendersAdapter } from '../../apps/worker/src/apifySource';
import { makeCtx } from '../helpers/mockHttp';

const ITEMS = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/apify/gov_tenders_items.synthetic.json'), 'utf8'),
) as unknown[];
const LIVE_SHAPE = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/apify/gov_tenders_items.live-shape.json'), 'utf8'),
) as unknown[];
const NOW = new Date('2026-12-21T10:00:00Z');
const TOKEN = 'fake-apify-token-for-tests-only';
const noHttp = {
  get: async () => {
    throw new Error('adapter must not use GuardedHttp');
  },
};

const jsonRes = (status: number, body: unknown, ct = 'application/json'): ApifyFetchResponse => ({
  status,
  headers: { get: (n) => (n.toLowerCase() === 'content-type' ? ct : null) },
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

function recordingFetch(res: ApifyFetchResponse | (() => Promise<ApifyFetchResponse>)) {
  const calls: { url: string; init: Parameters<ApifyFetch>[1] }[] = [];
  const fetchImpl: ApifyFetch = async (url, init) => {
    calls.push({ url, init });
    return typeof res === 'function' ? res() : res;
  };
  return { fetchImpl, calls };
}

const runnerOf = (items: unknown[]) => {
  const inputs: Record<string, unknown>[] = [];
  return {
    inputs,
    runner: {
      runSyncGetItems: async (input: Record<string, unknown>) => {
        inputs.push(input);
        return items;
      },
    },
  };
};

async function collect(a: ApifyGovTendersAdapter) {
  const out = [];
  for await (const t of a.fetchSince(makeCtx(noHttp, NOW), new Date(0))) out.push(t);
  return out;
}

describe('ApifyActorClient', () => {
  it('POSTs the input to run-sync-get-dataset-items with a Bearer token, never in the URL', async () => {
    const { fetchImpl, calls } = recordingFetch(jsonRes(201, ITEMS));
    const client = new ApifyActorClient({
      token: TOKEN,
      actorId: APIFY_GOV_TENDERS_ACTOR,
      fetchImpl,
    });
    const input = apifyGovTendersInput(50, new Date('2026-12-21T05:20:00Z'));
    const items = await client.runSyncGetItems(input);

    expect(items).toHaveLength(ITEMS.length);
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(
      'https://api.apify.com/v2/acts/nathanmyers~israel-gov-tenders-api/run-sync-get-dataset-items?format=json&clean=true&timeout=240',
    );
    expect(url).not.toContain(TOKEN);
    expect(init.method).toBe('POST');
    expect(init.headers['authorization']).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(init.body)).toEqual({
      query: '',
      tenderTypes: ['office', 'central'],
      includeExemptions: false,
      activeOnly: true,
      onlyNew: false,
      publishedSince: '2026-11-21',
      maxResults: 50,
    });
  });

  it.each([
    [400, 'bad_input'],
    [401, 'auth'],
    [402, 'payment'],
    [403, 'auth'],
    [404, 'not_found'],
    [408, 'timeout'],
    [429, 'rate_limited'],
    [500, 'server'],
    [503, 'server'],
  ] as const)('maps HTTP %i to %s without leaking the token', async (status, kind) => {
    const body = { error: { type: 'some-error-type', message: `token ${TOKEN} is wrong` } };
    const { fetchImpl } = recordingFetch(jsonRes(status, body));
    const client = new ApifyActorClient({
      token: TOKEN,
      actorId: APIFY_GOV_TENDERS_ACTOR,
      fetchImpl,
    });
    const err = await client.runSyncGetItems({}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApifyError);
    expect((err as ApifyError).kind).toBe(kind);
    expect((err as ApifyError).status).toBe(status);
    expect((err as ApifyError).message).toContain('(some-error-type)');
    expect((err as ApifyError).message).not.toContain(TOKEN);
  });

  it('rejects non-JSON, non-array and oversized bodies', async () => {
    const mk = (res: ApifyFetchResponse, maxBytes?: number) =>
      new ApifyActorClient({
        token: TOKEN,
        actorId: APIFY_GOV_TENDERS_ACTOR,
        fetchImpl: recordingFetch(res).fetchImpl,
        maxBytes,
      });
    await expect(
      mk(jsonRes(200, '<html>oops</html>', 'text/html')).runSyncGetItems({}),
    ).rejects.toMatchObject({ kind: 'bad_response' });
    await expect(mk(jsonRes(200, 'not json')).runSyncGetItems({})).rejects.toMatchObject({
      kind: 'bad_response',
    });
    await expect(mk(jsonRes(200, { items: [] })).runSyncGetItems({})).rejects.toMatchObject({
      kind: 'bad_response',
    });
    await expect(mk(jsonRes(200, ITEMS), 100).runSyncGetItems({})).rejects.toMatchObject({
      kind: 'bad_response',
    });
  });

  it('maps network failures and client timeouts', async () => {
    const boom = (name: string) => async () => {
      const e = new Error('x');
      e.name = name;
      throw e;
    };
    const mk = (f: () => Promise<ApifyFetchResponse>) =>
      new ApifyActorClient({
        token: TOKEN,
        actorId: APIFY_GOV_TENDERS_ACTOR,
        fetchImpl: recordingFetch(f).fetchImpl,
      });
    await expect(mk(boom('TypeError')).runSyncGetItems({})).rejects.toMatchObject({
      kind: 'network',
    });
    await expect(mk(boom('TimeoutError')).runSyncGetItems({})).rejects.toMatchObject({
      kind: 'timeout',
    });
  });

  it('refuses to build without a token or with a malformed actor id', () => {
    const { fetchImpl } = recordingFetch(jsonRes(200, []));
    expect(
      () => new ApifyActorClient({ token: '', actorId: APIFY_GOV_TENDERS_ACTOR, fetchImpl }),
    ).toThrow(/APIFY_TOKEN/);
    expect(() => new ApifyActorClient({ token: TOKEN, actorId: '../../evil', fetchImpl })).toThrow(
      /actor id/,
    );
  });
});

describe('apify-gov-tenders adapter (facts-only)', () => {
  it('maps, deduplicates and filters the synthetic fixture', async () => {
    const { runner, inputs } = runnerOf(ITEMS);
    const a = new ApifyGovTendersAdapter({ runner, maxResults: 10 });
    const out = await collect(a);

    expect(inputs).toEqual([apifyGovTendersInput(10, NOW)]);
    expect(out.map((t) => t.source_tender_id)).toEqual(['4000700101', '4000700102', '4000700103']);
    expect(a.counts).toEqual({ emitted: 3, skipped: 1 }); // the attachment-link record
    expect(a.excluded).toEqual({ exemption: 1, expired: 1, excluded_publisher: 0, duplicate: 1 });

    const [first, second] = out;
    expect(first).toEqual({
      source_id: 'apify_gov_tenders',
      source_tender_id: '4000700101',
      title: 'פיתוח ותחזוקת מערכת מידע לניהול פניות ציבור',
      publisher: 'משרד הכלכלה והתעשייה',
      published_at: '2026-12-10',
      // 2027-01-20 12:00 Jerusalem (winter, +2) -> 10:00 UTC
      submission_deadline: '2027-01-20T10:00:00.000Z',
      official_url: 'https://mr.gov.il/ilgstorefront/he/p/4000700101',
    });
    // entities decoded, <br> becomes a space
    expect(second!.title).toBe('שירותי ענן ואבטחת מידע & ניטור למשרדי הממשלה');
    expect(second!.published_at).toBe('2026-12-15');
    expect(second!.submission_deadline).toBe('2027-02-05T11:00:00.000Z');

    for (const t of out) {
      expect(ApifyGovTenderFacts.safeParse(t).success).toBe(true);
      for (const k of Object.keys(t)) expect(FORBIDDEN_MRGOV_KEYS).not.toContain(k);
      for (const k of [
        'volume',
        'contractVolume',
        'awardees',
        'regulation',
        'currency',
        'open_data_fields',
      ]) {
        expect(t).not.toHaveProperty(k);
      }
    }
  });

  it('fails the run when Apify returns no records', async () => {
    const a = new ApifyGovTendersAdapter({ runner: runnerOf([]).runner });
    await expect(collect(a)).rejects.toMatchObject({
      name: 'ApifyIngestError',
      reason: 'empty_result',
    });
  });

  it('fails the run when every record is an exemption, expired or a duplicate', async () => {
    const onlyExcluded = ITEMS.filter((r) => {
      const rec = r as { tenderType: string; publicationId: number };
      return rec.tenderType === 'exemptions' || rec.publicationId === 4000700104;
    });
    const a = new ApifyGovTendersAdapter({ runner: runnerOf(onlyExcluded).runner });
    await expect(collect(a)).rejects.toMatchObject({ reason: 'nothing_usable' });
  });

  it('lets Apify errors fail the run', async () => {
    const a = new ApifyGovTendersAdapter({
      runner: {
        runSyncGetItems: async () => {
          throw new ApifyError('payment', 'Apify returned HTTP 402', 402);
        },
      },
    });
    await expect(collect(a)).rejects.toMatchObject({ kind: 'payment' });
  });
});

describe('apify-gov-tenders adapter: verified live record shape', () => {
  it('maps the live-shape fixture exactly and keeps listing facts only', async () => {
    const { runner } = runnerOf(LIVE_SHAPE);
    const a = new ApifyGovTendersAdapter({ runner });
    const out = await collect(a);

    expect(out).toEqual([
      {
        source_id: 'apify_gov_tenders',
        source_tender_id: '4000800001',
        title: 'מכרז לדוגמה: שירותי פיתוח תוכנה',
        publisher: 'משרד לדוגמה א',
        published_at: '2026-12-14',
        // claimDate 2027-01-20T12:00:00 Israel winter time (+02:00) -> 10:00 UTC
        submission_deadline: '2027-01-20T10:00:00.000Z',
        official_url: 'https://mr.gov.il/ilgstorefront/he/p/4000800001',
      },
      {
        source_id: 'apify_gov_tenders',
        source_tender_id: '4000800002',
        title: 'מכרז לדוגמה: אספקת ציוד מחשוב',
        publisher: 'משרד לדוגמה ב',
        published_at: '2026-12-16',
        // claimDate 2027-04-15T12:00:00 Israel summer time (+03:00) -> 09:00 UTC
        submission_deadline: '2027-04-15T09:00:00.000Z',
        official_url: 'https://mr.gov.il/ilgstorefront/he/p/4000800002',
      },
    ]);
    // bare "תל-אביב-יפו" publisher is the RED municipality; the 4th is past its claimDate
    expect(a.excluded).toEqual({ exemption: 0, expired: 1, excluded_publisher: 1, duplicate: 0 });
    expect(a.counts).toEqual({ emitted: 2, skipped: 0 });

    for (const t of out) {
      expect(ApifyGovTenderFacts.safeParse(t).success).toBe(true);
      for (const k of [
        'description',
        'volume',
        'awardees',
        'status',
        'decision',
        'subjects',
        'lastUpdateDate',
        'tenderId',
        'tenderType',
        'open_data_fields',
      ]) {
        expect(t).not.toHaveProperty(k);
      }
      expect(JSON.stringify(t)).not.toContain('placeholder');
    }
  });
});

describe('normalizeApifyRecord', () => {
  const base = {
    publicationId: 1,
    tenderType: 'office',
    pageTitle: 'כותרת',
    sourceUrl: 'https://mr.gov.il/ilgstorefront/he/p/1',
  };
  it('skips records without a title, id or an official mr.gov.il page', () => {
    expect(normalizeApifyRecord({ ...base, pageTitle: '' }, NOW).skipped).toBe('missing_title');
    expect(normalizeApifyRecord({ ...base, publicationId: undefined }, NOW).skipped).toBe(
      'missing_id',
    );
    expect(normalizeApifyRecord({ ...base, sourceUrl: 'http://mr.gov.il/x/1' }, NOW).skipped).toBe(
      'bad_url',
    );
    expect(
      normalizeApifyRecord({ ...base, sourceUrl: 'https://evil.example/mr.gov.il' }, NOW).skipped,
    ).toBe('bad_url');
    expect(
      normalizeApifyRecord({ ...base, sourceUrl: 'https://mr.gov.il/a/b.pdf' }, NOW).skipped,
    ).toBe('bad_url');
    expect(normalizeApifyRecord('nope', NOW).skipped).toBe('not_object');
  });
  it('skips unparseable dates instead of guessing', () => {
    expect(normalizeApifyRecord({ ...base, claimDate: 'next week' }, NOW).skipped).toBe(
      'bad_dates',
    );
  });
  it.each([
    'עיריית תל אביב-יפו',
    'עיריית תל-אביב-יפו',
    'עיריית ת"א',
    'עיריית ת״א-יפו',
    'עיריית ירושלים',
    'עירית ירושלים',
    'Tel Aviv-Yafo Municipality',
    'Jerusalem Municipality',
    'Municipality of Jerusalem',
  ])('excludes the RED municipality publisher %s', (publisher) => {
    expect(normalizeApifyRecord({ ...base, publisher }, NOW).excluded).toBe('excluded_publisher');
  });
  it('excludes a RED municipality named only in the title', () => {
    const rec = { ...base, pageTitle: 'עיריית ירושלים - שירותי ענן' };
    expect(normalizeApifyRecord(rec, NOW).excluded).toBe('excluded_publisher');
  });
  it.each(['תל-אביב-יפו', ' תל אביב-יפו ', 'תל אביב יפו', 'Tel Aviv-Yafo'])(
    'excludes the bare Tel Aviv-Yafo publisher %s',
    (publisher) => {
      expect(normalizeApifyRecord({ ...base, publisher }, NOW).excluded).toBe('excluded_publisher');
    },
  );
  it.each([
    'עיריית חיפה',
    'משרד ירושלים ומורשת',
    'משרד הבריאות',
    'אוניברסיטת תל אביב',
    'משרד הפנים - מחוז תל אביב',
    'תל אביב',
    'בת ים',
    'נמל תל אביב-יפו',
  ])('keeps %s', (publisher) => {
    expect(normalizeApifyRecord({ ...base, publisher }, NOW).item?.publisher).toBe(publisher);
  });
  it('falls back to type:tenderId when there is no publication id', () => {
    expect(
      normalizeApifyRecord({ ...base, publicationId: undefined, tenderId: '4-2026' }, NOW).item
        ?.source_tender_id,
    ).toBe('office:4-2026');
  });
  it('parses ISO, ISO-with-offset and Israeli dates', () => {
    expect(parseApifyDate('2027-01-05')).toEqual({ date: '2027-01-05', hasTime: false });
    expect(parseApifyDate('2027-01-05T09:30:00Z')?.instant?.toISOString()).toBe(
      '2027-01-05T09:30:00.000Z',
    );
    expect(parseApifyDate('05/01/2027 13:00')?.instant?.toISOString()).toBe(
      '2027-01-05T11:00:00.000Z',
    );
    expect(parseApifyDate('2027-13-01')).toBeNull();
  });
});

describe('Apify config + factory', () => {
  it('returns no adapter when APIFY_TOKEN is unset (off by default)', () => {
    expect(buildApifyGovTendersAdapter(loadConfig({}))).toBeNull();
  });
  it('builds one when a token is present, without touching the network', () => {
    const { fetchImpl, calls } = recordingFetch(jsonRes(200, []));
    const a = buildApifyGovTendersAdapter(loadConfig({ APIFY_TOKEN: TOKEN }), fetchImpl);
    expect(a?.id).toBe('apify_gov_tenders');
    expect(calls).toHaveLength(0);
  });
  it('a daily run at the default size fits the free plan (1,250 records a month)', () => {
    expect(DEFAULT_APIFY_MAX_RESULTS * 31).toBeLessThanOrEqual(1250);
  });
  it('asks for recent open notices only', () => {
    expect(apifyGovTendersInput(DEFAULT_APIFY_MAX_RESULTS, new Date('2026-12-21T05:20:00Z'))).toEqual({
      query: '',
      tenderTypes: ['office', 'central'],
      includeExemptions: false,
      activeOnly: true,
      onlyNew: false,
      publishedSince: '2026-11-21',
      maxResults: 40,
    });
  });
  it('validates APIFY_TENDERS_MAX_RESULTS', () => {
    expect(loadConfig({ APIFY_TENDERS_MAX_RESULTS: '25' }).apifyTendersMaxResults).toBe(25);
    expect(() => loadConfig({ APIFY_TENDERS_MAX_RESULTS: '0' })).toThrow();
    expect(() => loadConfig({ APIFY_TENDERS_MAX_RESULTS: 'many' })).toThrow();
  });
});
