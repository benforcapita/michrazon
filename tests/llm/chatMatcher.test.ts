import { describe, expect, it } from 'vitest';
import {
  EMPTY_PROFILE,
  understandLocally,
  type LlmCompleteRequest,
  type SubscriberProfile,
} from '@michrazon/core';
import { ChatError, ChatMatcher } from '@michrazon/llm';

const PROFILE: SubscriberProfile = {
  ...EMPTY_PROFILE,
  about: 'סטודיו קטן, dana@studio.co.il, טלפון 054-123-4567, https://studio.co.il',
  looking_for: 'אתרים לרשויות',
  keywords: ['נגישות'],
};
const UNDERSTOOD = understandLocally(PROFILE);
const TENDERS = [
  { id: 'uuid-1', title: 'הקמת אתר עירוני', publisher: 'עירייה' },
  { id: 'uuid-2', title: 'שירותי ניקיון' },
];

function matcher(text: string) {
  const calls: LlmCompleteRequest[] = [];
  const m = new ChatMatcher(
    {
      id: 'fake',
      complete: async (req) => {
        calls.push(req);
        return { text, inputTokens: 100, outputTokens: 20, modelId: 'fake' };
      },
    },
    'fake',
  );
  return { m, calls };
}
const answer = (...matches: object[]) => JSON.stringify({ matches });

describe('ChatMatcher', () => {
  it('maps short ids back to tenders and drops low scores', async () => {
    const { m } = matcher(
      answer(
        { id: 't1', score: 0.9, reason_he: 'הקמת אתר לרשות' },
        { id: 't2', score: 0.2, reason_he: 'לא' },
      ),
    );
    expect(await m.match(PROFILE, UNDERSTOOD, TENDERS)).toEqual({
      matches: [{ tender_id: 'uuid-1', score: 0.9, reasons: ['הקמת אתר לרשות'] }],
      tokens: 120,
    });
  });

  it('never sends contact details or internal ids', async () => {
    const { m, calls } = matcher(answer());
    await m.match(PROFILE, UNDERSTOOD, TENDERS);
    expect(calls[0]!.user).toContain('אתרים לרשויות');
    expect(calls[0]!.user).not.toMatch(/dana|studio\.co\.il|054|uuid/);
  });

  it('drops a reason with a number or a link the tender does not contain, keeps the match', async () => {
    for (const reason_he of ['היקף של 500000 ש"ח', 'ראו https://evil.example']) {
      const { m } = matcher(answer({ id: 't1', score: 0.9, reason_he }));
      expect((await m.match(PROFILE, UNDERSTOOD, TENDERS)).matches[0]!.reasons).toEqual([]);
    }
  });

  it.each([
    ['not json', 'oops'],
    ['wrong shape', '{"matches":[{"id":"t1"}]}'],
    ['an invented tender', answer({ id: 't9', score: 0.9, reason_he: 'x' })],
  ])('rejects %s and still reports the tokens spent', async (_name, text) => {
    const err = await matcher(text)
      .m.match(PROFILE, UNDERSTOOD, TENDERS)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChatError);
    expect((err as ChatError).tokens).toBe(120);
  });

  it('makes no call for an empty batch, and the estimate grows with the batch', async () => {
    const { m, calls } = matcher(answer());
    expect(await m.match(PROFILE, UNDERSTOOD, [])).toEqual({ matches: [], tokens: 0 });
    expect(calls).toHaveLength(0);
    expect(m.estimate(PROFILE, UNDERSTOOD, TENDERS)).toBeGreaterThan(
      m.estimate(PROFILE, UNDERSTOOD, []),
    );
  });
});
