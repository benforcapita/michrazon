import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { createToken, understandingHash, type TokenSecrets } from '@michrazon/core';
import {
  handleConfirm,
  handlePrefs,
  handleSubscribe,
  handleUnsubscribe,
  loadPrefs,
  type WebDeps,
} from '../../apps/web/src/lib/handlers';
import { route } from '../../apps/web/src/lib/nextAdapter';
import { parseProfile } from '../../apps/web/src/lib/profileForm';
import { createRateLimiter } from '../../apps/web/src/lib/rateLimit';
import { makeFakeDb } from '../helpers/fakeDb';

// `next` is a dependency of apps/web only.
const { NextRequest } = createRequire(new URL('../../apps/web/package.json', import.meta.url))(
  'next/server',
);

const SECRETS: TokenSecrets = { k1: 'test-secret' };
const FORM = {
  email: 'dana@x.com',
  business_type: 'small_business',
  looking_for: ' אירוח לכנסים ',
  profession: ' קייטרינג ',
  fields: ['food', 'bogus'],
  keywords: 'פורטל, נגישות,, פורטל',
  exclude_keywords: 'חומרה',
  min_lead_days: '14',
};

function setup() {
  const fake = makeFakeDb();
  const sent: string[] = [];
  const d: WebDeps = {
    db: fake.db,
    secrets: SECRETS,
    baseUrl: 'https://michrazon.example',
    rateLimiter: createRateLimiter(100, 60_000),
    sendConfirmEmail: async (_to, url) => void sent.push(url),
  };
  return { d, fake, sent };
}
const token = (sub: string, act: 'confirm' | 'prefs' | 'unsubscribe') =>
  createToken({ sub, act, secrets: SECRETS });

describe('profile parsing', () => {
  it('cleans lists, drops unknown choices, clamps numbers and length', () => {
    expect(parseProfile(FORM)).toMatchObject({
      business_type: 'small_business',
      looking_for: 'אירוח לכנסים',
      fields: ['food'],
      keywords: ['פורטל', 'נגישות'],
      min_lead_days: 14,
    });
    const odd = parseProfile({
      fields: 'guarding',
      min_lead_days: '999',
      about: 'x'.repeat(5000),
      business_type: 'ceo',
    });
    expect(odd).toMatchObject({ fields: ['guarding'], min_lead_days: 60, business_type: null });
    expect(odd.about).toHaveLength(600);
    expect(parseProfile({ min_lead_days: 'abc', keywords: 5 })).toMatchObject({
      min_lead_days: 0,
      keywords: [],
    });
  });
});

describe('subscribing with a profile', () => {
  it('stores the profile on the pending subscriber', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: FORM }, d);
    const sub = fake.subscribers[0]!;
    expect(sub.status).toBe('pending');
    expect(await fake.db.getSubscriberProfile(sub.id)).toMatchObject({
      fields: ['food'],
      keywords: ['פורטל', 'נגישות'],
    });
  });

  it('email only still works and stores no profile', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: { email: 'a@a.com' } }, d);
    expect(fake.subscribers).toHaveLength(1);
    expect(fake.profiles.size).toBe(0);
  });

  it('cannot change the profile of an active subscriber', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: FORM }, d);
    fake.subscribers[0]!.status = 'active';
    await handleSubscribe(
      { method: 'POST', body: { ...FORM, fields: 'guarding', keywords: 'hacked' } },
      d,
    );
    expect(await fake.db.getSubscriberProfile(fake.subscribers[0]!.id)).toMatchObject({
      fields: ['food'],
      keywords: ['פורטל', 'נגישות'],
    });
  });
});

describe('preferences', () => {
  it('shows the saved profile, and the full form replaces it (absent = cleared)', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: FORM }, d);
    const id = fake.subscribers[0]!.id;
    const t = token(id, 'prefs');
    expect(await loadPrefs(t, d)).toMatchObject({
      email: 'dana@x.com',
      profile: { business_type: 'small_business' },
    });
    expect(await loadPrefs(token(id, 'confirm'), d)).toBeNull();
    expect(await loadPrefs(undefined, d)).toBeNull();

    await handlePrefs({ method: 'POST', body: { t, profile: '1', keywords: 'react, node' } }, d);
    expect((await loadPrefs(t, d))!.profile).toMatchObject({
      keywords: ['react', 'node'],
      fields: [],
      business_type: null,
    });
  });

  it('a keywords-only update leaves the rest of the profile alone', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: FORM }, d);
    const t = token(fake.subscribers[0]!.id, 'prefs');
    await handlePrefs({ method: 'POST', body: { t, keywords: ['devops'] } }, d);
    expect((await loadPrefs(t, d))!.profile).toMatchObject({
      keywords: ['devops'],
      fields: ['food'],
    });
  });
});

describe('what we understood, on the preferences page', () => {
  it('shows the stored understanding only while it describes the current profile', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: FORM }, d);
    const id = fake.subscribers[0]!.id;
    const t = token(id, 'prefs');
    expect((await loadPrefs(t, d))!.understanding).toMatchObject({
      profession: 'קייטרינג',
      fields: ['food'],
    });

    const profile = (await fake.db.getSubscriberProfile(id))!;
    await fake.db.saveUnderstanding(id, {
      profile_hash: understandingHash(profile),
      source: 'fake',
      profession: 'קייטרינג לכנסים',
      summary: 'מארח כנסים',
      fields: ['food'],
      terms: ['הסעדה'],
      avoid_terms: [],
    });
    expect((await loadPrefs(t, d))!.understanding!.summary).toBe('מארח כנסים');

    await handlePrefs({ method: 'POST', body: { t, profile: '1', profession: 'גנן' } }, d);
    expect((await loadPrefs(t, d))!.understanding).toMatchObject({
      profession: 'גנן',
      fields: ['gardening_environment'],
    });

    await handlePrefs({ method: 'POST', body: { t, profile: '1' } }, d);
    expect((await loadPrefs(t, d))!.understanding).toBeNull();
  });
});

describe('form posts without JavaScript', () => {
  const post = (path: string, body: string, accept: string) =>
    new NextRequest(`https://michrazon.example${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept },
      body,
    });
  const BROWSER = 'text/html,application/xhtml+xml';

  it('keeps every checked field and redirects to a page', async () => {
    const { d, fake } = setup();
    const res = await route(
      handleSubscribe,
      () => d,
    )(post('/api/subscribe', 'email=a%40a.com&fields=guarding&fields=food', BROWSER));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/done/check-email');
    expect((await fake.db.getSubscriberProfile(fake.subscribers[0]!.id))!.fields).toEqual([
      'food',
      'guarding',
    ]);
  });

  it('confirm leads to a page whose link opens the preferences', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: FORM }, d);
    const t = token(fake.subscribers[0]!.id, 'confirm');
    const res = await route(
      handleConfirm,
      () => d,
    )(post('/api/confirm', `t=${encodeURIComponent(t)}`, BROWSER));
    const location = new URL(res.headers.get('location')!, 'https://michrazon.example');
    expect(location.pathname).toBe('/done/confirmed');
    expect(await loadPrefs(location.searchParams.get('t')!, d)).not.toBeNull();
  });

  it('one-click unsubscribe (RFC 8058) is answered with 200, never a redirect', async () => {
    const { d, fake } = setup();
    await handleSubscribe({ method: 'POST', body: FORM }, d);
    const t = token(fake.subscribers[0]!.id, 'unsubscribe');
    const res = await route(
      handleUnsubscribe,
      () => d,
    )(post(`/api/unsubscribe?t=${encodeURIComponent(t)}`, 'List-Unsubscribe=One-Click', BROWSER));
    expect(res.status).toBe(200);
    expect(fake.subscribers[0]!.status).toBe('unsubscribed');
  });

  it('a failure lands on an error page, not on raw JSON', async () => {
    const { d } = setup();
    d.sendConfirmEmail = async () => {
      throw new Error('mail down');
    };
    const res = await route(
      handleSubscribe,
      () => d,
    )(post('/api/subscribe', 'email=a%40a.com', BROWSER));
    expect(res.headers.get('location')).toBe('/done/problem');
  });
});
