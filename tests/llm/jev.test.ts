import { describe, expect, it } from 'vitest';
import {
  createJevSystemOneClient,
  DEFAULT_JEV_MIN_CONFIDENCE,
  DEFAULT_TYPESAFE_MODEL,
  isDigestEligible,
  JevClassifier,
  KeywordClassifier,
  KeywordFallbackClassifier,
  type JevFetch,
  type JevSystemOneRequest,
} from '@michrazon/llm';
import type { ClassificationInput } from '@michrazon/llm';
import { silentLogger } from '../helpers/mockHttp';

const INPUT: ClassificationInput = {
  source_tier: 'green',
  title: 'פיתוח מערכת ניהול תשתיות',
  publisher: 'עיריית באר שבע',
  published_at: '2026-01-12',
  submission_deadline: '2026-01-30T10:00:00.000Z',
};

function jevBody(opts: {
  relevance?: string;
  confidence?: number;
  category?: string;
} = {}) {
  const { relevance = 'relevant', confidence = 0.9, category = 'software_it' } = opts;
  return {
    model: 'jev-1.14.0',
    answers: {
      relevance: {
        type: 'choice',
        choice: relevance,
        confidence,
        probabilities: { relevant: confidence, not_relevant: 1 - confidence },
      },
      category: {
        type: 'choice',
        choice: category,
        confidence: 0.85,
        probabilities: { [category]: 0.85 },
      },
    },
    usage: { input_tokens: 120, output_tokens: 30 },
  };
}

function mockJev(respond: (req: JevSystemOneRequest) => unknown) {
  const calls: JevSystemOneRequest[] = [];
  return {
    calls,
    systemOne: async (req: JevSystemOneRequest) => {
      calls.push(req);
      return respond(req);
    },
  };
}

describe('JevClassifier (TypeSafe system_one)', () => {
  it('maps choice answers onto ClassificationResult', async () => {
    const { systemOne, calls } = mockJev(() => jevBody());
    const cls = new JevClassifier({ systemOne });
    const out = await cls.classify(INPUT);

    expect(out.status).toBe('ok');
    expect(out.result).toMatchObject({
      is_relevant: true,
      category: 'software_it',
      confidence: 0.9,
      summary_he: null,
      uncertain: false,
    });
    expect(out.result?.facts_used).toContain('title');
    expect(out.result?.facts_used).toContain('publisher');
    expect(out.inputTokens).toBe(120);
    expect(out.outputTokens).toBe(30);
    expect(out.modelId).toBe('jev-1.14.0');
    expect(isDigestEligible(out, DEFAULT_JEV_MIN_CONFIDENCE)).toBe(true);

    // one request, two Choice questions, facts-only state
    expect(calls).toHaveLength(1);
    const q = calls[0]!.questions as Record<string, { type: string; criteria: Record<string, unknown> }>;
    expect(q['relevance']?.type).toBe('choice');
    expect(Object.keys(q['relevance']!.criteria)).toEqual(['relevant', 'not_relevant']);
    expect(q['category']?.type).toBe('choice');
    const state = calls[0]!.state as Record<string, unknown>;
    expect(state['title']).toBe(INPUT.title);
    expect(state['publisher']).toBe(INPUT.publisher);
  });

  it('never sends open_data_fields for yellow sources', async () => {
    const { systemOne, calls } = mockJev(() => jevBody());
    const cls = new JevClassifier({ systemOne });
    await cls.classify({
      source_tier: 'yellow',
      title: 'מכרז',
      open_data_fields: { leaked: '<html>page body</html>' },
    });
    const state = calls[0]!.state as Record<string, unknown>;
    expect(state).not.toHaveProperty('open_data_fields');
    expect(JSON.stringify(state)).not.toContain('page body');
  });

  it('marks below-threshold confidence uncertain → not digest eligible', async () => {
    const { systemOne } = mockJev(() => jevBody({ confidence: 0.4 }));
    const cls = new JevClassifier({ systemOne, minConfidence: 0.55 });
    const out = await cls.classify(INPUT);
    expect(out.status).toBe('ok');
    expect(out.result?.is_relevant).toBe(true);
    expect(out.result?.uncertain).toBe(true);
    expect(isDigestEligible(out, 0.55)).toBe(false);
  });

  it('keeps a tender whose field the model is unsure of, without the field', async () => {
    const body = jevBody();
    body.answers.category.confidence = 0.3;
    const { systemOne } = mockJev(() => body);
    const out = await new JevClassifier({ systemOne }).classify(INPUT);
    expect(out.result).toMatchObject({ is_relevant: true, category: 'other' });
  });

  it('maps not_relevant to is_relevant=false, other category', async () => {
    const { systemOne } = mockJev(() =>
      jevBody({ relevance: 'not_relevant', confidence: 0.95 }),
    );
    const cls = new JevClassifier({ systemOne });
    const out = await cls.classify(INPUT);
    expect(out.result?.is_relevant).toBe(false);
    expect(out.result?.category).toBe('other');
    expect(out.result?.summary_he).toBeNull();
    expect(isDigestEligible(out, 0.55)).toBe(false);
  });

  it('throws on malformed responses so the fallback can take over', async () => {
    const { systemOne } = mockJev(() => ({ answers: {} }));
    const cls = new JevClassifier({ systemOne });
    await expect(cls.classify(INPUT)).rejects.toThrow();
  });
});

describe('createJevSystemOneClient', () => {
  it('rejects when TYPESAFE_API_KEY is missing', async () => {
    const client = createJevSystemOneClient({
      fetchImpl: async () => ({ status: 200, json: async () => ({}) }),
    });
    await expect(
      client({ state: {}, questions: {} }),
    ).rejects.toThrow('TYPESAFE_API_KEY');
  });

  it('posts to /v1/systemone with bearer auth and the model when set', async () => {
    const seen: { url?: string; init?: { headers: Record<string, string>; body: string } } = {};
    const client = createJevSystemOneClient({
      apiKey: 'k',
      model: 'jev-latest',
      fetchImpl: async (url, init) => {
        seen.url = url;
        seen.init = init;
        return { status: 200, json: async () => ({ answers: {} }) };
      },
    });
    await client({ state: { title: 'x' }, questions: {} });
    expect(seen.url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(seen.init?.headers['Authorization']).toBe('Bearer k');
    expect(JSON.parse(seen.init!.body)['model']).toBe('jev-latest');
  });

  it('surfaces API errors as thrown errors', async () => {
    const client = createJevSystemOneClient({
      apiKey: 'k',
      fetchImpl: async () => ({
        status: 401,
        json: async () => ({ error: { message: 'bad key' } }),
      }),
    });
    await expect(client({ state: {}, questions: {} })).rejects.toThrow('401');
  });

  function captureModel(opts: { model?: string } = {}) {
    const bodies: Record<string, unknown>[] = [];
    const client = createJevSystemOneClient({
      apiKey: 'k',
      ...opts,
      fetchImpl: async (_url, init) => {
        bodies.push(JSON.parse(init.body) as Record<string, unknown>);
        return { status: 200, json: async () => ({ answers: {} }) };
      },
    });
    return { client, bodies };
  }

  it("defaults model to 'jev-latest' when opts.model is omitted", async () => {
    expect(DEFAULT_TYPESAFE_MODEL).toBe('jev-latest');
    const { client, bodies } = captureModel();
    await client({ state: {}, questions: {} });
    expect(bodies[0]?.['model']).toBe('jev-latest');
  });

  it("defaults model to 'jev-latest' when opts.model or req.model is empty", async () => {
    const { client, bodies } = captureModel({ model: '' });
    await client({ state: {}, questions: {} });
    await client({ state: {}, model: '  ', questions: {} });
    expect(bodies.map((b) => b['model'])).toEqual(['jev-latest', 'jev-latest']);
  });

  it('prefers req.model over opts.model', async () => {
    const { client, bodies } = captureModel({ model: 'jev-1.14.0' });
    await client({ state: {}, model: 'jev-1.13.0', questions: {} });
    expect(bodies[0]?.['model']).toBe('jev-1.13.0');
  });

  it('reads a FastAPI 422 detail array instead of reporting unknown', async () => {
    const client = createJevSystemOneClient({
      apiKey: 'k',
      fetchImpl: async () => ({
        status: 422,
        json: async () => ({
          detail: [
            { type: 'missing', loc: ['body', 'model'], msg: 'Field required', input: {} },
          ],
        }),
      }),
    });
    const err = client({ state: {}, questions: {} });
    await expect(err).rejects.toThrow('typesafe api error (422): body.model: Field required');
  });

  it('reads a 400 { detail: { message } } body instead of reporting unknown', async () => {
    const client = createJevSystemOneClient({
      apiKey: 'k',
      fetchImpl: async () => ({
        status: 400,
        json: async () => ({
          detail: { error_type: 'invalid_request', message: 'unknown question type' },
        }),
      }),
    });
    const err = client({ state: {}, questions: {} });
    await expect(err).rejects.toThrow(
      'typesafe api error (400): invalid_request: unknown question type',
    );
  });
});

describe('client timeout (PRO-818)', () => {
  const hang = () => new Promise<never>(() => {}); // never resolves

  it('rejects a hung call after timeoutMs even when fetch ignores the signal', async () => {
    const client = createJevSystemOneClient({
      apiKey: 'k',
      timeoutMs: 10,
      fetchImpl: hang,
    });
    await expect(client({ state: {}, questions: {} })).rejects.toThrow('timed out');
  });

  it('passes an AbortSignal to fetch', async () => {
    let signal: AbortSignal | undefined;
    const client = createJevSystemOneClient({
      apiKey: 'k',
      timeoutMs: 10_000,
      fetchImpl: async (_url, init) => {
        signal = init.signal;
        return { status: 200, json: async () => ({ answers: {} }) };
      },
    });
    await client({ state: {}, questions: {} });
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
  });

  it('timeout falls back to the keyword classifier with the reason recorded', async () => {
    const cls = new KeywordFallbackClassifier(
      new JevClassifier({
        systemOne: createJevSystemOneClient({ apiKey: 'k', timeoutMs: 5, fetchImpl: hang }),
      }),
      new KeywordClassifier(),
      silentLogger,
    );
    const out = await cls.classify({ source_tier: 'green', title: 'פיתוח תוכנה' });
    expect(out.status).toBe('ok');
    expect(out.modelId).toBe('keyword_fallback');
    expect(out.fallbackReason).toContain('timed out');
    expect(out.result?.is_relevant).toBe(true);
  });

  it('an aborted call (not just a slow one) also falls back', async () => {
    const aborted: JevFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        );
      });
    const cls = new KeywordFallbackClassifier(
      new JevClassifier({
        systemOne: createJevSystemOneClient({ apiKey: 'k', timeoutMs: 5, fetchImpl: aborted }),
      }),
      new KeywordClassifier(),
      silentLogger,
    );
    const out = await cls.classify({ source_tier: 'green', title: 'רכש ציוד משרדי' });
    expect(out.fallbackReason).toBeTruthy();
    expect(out.modelId).toBe('keyword_fallback');
  });
});

describe('KeywordClassifier fallback', () => {
  const cls = new KeywordClassifier();

  it.each([
    ['פיתוח מערכת מידע לעירייה', 'software_it'],
    ['רכש ציוד משרדי וריהוט', 'supplies'],
    ['שירותי קייטרינג לכנס', 'food'],
    ['שיפוצים ועבודות איטום', 'construction'],
    ['מכרז פומבי מספר 12', 'other'], // unknown field: still a tender
  ])('"%s" is a tender in field %s', async (title, field) => {
    const out = await cls.classify({ source_tier: 'green', title });
    expect(out.result).toMatchObject({ is_relevant: true, category: field });
    expect(isDigestEligible(out, DEFAULT_JEV_MIN_CONFIDENCE)).toBe(true);
  });

  it.each(['ביטול מכרז לשירותי ניקיון', 'הודעה על זכייה - גינון', 'התקשרות בפטור ממכרז'])(
    '"%s" is not open to bids',
    async (title) => {
      const out = await cls.classify({ source_tier: 'green', title });
      expect(out.result).toMatchObject({ is_relevant: false, category: 'other' });
    },
  );
});

describe('KeywordFallbackClassifier', () => {
  it('falls back on provider errors and never throws', async () => {
    const cls = new KeywordFallbackClassifier(
      new JevClassifier({
        systemOne: async () => {
          throw new Error('connect ECONNREFUSED');
        },
      }),
      new KeywordClassifier(),
      silentLogger,
    );
    const out = await cls.classify({ source_tier: 'green', title: 'פיתוח תוכנה' });
    expect(out.status).toBe('ok');
    expect(out.modelId).toBe('keyword_fallback');
    expect(out.fallbackReason).toContain('ECONNREFUSED');
    expect(out.result?.is_relevant).toBe(true);
  });

  it('falls back when the api key is missing', async () => {
    const cls = new KeywordFallbackClassifier(
      new JevClassifier({
        systemOne: createJevSystemOneClient({
          fetchImpl: async () => ({ status: 200, json: async () => ({}) }),
        }),
      }),
      new KeywordClassifier(),
      silentLogger,
    );
    const out = await cls.classify({ source_tier: 'green', title: 'רכש ציוד משרדי' });
    expect(out.fallbackReason).toContain('TYPESAFE_API_KEY');
    expect(out.result?.is_relevant).toBe(true);
  });
});
