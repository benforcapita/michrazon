import { describe, expect, it } from 'vitest';
import { loadConfig } from '@michrazon/core';
import { buildWorkerDeps } from '../../apps/worker/src/index';

const BASE = { DB_URL_WORKER: 'postgres://localhost/none', TOKEN_HMAC_SECRET: 's' };
const chat = async (env: Record<string, string>) => {
  const { deps, close } = buildWorkerDeps({ ...BASE, ...env });
  await close();
  return { understand: !!deps.chatUnderstander, match: !!deps.chatMatcher };
};

describe('paid Chat is off unless named', () => {
  it('stays off by default, even when an LLM key is present', async () => {
    expect(loadConfig({})).toMatchObject({
      understandingProvider: 'local',
      matcherProvider: 'local',
    });
    expect(await chat({ LLM_API_KEY: 'k' })).toEqual({ understand: false, match: false });
  });
  it('each step is switched on alone, and needs a key', async () => {
    const LLM_API_KEY = 'k';
    expect(await chat({ UNDERSTANDING_PROVIDER: 'chat' })).toEqual({
      understand: false,
      match: false,
    });
    expect(await chat({ UNDERSTANDING_PROVIDER: 'chat', LLM_API_KEY })).toEqual({
      understand: true,
      match: false,
    });
    expect(await chat({ MATCHER_PROVIDER: 'chat', LLM_API_KEY })).toEqual({
      understand: false,
      match: true,
    });
  });
  it('rejects unknown values', () => {
    expect(() => loadConfig({ MATCHER_PROVIDER: 'gpt' })).toThrow(/MATCHER_PROVIDER/);
    expect(() => loadConfig({ UNDERSTANDING_PROVIDER: 'on' })).toThrow(/UNDERSTANDING_PROVIDER/);
  });
});
