import { fieldsIn, hasTerm, workText } from '@michrazon/core';
import type { ClassificationOutcome } from './classifier.ts';
import type { ClassificationInput } from './schema.ts';
import type { TenderClassifier } from './tenderClassifier.ts';

// Keyword-only fallback (PRO-812 §4) for when the primary classifier is
// unreachable. A tender of an unrecognized field is still a tender: it is
// filed under 'other', not dropped. Only notices nobody can bid on are.

const NOT_BIDDABLE = [
  'ביטול מכרז',
  'מכרז מבוטל',
  'תוצאות מכרז',
  'תוצאות המכרז',
  'הודעת זכייה',
  'הודעה על זכייה',
  'הזוכה במכרז',
  'פטור ממכרז',
] as const;

export class KeywordClassifier implements TenderClassifier {
  readonly id = 'keyword';

  classify(input: ClassificationInput): Promise<ClassificationOutcome> {
    const details =
      input.source_tier === 'green' && input.open_data_fields
        ? Object.values(input.open_data_fields).filter((v) => typeof v === 'string')
        : [];
    // The title names the work; open-data text only helps when it does not.
    const title = workText(input.title);
    const field = fieldsIn(title)[0] ?? fieldsIn(workText(details.join(' ')))[0];
    const biddable = !NOT_BIDDABLE.some((t) => hasTerm(title, t));
    return Promise.resolve({
      status: 'ok',
      result: {
        is_relevant: biddable,
        confidence: 0.6,
        category: (biddable && field) || 'other',
        summary_he: null,
        facts_used: ['title'],
        uncertain: false,
      },
      attempts: 1,
      inputTokens: 0,
      outputTokens: 0,
      modelId: this.id,
    });
  }
}
