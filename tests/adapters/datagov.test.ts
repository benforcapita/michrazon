import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DatagovBeershevaAdapter,
  decodeHtmlEntities,
  normalizeRecord,
  parseIsraeliDate,
} from '@michrazon/adapters';
import { makeCtx, makeMockHttp } from '../helpers/mockHttp';

const FIXTURES = join(__dirname, '../fixtures/datagov');
const DATASET = 'https://data.gov.il/dataset/tenders-beersheva';

const datastoreUrl = (resourceId: string, offset: number, limit = 1000) =>
  `https://data.gov.il/api/3/action/datastore_search?resource_id=${encodeURIComponent(
    resourceId,
  )}&limit=${limit}&offset=${offset}`;

describe('datagov-beersheva adapter', () => {
  it('normalizes datastore_search pages and skips records without an id', async () => {
    const rid = 'abc-123';
    const { http, requested } = makeMockHttp({
      [datastoreUrl(rid, 0)]: { body: readFileSync(join(FIXTURES, 'datastore_page1.json'), 'utf8') },
      [datastoreUrl(rid, 2)]: { body: readFileSync(join(FIXTURES, 'datastore_page2.json'), 'utf8') },
    });
    const adapter = new DatagovBeershevaAdapter({ resourceId: rid, datasetUrl: DATASET });
    const out = [];
    for await (const t of adapter.fetchSince(makeCtx(http), new Date(0))) out.push(t);

    expect(requested).toHaveLength(2);
    expect(out).toHaveLength(2);
    expect(adapter.counts).toEqual({ emitted: 2, skipped: 1 });

    const first = out[0]!;
    expect(first.source_id).toBe('datagov_beersheva');
    expect(first.source_tender_id).toBe('55/2026');
    expect(first.title).toBe('פיתוח מערכת ניהול תשתיות');
    expect(first.publisher).toBe('עיריית באר שבע');
    expect(first.published_at).toBe('2026-01-12');
    // 30/01/2026 12:00 Jerusalem (winter, UTC+2) -> 10:00 UTC
    expect(first.submission_deadline).toBe('2026-01-30T10:00:00.000Z');
    expect(first.open_data_fields).toMatchObject({ 'סטטוס': 'פתוח' });
    expect(first.open_data_fields).not.toHaveProperty('_id');
    // unmapped keys never leak into normalized fields
    expect(first).not.toHaveProperty('סטטוס');
  });

  it('parses a single CSV resource file and rejects document-like urls', async () => {
    const fileUrl = 'https://data.gov.il/dataset/tenders-beersheva/resource/data.csv';
    const { http, requested } = makeMockHttp({
      [fileUrl]: {
        body: readFileSync(join(FIXTURES, 'tenders.csv'), 'utf8'),
        headers: { 'content-type': 'text/csv; charset=utf-8' },
      },
    });
    const adapter = new DatagovBeershevaAdapter({ resourceUrl: fileUrl, datasetUrl: DATASET });
    const out = [];
    for await (const t of adapter.fetchSince(makeCtx(http), new Date(0))) out.push(t);

    expect(requested).toEqual([fileUrl]);
    expect(out).toHaveLength(1);
    expect(adapter.counts).toEqual({ emitted: 1, skipped: 1 }); // .pdf url skipped
    expect(out[0]!.source_tender_id).toBe('57/2026');
    // 28/02/2026 15:30 Jerusalem -> 13:30 UTC
    expect(out[0]!.submission_deadline).toBe('2026-02-28T13:30:00.000Z');
  });

  it('falls back to the dataset URL when a record has no link', () => {
    const outcome = normalizeRecord(
      { 'מספר מכרז': '9/2026', 'שם המכרז': 'בדיקה' },
      { datasetUrl: DATASET },
    );
    expect(outcome.tender?.official_url).toBe(DATASET);
  });
});

// Exact column names and sample values from the live Beersheva CKAN resource
// (data.gov.il resource 6a281768-…, Dec 2026). Before this mapping every live
// record was skipped as missing_title / missing_id.
describe('datagov-beersheva live CKAN columns', () => {
  const liveRecord = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    _id: 1,
    'שם מכרז':
      'הודעת פרסום על כוונת העירייה להכריז על תעצומות, כספק יחיד להפעלת תכנית "פסיעות ראשונות", ולהתקשר עימה בחוזה.',
    'מספר מכרז': "הליך ספק יחיד מס' 93/2026",
    'תאריך אחרון להגשה': '22/12/2026 12:00:00',
    'תאריך עדכון': '09/12/2026 00:00:00',
    'זוכה במכרז': '',
    'קבצים': '...',
    'תשלום מקוון': '',
    URL: 'http://www.beer-sheva.muni.il/City/FreeInfo/Lists/List3/DispForm.aspx?ID=910',
    ...overrides,
  });

  it('maps title, id, deadline, published date and official URL', () => {
    const { tender, skipped } = normalizeRecord(liveRecord(), { datasetUrl: DATASET });
    expect(skipped).toBeUndefined();
    expect(tender).toBeDefined();
    expect(tender!.source_tender_id).toBe("הליך ספק יחיד מס' 93/2026");
    expect(tender!.title).toBe(
      'הודעת פרסום על כוונת העירייה להכריז על תעצומות, כספק יחיד להפעלת תכנית "פסיעות ראשונות", ולהתקשר עימה בחוזה.',
    );
    // 22/12/2026 12:00:00 Jerusalem (winter, UTC+2) -> 10:00 UTC; seconds dropped
    expect(tender!.submission_deadline).toBe('2026-12-22T10:00:00.000Z');
    // no publish-date column: falls back to the last-update date
    expect(tender!.published_at).toBe('2026-12-09');
    expect(tender!.official_url).toBe(
      'http://www.beer-sheva.muni.il/City/FreeInfo/Lists/List3/DispForm.aspx?ID=910',
    );
  });

  it('keeps unmapped columns in open_data_fields without duplicating mapped ones', () => {
    const { tender } = normalizeRecord(liveRecord(), { datasetUrl: DATASET });
    const extra = tender!.open_data_fields ?? {};
    expect(extra).toEqual({ 'קבצים': '...' }); // empty values and _id dropped
    for (const k of ['URL', 'שם מכרז', 'מספר מכרז', 'תאריך אחרון להגשה', 'תאריך עדכון', '_id']) {
      expect(extra).not.toHaveProperty(k);
    }
  });

  it('prefers a real publish date over the last-update fallback', () => {
    const { tender } = normalizeRecord(liveRecord({ 'תאריך פרסום': '01/12/2026' }), {
      datasetUrl: DATASET,
    });
    expect(tender!.published_at).toBe('2026-12-01');
  });

  it('still fails closed on an empty tender number', () => {
    expect(normalizeRecord(liveRecord({ 'מספר מכרז': '' }), { datasetUrl: DATASET })).toEqual({
      skipped: 'missing_id',
    });
    expect(normalizeRecord(liveRecord({ 'מספר מכרז': '   ' }), { datasetUrl: DATASET })).toEqual({
      skipped: 'missing_id',
    });
  });
});

describe('parseIsraeliDate', () => {
  it('accepts DD/MM/YYYY HH:mm:ss and drops the seconds', () => {
    expect(parseIsraeliDate('22/12/2026 12:00:00')).toEqual({
      kind: 'date', year: 2026, month: 12, day: 22, hour: 12, minute: 0,
    });
    expect(parseIsraeliDate('09/12/2026 00:00:00')).toEqual({
      kind: 'date', year: 2026, month: 12, day: 9, hour: 0, minute: 0,
    });
  });

  it('still accepts HH:mm and date-only values', () => {
    expect(parseIsraeliDate('30/01/2026 12:00')).toMatchObject({ day: 30, hour: 12, minute: 0 });
    expect(parseIsraeliDate('05/02/2026')).toEqual({
      kind: 'date', year: 2026, month: 2, day: 5, hour: undefined, minute: undefined,
    });
  });

  it('ignores an out-of-range wall time instead of trusting it', () => {
    expect(parseIsraeliDate('22/12/2026 25:00:00')).toMatchObject({ day: 22, hour: undefined });
  });
});

describe('HTML entities in live CKAN text (first live Beersheva run)', () => {
  const record = (overrides: Record<string, unknown>) => ({
    'מספר מכרז': '37/2026',
    'שם מכרז': 'פיתוח אתר',
    'מפרסם': 'עיריית באר שבע',
    URL: 'https://data.gov.il/dataset/tenders-beersheva/r/37',
    ...overrides,
  });

  it('decodes &#39; in the tender number and title', () => {
    const { tender } = normalizeRecord(
      record({
        'מספר מכרז': 'הליך מס&#39; 37/2026',
        'שם מכרז': 'הליך מס&#39; 37/2026 לפיתוח אתר',
      }),
      { datasetUrl: DATASET },
    );
    expect(tender!.source_tender_id).toBe("הליך מס' 37/2026");
    expect(tender!.title).toBe("הליך מס' 37/2026 לפיתוח אתר");
  });

  it('decodes &quot; and &amp; in title and publisher', () => {
    const { tender } = normalizeRecord(
      record({
        'שם מכרז': 'תכנית &quot;פסיעות ראשונות&quot; - פיתוח &amp; תחזוקה',
        'מפרסם': 'אגף מחשוב &amp; מערכות מידע',
      }),
      { datasetUrl: DATASET },
    );
    expect(tender!.title).toBe('תכנית "פסיעות ראשונות" - פיתוח & תחזוקה');
    expect(tender!.publisher).toBe('אגף מחשוב & מערכות מידע');
  });

  it('decodes numeric, hex and named entities and leaves unknown ones alone', () => {
    expect(decodeHtmlEntities('a&#39;b&#x27;c&apos;d')).toBe("a'b'c'd");
    expect(decodeHtmlEntities('&lt;x&gt; &AMP; y&nbsp;z')).toBe('<x> & y\u00a0z');
    expect(decodeHtmlEntities('&amp;#39;')).toBe('&#39;'); // single pass, no double decode
    expect(decodeHtmlEntities('&copy; &#0; & plain')).toBe('&copy; &#0; & plain');
  });
});
