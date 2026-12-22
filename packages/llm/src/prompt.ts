import { FIELD_LABELS_HE, FIELDS } from '@michrazon/core';
import type { ClassificationInput } from './schema.ts';

// Prompt v2: names the field of work of any tender (v1 judged relevance to
// software vendors). The version is stamped on tender_classifications rows, and
// open tenders classified under an older version are classified again.
export const PROMPT_VERSION = 'v2';

export const SYSTEM_PROMPT = [
  'אתה מסווג מכרזים ציבוריים בישראל לפי תחום העבודה, עבור עסקים מכל מקצוע.',
  'קיבלת אך ורק את העובדות שבקלט. אל תניח דבר מעבר להן. אל תמציא מספרים, תאריכים, סכומים או תנאים.',
  'is_relevant=true אם זו הזמנה פתוחה לספקים להגיש הצעה, בכל תחום. is_relevant=false רק להודעה שאי אפשר להגיש לה הצעה: ביטול, תוצאות, זכייה או פטור ממכרז.',
  'אם העובדות אינן מספיקות כדי לקבוע זאת, החזר uncertain=true.',
  'כתוב summary_he בעברית פשוטה, משפט אחד או שניים, עד 280 תווים, בלי שיווק ובלי הבטחות.',
  'החזר JSON בלבד התואם לסכמה. ללא טקסט נוסף.',
  `category הוא תחום העבודה העיקרי: ${FIELDS.map((f) => `${f} = ${FIELD_LABELS_HE[f]}`).join('; ')}; other = תחום אחר או לא ברור.`,
].join('\n');

/** Short correction message appended for the single retry (LLD §8.4.1). */
export const RETRY_HINT =
  'התשובה הקודמת לא עברה אימות סכמה או בדיקת עובדות. החזר JSON תקין בלבד, בלי שדות נוספים, ובלי מידע שלא הופיע בקלט.';

/**
 * Build the user message: a JSON object of facts only. For yellow sources
 * open_data_fields is dropped — a typed safeguard against leaking page text.
 */
export function buildUserPrompt(input: ClassificationInput): string {
  const facts: Record<string, unknown> = {
    source_tier: input.source_tier,
    title: input.title,
  };
  if (input.publisher) facts['publisher'] = input.publisher;
  if (input.published_at) facts['published_at'] = input.published_at;
  if (input.submission_deadline) facts['submission_deadline'] = input.submission_deadline;
  if (input.source_tier === 'green' && input.open_data_fields) {
    facts['open_data_fields'] = input.open_data_fields;
  }
  return JSON.stringify(facts);
}
