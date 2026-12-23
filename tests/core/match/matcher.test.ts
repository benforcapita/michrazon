import { describe, expect, it } from 'vitest';
import {
  EMPTY_PROFILE,
  FIELD_TERMS,
  FIELDS,
  fieldsIn,
  isSpecificTerm,
  matchLocally,
  matchTender,
  understandLocally,
  workText,
  type SubscriberProfile,
  type SubscriberUnderstanding,
} from '@michrazon/core/match';

const NOW = new Date('2026-01-18T05:00:00Z');
const profile = (p: Partial<SubscriberProfile>): SubscriberProfile => ({ ...EMPTY_PROFILE, ...p });
const hit = (p: Partial<SubscriberProfile>, title: string, extra = {}) =>
  matchTender(profile(p), understandLocally(profile(p)), { id: 'x', title, ...extra }, NOW);

// Invented titles, one per kind of work.
const BOARD = {
  catering: 'שירותי הסעדה לכנסים',
  renovation: 'שיפוץ כיתות לימוד במשרד החינוך',
  garden: 'גיזום ואחזקת גנים ציבוריים',
  rides: 'הסעות תלמידים',
  guard: 'שירותי שמירה במבני ציבור',
  web: 'הקמת אתר אינטרנט',
  legal: 'ייצוג משפטי בבתי משפט',
  nurse: 'שירותי סיעוד לקשישים',
  architect: 'תכנון אדריכלי למרכז קהילתי',
  course: 'קורסים והשתלמויות לעובדים',
  furniture: 'ריהוט למשרדים',
  electric: 'עבודות חשמל ותאורה',
};
const titlesFor = (p: Partial<SubscriberProfile>) =>
  Object.entries(BOARD)
    .filter(([, title]) => hit(p, title))
    .map(([key]) => key);

describe('every profession gets its own list', () => {
  it.each([
    ['קייטרינג', ['catering']],
    ['קבלן שיפוצים', ['renovation']],
    ['גנן', ['garden']],
    ['חברת הסעות', ['rides']],
    ['שירותי אבטחה', ['guard']],
    ['בניית אתרים', ['web']],
    ['עורכת דין', ['legal']],
    ['אחות סיעודית', ['nurse']],
    ['אדריכלית', ['architect']],
    ['מרצה', ['course']],
    ['חשמלאי מוסמך', ['electric']],
  ])('%s', (profession, expected) => {
    expect(titlesFor({ profession })).toEqual(expected);
  });

  it('a profession outside every field matches by its own words', () => {
    expect(understandLocally(profile({ profession: 'כיול מאזניים' })).fields).toEqual([]);
    expect(hit({ profession: 'כיול מאזניים' }, 'כיול ובדיקת משקלים')?.reasons).toEqual([
      'המקצוע שלכם: כיול מאזניים',
    ]);
    expect(titlesFor({ profession: 'כיול מאזניים' })).toEqual([]);
  });
});

describe('understanding a subscriber locally', () => {
  it('joins picked fields with the profession, and removes contact details', () => {
    const u = understandLocally(
      profile({
        profession: 'קייטרינג',
        fields: ['events_culture'],
        looking_for: 'אירוח לכנסים, dana@x.co.il או 054-1234567',
      }),
    );
    expect(u.fields).toEqual(['events_culture', 'food']);
    expect(u.summary).toContain('אירוח לכנסים');
    expect(u.summary).not.toMatch(/dana|054/);
  });

  it('uses free text when nothing more precise was given, and respects "לא"', () => {
    const u = understandLocally(profile({ looking_for: 'עבודות גינון ברשויות, לא שמירה' }));
    expect(u.fields).toEqual(['gardening_environment']);
  });

  it('generic words are not a profession', () => {
    for (const w of [
      'שירותים',
      'חברה',
      'ניהול פרויקטים לעיריות',
      '2026',
      'מוסמכת',
      'תיקון ושיקום',
      'תשתיות',
      'לאירועים',
    ]) {
      expect(isSpecificTerm(w), w).toBe(false);
    }
    expect(isSpecificTerm('קייטרינג')).toBe(true);
    expect(isSpecificTerm('הפקת אירועים')).toBe(true);
  });

  it('profession qualifiers and generic action nouns do not match unrelated tenders', () => {
    expect(
      hit(
        { profession: 'חשמלאית מוסמכת', fields: ['electrical_energy'] },
        'מעבדה מטרולוגית מוסמכת',
      ),
    ).toBeNull();
    expect(
      hit({ profession: 'תיקון ושיקום כינורות' }, 'שיקום שטחי גינון ועבודות גיזום עצים'),
    ).toBeNull();
    expect(
      hit(
        { profession: 'תחזוקת תשתיות תקשוב', fields: ['software_it'] },
        'תכנון מערכות תשתיות מים',
      ),
    ).toBeNull();
    expect(
      understandLocally(profile({ profession: 'קייטרינג לאירועים', fields: ['food'] })).fields,
    ).toEqual(['food']);
    expect(
      understandLocally(profile({ profession: 'קבלן תשתיות מחשוב', fields: ['software_it'] }))
        .fields,
    ).toEqual(['software_it']);
    expect(hit({ profession: 'קבלן תשתיות' }, BOARD.catering)).toBeNull();
    expect(
      hit(
        { profession: 'קייטרינג לאירועים', fields: ['food'] },
        'מערכת חיישנים לזיהוי אירועים חריגים',
      ),
    ).toBeNull();
  });

  it('every field recognizes its own words', () => {
    for (const f of FIELDS) {
      for (const term of FIELD_TERMS[f]) expect(fieldsIn(workText(term)), term).toContain(f);
    }
  });

  it('names of public bodies and recipient groups are not the work', () => {
    expect(fieldsIn(workText('שירותי ניקיון למשרד הבינוי והשיכון'))).toEqual([
      'cleaning_maintenance',
    ]);
    expect(fieldsIn(workText('כיבוד עבור המוסד לביטוח לאומי'))).toEqual(['food']);
    expect(fieldsIn(workText('הסכם מסגרת לגינון'))).toEqual(['gardening_environment']);
    expect(fieldsIn(workText('שירותי הסעות תלמידים ועובדי הוראה למוסדות חינוך'))).toEqual([
      'transport',
    ]);
    expect(fieldsIn(workText('השתלמות מקצועית לעובדי הוראה'))).toEqual(['education_training']);
    expect(fieldsIn(workText('הפעלת תוכנית חינוכית חוץ בית ספרית'))).toEqual([
      'education_training',
    ]);
    expect(fieldsIn(workText('ניהול ותפעול אירועים עירוניים'))).toEqual(['events_culture']);
  });
});

describe('matching', () => {
  it.each([
    ['ענן', 'מעבר לענן ממשלתי'],
    ['אתר אינטרנט', 'הקמת אתר האינטרנט של הרשות'],
    ['AI', 'פיילוט AI למוקד'],
    ['אבטחת מידע', 'שירותי אבטחת-מידע'],
  ])('keyword "%s" finds "%s"', (keyword, title) => {
    expect(hit({ keywords: [keyword] }, title)).not.toBeNull();
  });

  it.each([
    ['AI', 'maintenance of elevators'],
    ['bi', 'mobile units'],
    ['.*', 'שירותי ניקיון'],
    ['נגר', 'רכש טרקטור ועגלה נגררת'],
  ])('keyword "%s" does not find "%s"', (keyword, title) => {
    expect(hit({ keywords: [keyword] }, title)).toBeNull();
  });

  it('a trusted classifier field counts even when the title has no known word', () => {
    expect(hit({ fields: ['food'] }, 'מכרז 12/2026', { category: 'food' })?.reasons).toEqual([
      'תחום: מזון וקייטרינג',
    ]);
    expect(hit({ fields: ['food'] }, 'מכרז 12/2026', { category: 'guarding' })).toBeNull();
  });

  it('exclusions beat keywords; lead time drops tenders that close too soon', () => {
    expect(hit({ profession: 'גנן', exclude_keywords: ['גיזום'] }, BOARD.garden)).toBeNull();
    const soon = { submission_deadline: '2026-01-21T10:00:00Z' };
    expect(hit({ profession: 'גנן', min_lead_days: 7 }, BOARD.garden, soon)).toBeNull();
    expect(hit({ profession: 'גנן', min_lead_days: 3 }, BOARD.garden, soon)).not.toBeNull();
    expect(hit({ profession: 'גנן', min_lead_days: 7 }, BOARD.garden)).not.toBeNull();
  });

  it('with limits only, every field is welcome', () => {
    expect(titlesFor({ exclude_keywords: ['שמירה'] })).toHaveLength(Object.keys(BOARD).length - 1);
  });

  it('understood terms match, unwanted work does not, and own keywords win over both', () => {
    const u: SubscriberUnderstanding = {
      profession: 'אילוף כלבים',
      summary: null,
      fields: [],
      terms: ['כלבנות'],
      avoid_terms: ['כלביה'],
    };
    const run = (title: string, keywords: string[] = []) =>
      matchTender(profile({ profession: 'מאלפת', keywords }), u, { id: 'x', title }, NOW);
    expect(run('יחידת כלבנות')?.reasons).toEqual(['קרוב למה שאתם עושים: כלבנות']);
    expect(run('כלבנות והפעלת כלביה')).toBeNull();
    expect(run('הפעלת כלביה', ['כלביה'])).not.toBeNull();
  });

  it('a preferred publisher raises a match but never creates one', () => {
    const p = { profession: 'גנן', preferred_publishers: ['משרד הבריאות'] };
    const at = { publisher: 'משרד הבריאות' };
    expect(hit(p, BOARD.garden, at)!.score).toBeGreaterThan(hit(p, BOARD.garden)!.score);
    expect(hit(p, BOARD.guard, at)).toBeNull();
  });

  it('ranks by score and keeps the caller order (newest first) on ties', () => {
    const p = profile({ fields: ['food'], keywords: ['כשר'] });
    const t = (id: string, title: string) => ({ id, title });
    const out = matchLocally(
      p,
      understandLocally(p),
      [t('new', 'הסעדה'), t('old', 'הסעדה'), t('kw', 'מטבח כשר')],
      NOW,
    );
    expect(out.map((m) => m.tender_id)).toEqual(['kw', 'new', 'old']);
  });
});
