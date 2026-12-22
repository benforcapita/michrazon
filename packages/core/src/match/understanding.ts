import type { Field } from './fields.ts';
import { BUSINESS_TYPE_LABELS_HE, type SubscriberProfile } from './profile.ts';
import { fieldsInOwnWords, specificWords } from './text.ts';

// The understanding step: what does this subscriber do, and what do they want
// to see? It runs before matching and does not look at any tender. The local
// version below is free; packages/llm has the optional Chat version. Matching
// reads the result and never the subscriber's raw free text.

export interface SubscriberUnderstanding {
  /** What they do, in a few words. */
  profession: string | null;
  /** What they do and want to see. No contact details. */
  summary: string | null;
  fields: Field[];
  /** Words a tender for them would use, beyond their own keywords. */
  terms: string[];
  /** Work they said they do not want. */
  avoid_terms: string[];
}

/** An understanding produced by Chat, stored until the profile changes. */
export interface StoredUnderstanding extends SubscriberUnderstanding {
  /** understandingHash of the profile it was made from. */
  profile_hash: string;
  /** Which understander and model made it. */
  source: string;
}

/** Strip contact details people type into free text. */
export function redactContacts(s: string): string {
  return s
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[הוסר]')
    .replace(/(?:https?:\/\/|www\.)\S+/gi, '[הוסר]')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '[הוסר]');
}

/** The only profile facts used for understanding, and all that Chat may see. */
export function understandingInput(p: SubscriberProfile) {
  return {
    profession: p.profession && redactContacts(p.profession),
    business_type: p.business_type && BUSINESS_TYPE_LABELS_HE[p.business_type],
    about: p.about && redactContacts(p.about),
    looking_for: p.looking_for && redactContacts(p.looking_for),
    fields: p.fields,
    keywords: p.keywords.map(redactContacts),
    exclude_keywords: p.exclude_keywords.map(redactContacts),
  };
}

export function understandLocally(p: SubscriberProfile): SubscriberUnderstanding {
  const input = understandingInput(p);
  const fields = [...new Set([...p.fields, ...fieldsInOwnWords(p.profession ?? '')])];
  const terms = specificWords(p.profession ?? '', 3);
  // Free text is noisy, so it decides only when nothing more precise was given.
  if (fields.length === 0 && terms.length === 0) {
    for (const text of [p.looking_for, p.about]) {
      if (!text || fields.length > 0) continue;
      fields.push(...fieldsInOwnWords(text));
    }
    if (fields.length === 0 && p.keywords.length === 0) {
      terms.push(...specificWords(input.looking_for ?? input.about ?? '', 4));
    }
  }
  return {
    profession: input.profession,
    summary: [input.looking_for, input.about].filter(Boolean).join('. ') || null,
    fields,
    terms: terms.slice(0, 20),
    avoid_terms: [],
  };
}
