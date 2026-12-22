import { understandingInput, understandLocally } from '../match/understanding.ts';
import type { StoredUnderstanding, SubscriberUnderstanding } from '../match/understanding.ts';
import type { SubscriberProfile } from '../match/profile.ts';
import { contentHash } from './canonical.ts';

/** Changes when, and only when, something the understanding depends on changes. */
export const understandingHash = (p: SubscriberProfile): string =>
  contentHash(understandingInput(p));

/** The stored understanding while it still describes this profile, else the local one. */
export const currentUnderstanding = (
  p: SubscriberProfile,
  stored: StoredUnderstanding | null,
): SubscriberUnderstanding =>
  stored?.profile_hash === understandingHash(p) ? stored : understandLocally(p);
