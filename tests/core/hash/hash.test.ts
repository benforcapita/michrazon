import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  changedFields,
  contentHash,
  isDeadlineOnlyChange,
  canonicalOfficialUrl,
  dedupeAcrossSources,
  preferGreen,
  secondaryDedupKey,
  publishedDay,
  tenderContentHash,
} from '@michrazon/core';

describe('canonical hashing (AC-09)', () => {
  it('is stable across key order and whitespace noise', () => {
    const a = tenderContentHash({
      source_id: 'datagov_beersheva',
      source_tender_id: '1',
      title: '  בניית   אתר ',
      publisher: 'עיריית  באר שבע',
      published_at: '2026-11-01',
      official_url: 'https://data.gov.il/x',
    });
    const b = tenderContentHash({
      official_url: 'https://data.gov.il/x',
      published_at: '2026-11-01',
      publisher: 'עיריית באר שבע',
      title: 'בניית אתר',
      source_tender_id: '1',
      source_id: 'datagov_beersheva',
    });
    expect(a).toBe(b);
  });

  it('differs when any allowlisted field changes', () => {
    const base = {
      source_id: 'datagov_beersheva',
      source_tender_id: '1',
      title: 't',
      official_url: 'https://data.gov.il/x',
    };
    expect(tenderContentHash({ ...base, title: 't2' })).not.toBe(tenderContentHash(base));
  });

  it('canonicalJson sorts object keys', () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
    expect(contentHash({ x: { b: 1, a: 2 } })).toBe(contentHash({ x: { a: 2, b: 1 } }));
  });
});

describe('secondary dedup + change classification', () => {
  it('same title+publisher+date gives the same cross-source key', () => {
    const x = secondaryDedupKey({ title: 'מכרז א', publisher: 'משרד', published_at: '2026-11-01' });
    const y = secondaryDedupKey({ title: ' מכרז  א ', publisher: 'משרד', published_at: '2026-11-01' });
    expect(x).toBe(y);
  });

  it('preferGreen picks the data.gov.il instance', () => {
    const dg = { source_id: 'datagov_beersheva', title: 't' };
    const mr = { source_id: 'mrgov_listing', title: 't' };
    expect(preferGreen(mr, dg).source_id).toBe('datagov_beersheva');
    expect(preferGreen(dg, mr).source_id).toBe('datagov_beersheva');
  });

  it('deadline-only change is marked as update; other changes are new classifications', () => {
    const prev = { title: 't', submission_deadline: '2026-12-01T12:00:00+02:00' };
    const same = { title: 't', submission_deadline: '2026-12-01T12:00:00+02:00' };
    const deadlineOnly = { title: 't', submission_deadline: '2026-12-08T12:00:00+02:00' };
    const titleChange = { title: 't2', submission_deadline: '2026-12-01T12:00:00+02:00' };
    expect(changedFields(prev, same)).toEqual([]);
    expect(isDeadlineOnlyChange(prev, deadlineOnly)).toBe(true);
    expect(isDeadlineOnlyChange(prev, titleChange)).toBe(false);
  });
});

describe('dedupeAcrossSources', () => {
  const t = (source_id: string, id: string, extra: Record<string, string | null> = {}) => ({
    source_id,
    id,
    title: 'פיתוח מערכת מידע',
    publisher: 'משרד הכלכלה',
    published_at: null as string | null,
    official_url: `https://mr.gov.il/ilgstorefront/he/p/${id}`,
    ...extra,
  });

  it('keeps one item per official URL, preferring mrgov_listing over apify', () => {
    const apify = t('apify_gov_tenders', '400');
    const mr = t('mrgov_listing', '400', { official_url: 'https://MR.gov.il/ilgstorefront/he/p/400/#x' });
    const other = t('apify_gov_tenders', '401');
    const { kept, dropped } = dedupeAcrossSources([apify, other, mr]);
    expect(kept.map((k) => `${k.source_id}:${k.id}`)).toEqual(['mrgov_listing:400', 'apify_gov_tenders:401']);
    expect(dropped).toEqual([apify]);
  });

  it('matches on title+publisher+published when the URLs differ', () => {
    const mr = t('mrgov_listing', 'a', { published_at: '2026-12-10', official_url: 'https://mr.gov.il/x/a' });
    const apify = t('apify_gov_tenders', 'b', { published_at: '2026-12-10', title: ' פיתוח  מערכת מידע ' });
    const { kept } = dedupeAcrossSources([mr, apify]);
    expect(kept).toEqual([mr]);
  });

  it('never merges two items from the same source, and needs a date for the facts match', () => {
    const a = t('apify_gov_tenders', '1');
    const b = t('apify_gov_tenders', '2');
    expect(dedupeAcrossSources([a, b]).kept).toHaveLength(2);
    const mrNoDate = t('mrgov_listing', 'z', { official_url: 'https://mr.gov.il/x/z' });
    expect(dedupeAcrossSources([a, mrNoDate]).kept).toHaveLength(2);
  });

  it('prefers the green data.gov.il row over both yellow sources', () => {
    const green = t('datagov_beersheva', 'g', { official_url: 'https://mr.gov.il/ilgstorefront/he/p/9' });
    const apify = t('apify_gov_tenders', '9');
    expect(dedupeAcrossSources([apify, green]).kept).toEqual([green]);
  });

  it('canonicalOfficialUrl lowercases the host and drops fragments and trailing slashes', () => {
    expect(canonicalOfficialUrl('https://MR.gov.il/a/b/#top')).toBe('https://mr.gov.il/a/b');
    expect(canonicalOfficialUrl('https://mr.gov.il/a?x=1')).toBe('https://mr.gov.il/a?x=1');
  });

  it('canonicalOfficialUrl treats http/https and a leading www. as the same page', () => {
    const key = 'https://mr.gov.il/ilgstorefront/he/p/1';
    expect(canonicalOfficialUrl('http://mr.gov.il/ilgstorefront/he/p/1')).toBe(key);
    expect(canonicalOfficialUrl('https://www.mr.gov.il/ilgstorefront/he/p/1/')).toBe(key);
    expect(canonicalOfficialUrl('http://WWW.MR.gov.il/ilgstorefront/he/p/1#x')).toBe(key);
    // only a leading www. goes; other subdomains stay distinct
    expect(canonicalOfficialUrl('https://www2.mr.gov.il/p/1')).toBe('https://www2.mr.gov.il/p/1');
  });

  it('dedupes across http/https and www. variants of the same official URL', () => {
    const mr = t('mrgov_listing', '400', { official_url: 'http://www.mr.gov.il/ilgstorefront/he/p/400' });
    const apify = t('apify_gov_tenders', '400');
    const { kept, dropped } = dedupeAcrossSources([apify, mr]);
    expect(kept).toEqual([mr]);
    expect(dropped).toEqual([apify]);
  });

  it('handles published_at as a Date (node-postgres date column) without throwing', () => {
    const d = new Date(2026, 11, 10); // local midnight, as node-postgres builds it
    const mr = { ...t('mrgov_listing', 'a', { official_url: 'https://mr.gov.il/x/a' }), published_at: d };
    const apify = t('apify_gov_tenders', 'b', { published_at: '2026-12-10' });
    expect(() => dedupeAcrossSources([mr, apify])).not.toThrow();
    expect(dedupeAcrossSources([mr, apify]).kept).toEqual([mr]);
    expect(publishedDay(d)).toBe('2026-12-10');
    expect(publishedDay(new Date('nope'))).toBe('');
    expect(publishedDay(undefined)).toBe('');
    expect(publishedDay(20261210)).toBe('');
    const bad = { ...t('mrgov_listing', 'c', { official_url: 'https://mr.gov.il/x/c' }), published_at: new Date('nope') };
    expect(() => dedupeAcrossSources([bad, apify])).not.toThrow();
  });
});
