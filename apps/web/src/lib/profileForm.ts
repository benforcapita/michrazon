import {
  BUSINESS_TYPES,
  FIELDS,
  PROFILE_LIMITS,
  type SubscriberProfile,
} from '@michrazon/core/match';

// Reads the profile fields of the signup and preferences forms. Shared by the
// server and by the live preview in the browser, so no node imports here.
// Unknown values are dropped rather than rejected: a bad optional field must
// not block a signup.

const values = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string');

/** "a, b" or repeated fields -> unique trimmed items. */
export function parseList(v: unknown): string[] {
  const items = values(v)
    .flatMap((s) => s.split(/[,;\n]/))
    .map((s) => s.trim().replace(/\s+/g, ' ').slice(0, PROFILE_LIMITS.listItemLength))
    .filter(Boolean);
  return [...new Set(items)].slice(0, PROFILE_LIMITS.listItems);
}

const parseText = (v: unknown, max: number = PROFILE_LIMITS.text): string | null =>
  (typeof v === 'string' ? v.replaceAll('\0', '').trim().slice(0, max) : '') || null;

export function parseProfile(body: Record<string, unknown>): SubscriberProfile {
  const fields = values(body['fields']);
  const leadDays = Number(body['min_lead_days'] ?? 0);
  return {
    profession: parseText(body['profession'], PROFILE_LIMITS.profession),
    business_type: BUSINESS_TYPES.find((b) => b === body['business_type']) ?? null,
    about: parseText(body['about']),
    looking_for: parseText(body['looking_for']),
    fields: FIELDS.filter((f) => fields.includes(f)),
    keywords: parseList(body['keywords']),
    exclude_keywords: parseList(body['exclude_keywords']),
    preferred_publishers: parseList(body['preferred_publishers']),
    min_lead_days: Number.isInteger(leadDays)
      ? Math.min(Math.max(leadDays, 0), PROFILE_LIMITS.maxLeadDays)
      : 0,
  };
}

/** FormData -> the same shape the server adapter produces (repeated names become arrays). */
export function formBody(form: Iterable<[string, FormDataEntryValue]>): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const [k, v] of form) {
    const value = typeof v === 'string' ? v : v.name;
    const prev = body[k];
    body[k] = prev === undefined ? value : Array.isArray(prev) ? [...prev, value] : [prev, value];
  }
  return body;
}
