import { z } from 'zod';
import {
  createToken,
  currentUnderstanding,
  hasMatchingCriteria,
  TokenError,
  verifyToken,
  type Db,
  type SubscriberProfile,
  type SubscriberUnderstanding,
  type TokenAction,
  type TokenPayload,
  type TokenSecrets,
} from '@michrazon/core';
import type { HandlerRequest, HandlerResult } from './http';
import { html, json } from './http';
import type { RateLimiter } from './rateLimit';
import { createRateLimiter } from './rateLimit';
import { parseList, parseProfile } from './profileForm';

/** v2: the form also collects a profile and says what it is used for. */
export const CONSENT_TEXT_VERSION = 'v2';

export interface WebDeps {
  db: Db;
  secrets: TokenSecrets;
  baseUrl: string; // e.g. https://michrazon.example — for token URLs in mail
  rateLimiter: RateLimiter;
  sendConfirmEmail: (to: string, confirmUrl: string) => Promise<void>;
  /**
   * Per-address guard on re-sending the confirm email to an existing
   * `pending` subscriber (keyed by normalized email). Defaults to
   * CONFIRM_RESEND_LIMIT per CONFIRM_RESEND_WINDOW_MS.
   */
  confirmResendLimiter?: RateLimiter;
  now?: () => number;
}

export const CONFIRM_RESEND_LIMIT = 3;
export const CONFIRM_RESEND_WINDOW_MS = 60 * 60 * 1000; // 3 resends/address/hour

const defaultConfirmResendLimiter = createRateLimiter(CONFIRM_RESEND_LIMIT, CONFIRM_RESEND_WINDOW_MS);

const emailSchema = z.string().trim().email().max(254);
export const emailNorm = (email: string): string => email.trim().toLowerCase();

/** Uniform subscribe response — never reveals whether an address exists. */
const subscribeOk = (): HandlerResult => ({
  ...json(200, { message: 'אם הכתובת קיימת, נשלח מייל אישור.' }),
  page: '/done/check-email',
});

export async function handleSubscribe(req: HandlerRequest, deps: WebDeps): Promise<HandlerResult> {
  const body = req.body ?? {};

  // Honeypot: a filled hidden field means a bot — fake success, no writes.
  if (typeof body['website'] === 'string' && body['website'] !== '') {
    return subscribeOk();
  }

  if (!deps.rateLimiter.allow(req.clientKey ?? 'anonymous')) {
    return subscribeOk(); // uniform even on limit
  }

  const parsed = emailSchema.safeParse(body['email']);
  if (!parsed.success) return subscribeOk();
  const norm = emailNorm(parsed.data);

  const suppression = await deps.db.getSuppression(norm);
  // 'complaint' suppressions are never released automatically (AC-20).
  if (suppression?.reason === 'complaint') return subscribeOk();

  // Optional "about you" fields. Never applied to an active subscriber from this
  // unauthenticated form; they edit through the signed preferences link.
  const profile = parseProfile(body);
  const saveSubmittedProfile = async (id: string) => {
    if (profile.business_type || hasMatchingCriteria(profile)) {
      await deps.db.saveSubscriberProfile(id, profile);
    }
  };

  const existing = await deps.db.findSubscriberByEmailNorm(norm);
  let sub;
  if (!existing) {
    sub = await deps.db.createPendingSubscriber({ email: parsed.data });
    await deps.db.appendConsent({
      subscriberId: sub.id,
      event: 'signup_submitted',
      textVersion: CONSENT_TEXT_VERSION,
    });
    await saveSubmittedProfile(sub.id);
  } else if (existing.status === 'unsubscribed') {
    // AC-20: same row back to pending; the 'unsubscribe' suppression stays until confirm.
    sub = await deps.db.withTransaction(async (tx) => {
      const reopened = await tx.reopenForResubscribe(existing.id);
      if (!reopened) return null;
      await tx.appendConsent({
        subscriberId: reopened.id,
        event: 'resubscribe_requested',
        textVersion: CONSENT_TEXT_VERSION,
      });
      return reopened;
    });
    if (!sub) return subscribeOk();
    await saveSubmittedProfile(sub.id);
  } else if (existing.status === 'pending') {
    // A pending row may never have received its confirm email (e.g. the first
    // send failed after the insert). Re-send, guarded per address so the form
    // can't be used to flood an inbox. No new row, no new consent event.
    const limiter = deps.confirmResendLimiter ?? defaultConfirmResendLimiter;
    if (!limiter.allow(`confirm-resend:${norm}`, deps.now?.())) return subscribeOk();
    sub = existing;
    await saveSubmittedProfile(sub.id);
  } else {
    // active: nothing to do; cancelled/bounced/complained: never auto-reopened.
    return subscribeOk();
  }
  const token = createToken({ sub: sub.id, act: 'confirm', secrets: deps.secrets });
  await deps.sendConfirmEmail(parsed.data, `${deps.baseUrl}/confirm?t=${encodeURIComponent(token)}`);
  return subscribeOk();
}

const tokenSchema = z.string().min(1).max(2048);

function tokenFrom(req: HandlerRequest): string | null {
  const t = req.body?.['t'] ?? req.query?.['t'];
  const parsed = tokenSchema.safeParse(t);
  return parsed.success ? parsed.data : null;
}

const tokenFail = (): HandlerResult => ({
  ...html(400, messagePage('שגיאה', 'הקישור אינו תקף או שפג תוקפו. אפשר להירשם מחדש בעמוד הראשי.')),
  page: '/done/link-expired',
});

/** Payload of a valid token for `act`, or null. */
function readToken(token: string | null, act: TokenAction, deps: WebDeps): TokenPayload | null {
  if (!token) return null;
  try {
    return verifyToken(token, deps.secrets, act, deps.now?.() ?? Date.now());
  } catch (e) {
    if (e instanceof TokenError) return null;
    throw e;
  }
}

export async function handleConfirm(req: HandlerRequest, deps: WebDeps): Promise<HandlerResult> {
  const payload = readToken(tokenFrom(req), 'confirm', deps);
  if (!payload) return tokenFail();
  const sub = await deps.db.getSubscriberById(payload.sub);
  if (!sub) return tokenFail();
  // Only a pending subscriber can be confirmed: an old confirm token never
  // reactivates an unsubscribed address (AC-20).
  if (sub.status === 'pending') {
    await deps.db.withTransaction(async (tx) => {
      await tx.confirmSubscriber(sub.id);
      await tx.appendConsent({ subscriberId: sub.id, event: 'confirmed', textVersion: CONSENT_TEXT_VERSION });
      const suppression = await tx.getSuppression(sub.email_norm);
      if (suppression?.reason === 'unsubscribe') await tx.deleteSuppression(sub.email_norm);
    });
  } else if (sub.status !== 'active') {
    return tokenFail();
  }
  const prefs = createToken({ sub: sub.id, act: 'prefs', secrets: deps.secrets, now: deps.now?.() });
  return {
    ...html(200, messagePage('מכרזון', 'ההרשמה אושרה. הדיגסט היומי יישלח אליך בימים א׳–ה׳.')),
    page: `/done/confirmed?t=${encodeURIComponent(prefs)}`,
  };
}

export async function handleUnsubscribe(req: HandlerRequest, deps: WebDeps): Promise<HandlerResult> {
  const payload = readToken(tokenFrom(req), 'unsubscribe', deps);
  if (!payload) return tokenFail();
  const sub = await deps.db.getSubscriberById(payload.sub);
  if (!sub) return tokenFail();
  // One transaction: status + suppression + consent (AC-16).
  await deps.db.withTransaction(async (tx) => {
    await tx.updateSubscriberStatus(sub.id, 'unsubscribed');
    await tx.upsertSuppression(sub.email_norm, 'unsubscribe');
    await tx.appendConsent({ subscriberId: sub.id, event: 'unsubscribed', textVersion: CONSENT_TEXT_VERSION });
  });
  return { ...json(200, { message: 'הוסרת מהרשימה.' }), page: '/done/unsubscribed' };
}

export async function handlePrefs(req: HandlerRequest, deps: WebDeps): Promise<HandlerResult> {
  const payload = readToken(tokenFrom(req), 'prefs', deps);
  if (!payload) return tokenFail();
  const sub = await deps.db.getSubscriberById(payload.sub);
  if (!sub) return tokenFail();

  // `profile=1` marks the full form, where an absent field means "cleared".
  // Without it only the keywords change.
  if (req.body?.['profile'] === '1') {
    await deps.db.saveSubscriberProfile(sub.id, parseProfile(req.body));
  } else {
    await deps.db.updateSubscriberKeywords(sub.id, parseList(req.body?.['keywords']));
  }
  const saved = await deps.db.getSubscriberProfile(sub.id);
  return {
    ...json(200, { message: 'ההעדפות נשמרו.', keywords: saved?.keywords ?? [] }),
    page: `/prefs?t=${encodeURIComponent(tokenFrom(req)!)}&saved=1`,
  };
}

/** What the preferences page shows; null when the link is not valid. */
export async function loadPrefs(
  token: string | undefined,
  deps: WebDeps,
): Promise<{
  email: string;
  profile: SubscriberProfile;
  /** Null when the profile says nothing to understand yet. */
  understanding: SubscriberUnderstanding | null;
  unsubscribeToken: string;
} | null> {
  const payload = readToken(token ?? null, 'prefs', deps);
  const sub = payload && (await deps.db.getSubscriberById(payload.sub));
  const profile = sub && (await deps.db.getSubscriberProfile(sub.id));
  if (!sub || !profile) return null;
  return {
    email: sub.email,
    profile,
    understanding: hasMatchingCriteria(profile)
      ? currentUnderstanding(profile, await deps.db.getUnderstanding(sub.id))
      : null,
    unsubscribeToken: createToken({ sub: sub.id, act: 'unsubscribe', secrets: deps.secrets }),
  };
}

/** Body for clients that are not a browser form; browsers get the pages in app/. */
const messagePage = (title: string, msg: string): string => `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8"><title>${title}</title></head>
<body><h1>${title}</h1><p>${msg}</p></body></html>`;
