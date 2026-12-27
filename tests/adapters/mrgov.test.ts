import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DisabledSourceError,
  disallowedPaths,
  FORBIDDEN_MRGOV_KEYS,
  MrGovFacts,
  MrGovListingAdapter,
  petahTikvaSource,
} from '@michrazon/adapters';
import { makeCtx, makeMockHttp } from '../helpers/mockHttp';

const LISTING_HTML = readFileSync(join(__dirname, '../fixtures/mrgov/listing.html'), 'utf8');
const LIVE_SHAPE_HTML = readFileSync(
  join(__dirname, '../fixtures/mrgov/listing.live-shape.html'),
  'utf8',
);
const ROBOTS_URL = 'https://mr.gov.il/robots.txt';
const pageUrl = (p: number) => `https://mr.gov.il/ilgstorefront/he/tenders?page=${p}`;

const adapter = (extra?: ConstructorParameters<typeof MrGovListingAdapter>[0]) =>
  new MrGovListingAdapter({ listingPageUrl: pageUrl, ...extra });

async function collect(a: MrGovListingAdapter, http: Parameters<typeof makeCtx>[0]) {
  const out = [];
  for await (const t of a.fetchSince(makeCtx(http), new Date(0))) out.push(t);
  return out;
}

describe('mrgov-listing adapter (facts-only)', () => {
  it('emits only MrGovFacts fields and skips document/invalid items', async () => {
    const { http, requested } = makeMockHttp({
      [ROBOTS_URL]: { status: 200, body: '<html>homepage redirect</html>' },
      [pageUrl(1)]: { body: LISTING_HTML, headers: { 'content-type': 'text/html' } },
      [pageUrl(2)]: { body: '<html><body></body></html>', headers: { 'content-type': 'text/html' } },
    });
    const out = [];
    for await (const t of adapter().fetchSince(makeCtx(http), new Date(0))) out.push(t);

    expect(requested).toEqual([ROBOTS_URL, pageUrl(1), pageUrl(2)]);
    expect(out).toHaveLength(2);
    const t = out[0]!;
    expect(t.source_id).toBe('mrgov_listing');
    expect(t.source_tender_id).toBe('2026-014');
    expect(t.title).toBe('פיתוח מערכת ניהול פניות תושבים');
    expect(t.publisher).toBe('משרד הכלכלה');
    expect(t.published_at).toBe('2026-01-10');
    // 15/02/2026 13:00 Jerusalem -> 11:00 UTC
    expect(t.submission_deadline).toBe('2026-02-15T11:00:00.000Z');
    expect(t.official_url).toBe('https://mr.gov.il/ilgstorefront/he/p/tender/2026-014');
    // no field beyond the strict contract, and never a forbidden key
    for (const k of Object.keys(t)) {
      expect(FORBIDDEN_MRGOV_KEYS).not.toContain(k);
    }
    expect(MrGovFacts.safeParse(t).success).toBe(true);
    expect(t).not.toHaveProperty('open_data_fields');
  });

  it('stops paginating when a known tender id is reached', async () => {
    const { http, requested } = makeMockHttp({
      [ROBOTS_URL]: { status: 200, body: '' },
      [pageUrl(1)]: { body: LISTING_HTML, headers: { 'content-type': 'text/html' } },
    });
    const out = [];
    for await (const t of adapter({ knownIds: new Set(['2026-015']) }).fetchSince(makeCtx(http), new Date(0)))
      out.push(t);
    expect(out.map((t) => t.source_tender_id)).toEqual(['2026-014']);
    expect(requested).toEqual([ROBOTS_URL, pageUrl(1)]); // page 2 never fetched
  });

  it('fails the run when a real robots.txt disallows the listing path', async () => {
    const { http, requested } = makeMockHttp({
      [ROBOTS_URL]: { body: 'User-agent: *\nDisallow: /ilgstorefront/\n' },
    });
    await expect(collect(adapter(), http)).rejects.toMatchObject({
      name: 'MrGovIngestError',
      reason: 'robots_disallow',
    });
    expect(requested).toEqual([ROBOTS_URL]); // no listing requests
  });

  it('fails closed when robots.txt cannot be fetched at all', async () => {
    // unmocked URL -> the mock http throws, like a network/DNS failure
    const { http, requested } = makeMockHttp({});
    await expect(collect(adapter(), http)).rejects.toMatchObject({ reason: 'robots_unreachable' });
    expect(requested).toEqual([ROBOTS_URL]);
  });

  it('honors a MichrazonBot robots group over the * group', async () => {
    const robots = [
      'User-agent: *',
      'Disallow:',
      '',
      'User-agent: MichrazonBot # us',
      'Disallow: /ilgstorefront/',
    ].join('\r\n');
    const { http, requested } = makeMockHttp({ [ROBOTS_URL]: { body: robots } });
    await expect(collect(adapter(), http)).rejects.toMatchObject({ reason: 'robots_disallow' });
    expect(requested).toEqual([ROBOTS_URL]);
    expect(disallowedPaths(robots)).toEqual(['/ilgstorefront/']);
    expect(disallowedPaths(robots, 'otherbot')).toEqual([]);
  });

  it('fails the run when the first listing page parses to zero items', async () => {
    const { http, requested } = makeMockHttp({
      [ROBOTS_URL]: { body: '<html></html>' },
      [pageUrl(1)]: { body: '<html><body><div class="result-container">x</div></body></html>' },
    });
    await expect(collect(adapter(), http)).rejects.toMatchObject({
      name: 'MrGovIngestError',
      reason: 'empty_first_page',
    });
    expect(requested).toEqual([ROBOTS_URL, pageUrl(1)]); // stops, no page 2
  });

  it('drops RED municipality items without counting them as skipped', async () => {
    const html = LISTING_HTML.replace(
      '<span class="publisher">רשות החדשנות</span>',
      '<span class="publisher">עיריית ת"א-יפו</span>',
    );
    const { http } = makeMockHttp({
      [ROBOTS_URL]: { body: '<html></html>' },
      [pageUrl(1)]: { body: html },
      [pageUrl(2)]: { body: '<html><body></body></html>' },
    });
    const a = adapter();
    const out = await collect(a, http);
    expect(out.map((t) => t.source_tender_id)).toEqual(['2026-014']);
    expect(a.counts).toEqual({ emitted: 1, skipped: 2 }); // PDF link + missing id, as before
  });

  it('starts at the configured first page index (0-based paging)', async () => {
    const { http, requested } = makeMockHttp({
      [ROBOTS_URL]: { body: '<html></html>' },
      [pageUrl(0)]: { body: LISTING_HTML },
      [pageUrl(1)]: { body: '<html><body></body></html>' },
    });
    const out = await collect(adapter({ listingPageUrl: pageUrl, firstPage: 0 }), http);
    expect(out).toHaveLength(2);
    expect(requested).toEqual([ROBOTS_URL, pageUrl(0), pageUrl(1)]);
  });

  it('proceeds when robots.txt redirects away (absent)', async () => {
    // mock returns url === requested url; an HTML robots body counts as absent
    const m2 = makeMockHttp({
      [ROBOTS_URL]: { status: 200, body: '<html></html>' },
      [pageUrl(1)]: { body: LISTING_HTML, headers: { 'content-type': 'text/html' } },
      [pageUrl(2)]: { body: '<html><body></body></html>', headers: { 'content-type': 'text/html' } },
    });
    const out = [];
    for await (const t of adapter().fetchSince(makeCtx(m2.http), new Date(0))) out.push(t);
    expect(out).toHaveLength(2);
    expect(m2.requested).toContain(ROBOTS_URL);
  });

  it('parses live mr.gov.il storefront result-container cards into MrGovFacts', async () => {
    const searchUrl = (p: number) => `https://mr.gov.il/ilgstorefront/he/search/?s=TENDER&page=${p}`;
    const { http } = makeMockHttp({
      [ROBOTS_URL]: { status: 200, body: '<html>homepage redirect</html>' },
      [searchUrl(1)]: { body: LIVE_SHAPE_HTML, headers: { 'content-type': 'text/html; charset=utf-8' } },
      [searchUrl(2)]: { body: '<html><body></body></html>', headers: { 'content-type': 'text/html' } },
    });
    const a = new MrGovListingAdapter({ listingPageUrl: searchUrl, maxPages: 2 });
    const out = await collect(a, http);

    expect(out).toHaveLength(3);
    expect(a.counts).toEqual({ emitted: 3, skipped: 0 });

    expect(out[0]).toEqual({
      source_id: 'mrgov_listing',
      source_tender_id: '4000627050',
      title: 'תיחור לקבלת שירותי תגובה לאירועי סייבר (INCIDENT RESPONSE – IR) ופורנזיקה דיגיטלית (DFIR)',
      publisher: 'משרד החינוך - המינהל לחינוך התיישבותי פנימייתי ועליית הנוער',
      published_at: '2026-12-24',
      // 18/01/2027 12:00 Jerusalem (winter, UTC+2) -> 10:00 UTC
      submission_deadline: '2027-01-18T10:00:00.000Z',
      official_url: 'https://mr.gov.il/ilgstorefront/he/p/4000627050',
    });

    // Multiline <h2> title collapses to single spaces.
    expect(out[1]!.source_tender_id).toBe('4000623133');
    expect(out[1]!.title).toBe('מכרז 018/2026 למתן שירותי פיתוח ותפעול מערכות מידע');
    expect(out[1]!.publisher).toBe('משרד ראש הממשלה - נציבות שירות המדינה');
    expect(out[1]!.published_at).toBe('2026-10-21');
    expect(out[1]!.submission_deadline).toBe('2027-01-18T12:00:00.000Z');

    // Footer links outside .result-container are never parsed as items.
    expect(out[2]!.source_tender_id).toBe('4000625612');
    for (const item of out) {
      expect(MrGovFacts.safeParse(item).success).toBe(true);
      for (const k of Object.keys(item)) {
        expect(FORBIDDEN_MRGOV_KEYS).not.toContain(k);
      }
    }
  });
});

describe('disabled source stubs', () => {
  it('throw DisabledSourceError and are never enabled', () => {
    expect(petahTikvaSource.enabled).toBe(false);
    expect(() => petahTikvaSource.fetchSince()).toThrow(DisabledSourceError);
  });
});
