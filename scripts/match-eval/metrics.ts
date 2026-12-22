export const LABELS = ['want', 'maybe', 'no', 'insufficient'] as const;
export type Label = (typeof LABELS)[number];
export type Mode = 'strict' | 'include-maybe';

export interface Judgment {
  label: Label | null;
  eligible: boolean;
}

export interface Ratio {
  numerator: number;
  denominator: number;
}

export const value = ({ numerator, denominator }: Ratio): number | null =>
  denominator ? numerator / denominator : null;

function gain(judgment: Judgment | undefined, mode: Mode): number {
  if (!judgment?.eligible) return 0;
  return judgment.label === 'want' ? 2 : mode === 'include-maybe' && judgment.label === 'maybe' ? 1 : 0;
}

function judged(judgment: Judgment | undefined): boolean {
  return judgment != null && (!judgment.eligible ||
    (judgment.label != null && judgment.label !== 'insufficient'));
}

function dcg(gains: number[]): number {
  return gains.slice(0, 10).reduce((sum, g, i) => sum + g / Math.log2(i + 2), 0);
}

export function score(ranked: string[], judgments: ReadonlyMap<string, Judgment>, mode: Mode) {
  const gainAt = (id: string) => gain(judgments.get(id), mode);
  const unique = [...new Set(ranked)];
  const precision = (n: number): Ratio => ({
    numerator: unique.slice(0, n).filter((id) => gainAt(id) > 0).length,
    denominator: unique.slice(0, n).filter((id) => judged(judgments.get(id))).length,
  });
  const ideal = [...judgments.values()].map((j) => gain(j, mode)).filter((g) => g > 0).sort((a, b) => b - a);
  return {
    p5: precision(5),
    p20: precision(20),
    r20: { numerator: precision(20).numerator, denominator: ideal.length },
    ndcg10: { numerator: dcg(unique.map(gainAt)), denominator: dcg(ideal) },
    missed: { numerator: Number(unique.length === 0 && ideal.length > 0), denominator: Number(ideal.length > 0) },
    shown: Math.min(ranked.length, 20),
    unjudged: unique.slice(0, 20).filter((id) => !judged(judgments.get(id))).length,
    violations: ranked.length - unique.length + unique.filter((id) => judgments.get(id)?.eligible === false).length,
  };
}

export const metricNames = ['p5', 'p20', 'r20', 'ndcg10', 'missed'] as const;
