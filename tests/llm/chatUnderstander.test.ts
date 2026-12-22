import { describe, expect, it } from 'vitest';
import {
  EMPTY_PROFILE,
  understandingHash,
  type LlmCompleteRequest,
  type SubscriberProfile,
} from '@michrazon/core';
import { ChatError, ChatUnderstander } from '@michrazon/llm';

// Fake subscriber, fake provider. Nothing here reaches a network.
const PROFILE: SubscriberProfile = {
  ...EMPTY_PROFILE,
  profession: 'קייטרינג',
  about: 'מטבח קטן, dana@example.com, 054-123-4567, www.dana.example',
  looking_for: 'אירוח לכנסים',
  fields: ['events_culture'],
};
const ANSWER = {
  profession: 'קייטרינג לאירועים',
  summary: 'מטבח קטן שמארח כנסים ומחפש מכרזי הסעדה.',
  fields: ['food'],
  terms: ['הסעדה', 'כיבוד'],
  avoid_terms: [],
};

function understander(answer: unknown) {
  const calls: LlmCompleteRequest[] = [];
  const u = new ChatUnderstander(
    {
      id: 'fake',
      complete: async (req) => {
        calls.push(req);
        const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
        return { text, inputTokens: 100, outputTokens: 20, modelId: 'fake' };
      },
    },
    'fake',
  );
  return { u, calls };
}

describe('ChatUnderstander', () => {
  it('returns what the subscriber does, tied to the exact profile, and keeps picked fields', async () => {
    const { u } = understander(ANSWER);
    const { understanding, tokens } = await u.understand(PROFILE);
    expect(tokens).toBe(120);
    expect(understanding).toEqual({
      ...ANSWER,
      fields: ['events_culture', 'food'],
      profile_hash: understandingHash(PROFILE),
      source: u.id,
    });
  });

  it('is one recognition request: no contact details, no conversation', async () => {
    const { u, calls } = understander(ANSWER);
    await u.understand(PROFILE);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.user).toContain('אירוח לכנסים');
    expect(calls[0]!.user).not.toMatch(/dana|054|example/);
    expect(calls[0]!.system).toContain('זו משימת זיהוי בלבד');
  });

  it('drops terms that would match every tender, and contact details in the answer', async () => {
    const { u } = understander({
      ...ANSWER,
      summary: 'לפנות אל x@y.co.il',
      terms: ['שירותים', 'אספקת', 'הסעדה', 'הסעדה', 'a@b.co.il'],
    });
    const { understanding } = await u.understand(PROFILE);
    expect(understanding.terms).toEqual(['הסעדה']);
    expect(understanding.summary).not.toContain('@');
  });

  it('falls back to the local reading when Chat found nothing clear', async () => {
    const { u } = understander({
      profession: null,
      summary: null,
      fields: [],
      terms: [],
      avoid_terms: [],
    });
    const { understanding } = await u.understand(PROFILE);
    expect(understanding).toMatchObject({
      profession: 'קייטרינג',
      fields: ['events_culture', 'food'],
    });
  });

  it.each([
    ['not json', 'שלום! איך אפשר לעזור?'],
    ['an unknown field', { ...ANSWER, fields: ['astrology'] }],
    ['extra keys', { ...ANSWER, advice: 'x' }],
  ])('rejects %s and still reports the tokens spent', async (_name, answer) => {
    const err = await understander(answer)
      .u.understand(PROFILE)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect((err as ChatError).tokens).toBe(120);
  });

  it('the hash ignores settings that say nothing about the work', () => {
    const h = understandingHash(PROFILE);
    expect(understandingHash({ ...PROFILE, min_lead_days: 14, preferred_publishers: ['x'] })).toBe(
      h,
    );
    expect(understandingHash({ ...PROFILE, profession: 'גנן' })).not.toBe(h);
  });
});
