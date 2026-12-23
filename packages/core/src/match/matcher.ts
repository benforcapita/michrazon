import { FIELD_LABELS_HE } from './fields.ts';
import type { SubscriberProfile } from './profile.ts';
import { fieldsIn, hasTerm, normalizeForMatch, specificWords, workText } from './text.ts';
import type { SubscriberUnderstanding } from './understanding.ts';

// Free, deterministic tender <-> subscriber matching. It is the default
// matcher, the fallback when Chat is unavailable, and the signup preview.

/** A tender with no known deadline counts as open this long after publication. */
export const UNDATED_OPEN_DAYS = 45;

export interface MatchableTender {
  id: string;
  title: string;
  publisher?: string | null;
  submission_deadline?: string | null;
  /** Open-data text (green sources only). */
  details?: string | null;
  /** Field from a real classifier; null when unclassified. */
  category?: string | null;
}

export interface TenderMatch {
  tender_id: string;
  score: number;
  reasons: string[];
}

const DAY_MS = 24 * 3600 * 1000;

const fullText = (t: MatchableTender): string =>
  normalizeForMatch(`${t.title} ${t.publisher ?? ''} ${t.details ?? ''}`);

/** Limits the subscriber set. Enforced in code for every matcher, Chat included. */
export function passesHardFilters(p: SubscriberProfile, t: MatchableTender, now: Date): boolean {
  if (t.submission_deadline) {
    const left = new Date(t.submission_deadline).getTime() - now.getTime();
    if (left < 0 || left < p.min_lead_days * DAY_MS) return false;
  }
  const text = fullText(t);
  return !p.exclude_keywords.some((k) => hasTerm(text, k));
}

export function matchTender(
  p: SubscriberProfile,
  u: SubscriberUnderstanding,
  t: MatchableTender,
  now: Date,
): TenderMatch | null {
  if (!passesHardFilters(p, t, now)) return null;
  const work = workText(t.title, t.details);
  const reasons: string[] = [];
  let score = 0;
  const found = (s: number, reason: string) => {
    score = Math.max(score, s);
    reasons.push(reason);
  };

  // Their own keywords may also name a public body, so these see the publisher.
  const text = fullText(t);
  const keywords = p.keywords.filter((k) => hasTerm(text, k));
  if (keywords.length > 0) {
    found(
      0.9 + 0.02 * Math.min(keywords.length - 1, 2),
      `מילות מפתח: ${keywords.slice(0, 3).join(', ')}`,
    );
  } else if (u.avoid_terms.some((w) => hasTerm(work, w))) {
    return null;
  }

  const ownWords = specificWords(p.profession ?? '', 3);
  const terms = u.terms.filter((w) => !ownWords.includes(w) && hasTerm(work, w));
  if (ownWords.some((w) => hasTerm(work, w))) found(0.85, `המקצוע שלכם: ${p.profession}`);
  else if (terms.length > 0) found(0.8, `קרוב למה שאתם עושים: ${terms.slice(0, 2).join(', ')}`);

  const named = fieldsIn(work);
  const fields = u.fields.filter((f) => t.category === f || named.includes(f));
  if (fields.length > 0) {
    found(
      fields.some((f) => t.category === f) ? 0.75 : 0.65,
      `תחום: ${fields
        .slice(0, 2)
        .map((f) => FIELD_LABELS_HE[f])
        .join(', ')}`,
    );
  }

  // Only limits were given (a lead time, an exclusion): every field is welcome.
  const anyWork =
    u.fields.length === 0 &&
    u.terms.length === 0 &&
    p.keywords.length === 0 &&
    !p.profession &&
    !p.looking_for &&
    !p.about;
  if (score === 0 && !anyWork) return null;
  if (anyWork) score = 0.5;

  const publisher = normalizeForMatch(t.publisher ?? '');
  const preferred = p.preferred_publishers.find((x) => hasTerm(publisher, x));
  if (preferred) {
    score += 0.06;
    reasons.push(`גוף מועדף: ${preferred}`);
  }
  if (specificWords(u.summary ?? '', 4).some((w) => hasTerm(work, w))) score += 0.03;
  return { tender_id: t.id, score: Math.min(1, Math.round(score * 100) / 100), reasons };
}

/** Best score first; equal scores keep the input order (callers pass newest first). */
export function matchLocally(
  p: SubscriberProfile,
  u: SubscriberUnderstanding,
  tenders: readonly MatchableTender[],
  now: Date,
): TenderMatch[] {
  return tenders
    .map((t) => matchTender(p, u, t, now))
    .filter((m): m is TenderMatch => m !== null)
    .sort((a, b) => b.score - a.score);
}
