/**
 * What a classification means. v1 judged relevance to software vendors; v2
 * names the field of work of any tender. Change it whenever the prompt or the
 * categories change meaning: open tenders are then classified again.
 */
export const PROMPT_VERSION = 'v2';

/**
 * tender_classifications.input_hash for the current version. It carries the
 * version, so every release sees only the verdicts it understands: this one
 * ignores v1 rows (keyed by the bare content hash), and after a rollback the
 * v1 release ignores these. Never write the bare content hash.
 */
export const classificationKey = (contentHash: string): string =>
  `${PROMPT_VERSION}:${contentHash}`;
