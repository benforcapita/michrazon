import { FIELD_TERMS, FIELDS, type Field } from './fields.ts';

// Hebrew-aware word matching. No node imports: also runs in the browser.

const FINAL_LETTERS: Record<string, string> = { ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' };

/** Lowercase, no niqqud, final letters folded, everything but letters/digits/+# to spaces. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u0591-\u05C7]/g, '')
    .replace(/["'׳״`]/g, '')
    .replace(/[ךםןףץ]/g, (c) => FINAL_LETTERS[c]!)
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();
}

const patterns = new Map<string, RegExp | null>();

/**
 * Whole-word for Latin terms ("ai" is not in "maintenance"). A Hebrew term may
 * carry attached prefixes (ב/ל/ה/ו/מ/ש/כ), a definite article between words
 * and, from three letters up, a suffix ("ענן" finds "בענן" and "עננית").
 */
function termPattern(term: string): RegExp | null {
  const cached = patterns.get(term);
  if (cached !== undefined) return cached;
  const words = normalizeForMatch(term).split(' ').filter(Boolean);
  let re: RegExp | null = null;
  if (words.length > 0) {
    const isHebrew = (w: string) => /[\u05D0-\u05EA]/.test(w);
    const escaped = words.map((w) => w.replace(/[+#]/g, '\\$&'));
    const last = words.at(-1)!;
    const prefix = isHebrew(words[0]!) ? '[והבלמשכ]{0,3}' : '';
    const suffix = isHebrew(last) && last.length >= 3 ? '' : '(?= |$)';
    re = new RegExp(`(?:^| )${prefix}${escaped.join(' ה?')}${suffix}`, 'u');
  }
  if (patterns.size > 5000) patterns.clear();
  patterns.set(term, re);
  return re;
}

/** `text` must already be normalized. */
export const hasTerm = (text: string, term: string): boolean =>
  termPattern(term)?.test(text) ?? false;

const words = (s: string): string[] => normalizeForMatch(s).split(' ').filter(Boolean);

/** Words that appear in tenders of every field, so alone they say nothing. */
const GENERIC = new Set(
  words(
    `שירות שירותי שירותים אספקה אספקת ביצוע עבודה עבודות הקמה הקמת הפעלה הפעלת תחזוקה תחזוקת ניהול פיתוח
     מכרז מכרזים פומבי הצעות מחיר פרויקט פרויקטים מתן קבלת עבור מערכת מערכות ציבורי ציבוריים ציבור
     חברה חברת עסק עסקי בעל בעלת בעלים קבלן קבלנית סטודיו משרד משרדי צוות מקצועי מומחה מומחית תחום בתחום
     אנחנו אני שלנו שלי עושים עושה עובדים עובד מחפשים מחפש מחפשת רוצים רוצה מעוניינים בעיקר גדול גדולים
     קטן קטנים קטנה בינוני רשות רשויות רשויות עירייה עיריות ממשלה ממשלתי ממשלתיים ישראל ארץ אזור צפון דרום מרכז
     שנים ניסיון לקוחות כולל the and for with services service company`,
  ),
);

/** False for a term that would match almost any tender. */
export function isSpecificTerm(term: string): boolean {
  const w = words(term).map((x) => x.replace(/^[ולב](?=.{4})/, ''));
  return w.some((x) => x.length >= 2 && !GENERIC.has(x)) && !w.every((x) => /^\d+$/.test(x));
}

/** Drop what the subscriber says they do not want ("לא ניקיון", "בלי חומרה"). */
const withoutNegations = (s: string): string =>
  s.replace(/(^|[\s,.;(])(?:לא|בלי|ללא|חוץ מ\S*|למעט)\s[^,.;\n]*/g, '$1');

/** Distinct specific words, with a plural ending removed when enough is left ("שיפוצים" -> "שיפוצ"). */
export function specificWords(s: string, minLength: number): string[] {
  return [
    ...new Set(
      words(withoutNegations(s))
        .map((w) => (w.length > 5 && !GENERIC.has(w) ? w.replace(/^ו/, '') : w))
        .filter((w) => w.length >= minLength && isSpecificTerm(w))
        .map((w) => w.replace(/^(.{4,})(?:ימ|ות)$/, '$1')),
    ),
  ];
}

// Names of public bodies, and "הסכם מסגרת", that contain a word of some field.
const NOT_THE_WORK =
  /(^| )[ולבשמה]{0,2}(?:משרד ה\S+(?: וה\S+)?|ביטוח לאומי|חברת החשמל|מערך הדיגיטל|מסגרת)(?= |$)/g;

/**
 * Tender text that describes the work. A ministry's name is not the work:
 * cleaning "למשרד החינוך" is not an education tender.
 */
export const workText = (title: string, details?: string | null): string =>
  normalizeForMatch(`${title} ${details ?? ''}`).replace(NOT_THE_WORK, '$1');

/** Fields whose words appear in text already normalized with `workText`. */
export const fieldsIn = (text: string): Field[] =>
  FIELDS.filter((f) => FIELD_TERMS[f].some((t) => hasTerm(text, t)));

/** Fields named in a subscriber's own words. */
export const fieldsInOwnWords = (s: string): Field[] => fieldsIn(workText(withoutNegations(s)));
