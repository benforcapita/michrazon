import { describe, expect, it } from 'vitest';
import { score, value, type Judgment } from '../../../scripts/match-eval/metrics';

const judgments = new Map<string, Judgment>([
  ['want', { label: 'want', eligible: true }],
  ['maybe', { label: 'maybe', eligible: true }],
  ['no', { label: 'no', eligible: true }],
  ['unclear', { label: 'insufficient', eligible: true }],
  ['closed', { label: 'want', eligible: false }],
  ['blank', { label: null, eligible: true }],
]);

describe('offline eval metrics', () => {
  it('counts judged returned items, not empty slots, and shows maybe sensitivity', () => {
    const ranking = ['no', 'unclear', 'want', 'maybe', 'blank'];
    const strict = score(ranking, judgments, 'strict');
    expect(strict.p5).toEqual({ numerator: 1, denominator: 3 });
    expect(strict.r20).toEqual({ numerator: 1, denominator: 1 });
    expect(value(strict.ndcg10)).toBe(0.5);
    expect(strict.unjudged).toBe(2);
    const inclusive = score(ranking, judgments, 'include-maybe');
    expect(inclusive.p5).toEqual({ numerator: 2, denominator: 3 });
    expect(inclusive.r20).toEqual({ numerator: 2, denominator: 2 });
    expect(value(inclusive.ndcg10)).toBeLessThan(1);
  });

  it('counts a miss only for an empty ranked list with an eligible positive', () => {
    expect(score([], judgments, 'strict').missed).toEqual({ numerator: 1, denominator: 1 });
    const unknown = new Map<string, Judgment>([['blank', { label: null, eligible: true }]]);
    const unlabeled = score(['blank'], unknown, 'strict');
    expect(value(unlabeled.p5)).toBeNull();
    expect(value(unlabeled.r20)).toBeNull();
    expect(value(unlabeled.missed)).toBeNull();
  });

  it('counts repeated and ineligible items as violations without giving relevance credit', () => {
    const report = score(['closed', 'closed'], judgments, 'strict');
    expect(report.p20).toEqual({ numerator: 0, denominator: 1 });
    expect(report.violations).toBe(2);
  });
});
