import { EMPTY_PROFILE, type SubscriberProfile } from '@michrazon/core/match';

export const profiles = {
  electrical: { ...EMPTY_PROFILE, profession: 'חשמלאית מוסמכת', fields: ['electrical_energy'], min_lead_days: 3, about: 'עבודות התקנה ותחזוקת חשמל קבוע במבני ציבור; לא ייעוץ צריכה או הגברה לאירועים', exclude_keywords: ['גפ"מ'] },
  infrastructure: { ...EMPTY_PROFILE, profession: 'תחזוקת תשתיות תקשוב', fields: ['software_it'], keywords: ['חוות השרתים'], looking_for: 'תחזוקת שרתים ורשתות; לא מכירת ציוד או פיתוח תוכנה' },
  education: { ...EMPTY_PROFILE, looking_for: 'הפעלה והדרכה של תוכניות חינוכיות לילדים ונוער, בדגש על חינוך בלתי פורמלי', min_lead_days: 2 },
  people: { ...EMPTY_PROFILE, profession: 'יועצת ארגונית', fields: ['consulting_research'], keywords: ['ייעוץ ארגוני', 'מבנה ארגוני'], about: 'פיתוח ארגוני ואסטרטגיה למעסיקים; לא פנסיה, חשבונאות או מחקר רפואי' },
  freight: { ...EMPTY_PROFILE, profession: 'שירותי הובלה וסבלות', fields: ['transport'], keywords: ['סבלות'], exclude_keywords: ['הסעות', 'פסולת'], about: 'הובלת מטענים וציוד, ללא הובלת נוסעים או פסולת מסוכנת' },
  food: { ...EMPTY_PROFILE, profession: 'קייטרינג לאירועים', fields: ['food'], about: 'בישול והגשת אוכל באירועים; לא אספקת מוצרים או אחסון מזון', exclude_keywords: ['ריענון מלאי', 'רענון מלאי'] },
  building: { ...EMPTY_PROFILE, profession: 'קבלן בינוי ושיפוצים', fields: ['construction'], about: 'ביצוע בינוי ושיפוץ מבני ציבור, לא תכנון הנדסי או בדיקות מעבדה' },
  violin: { ...EMPTY_PROFILE, profession: 'תיקון ושיקום כינורות', keywords: ['כינורות'], looking_for: 'רסטורציה של כלי קשת בלבד' },
} satisfies Record<string, SubscriberProfile>;

export type ProfileId = keyof typeof profiles;
export const holdoutProfiles = new Set<ProfileId>(['infrastructure', 'building']);
