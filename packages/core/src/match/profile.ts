import type { Field } from './fields.ts';

// What a subscriber tells us about themselves. Every field is used either to
// understand what they do or to filter tenders, so nothing else is collected.
//
// This folder is exported as `@michrazon/core/match` and runs in the browser
// too (the signup page preview): no node imports.

export const BUSINESS_TYPES = ['self_employed', 'small_business', 'company', 'nonprofit'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export const BUSINESS_TYPE_LABELS_HE: Record<BusinessType, string> = {
  self_employed: 'עצמאי או עצמאית',
  small_business: 'עסק קטן',
  company: 'חברה',
  nonprofit: 'עמותה או מלכ"ר',
};

export const PROFILE_LIMITS = {
  profession: 120,
  text: 600,
  listItems: 50,
  listItemLength: 60,
  maxLeadDays: 60,
} as const;

export interface SubscriberProfile {
  /** The subscriber's own words: "קייטרינג", "אדריכלית נוף". */
  profession: string | null;
  business_type: BusinessType | null;
  about: string | null;
  looking_for: string | null;
  fields: Field[];
  keywords: string[];
  exclude_keywords: string[];
  preferred_publishers: string[];
  /** Skip tenders that close sooner than this many days from now. */
  min_lead_days: number;
}

export const EMPTY_PROFILE: SubscriberProfile = {
  profession: null,
  business_type: null,
  about: null,
  looking_for: null,
  fields: [],
  keywords: [],
  exclude_keywords: [],
  preferred_publishers: [],
  min_lead_days: 0,
};

/** False when nothing in the profile can shape a list: the general digest applies. */
export function hasMatchingCriteria(p: SubscriberProfile): boolean {
  return (
    !!p.profession ||
    p.fields.length > 0 ||
    p.keywords.length > 0 ||
    p.exclude_keywords.length > 0 ||
    p.preferred_publishers.length > 0 ||
    p.min_lead_days > 0 ||
    !!p.looking_for ||
    !!p.about
  );
}
