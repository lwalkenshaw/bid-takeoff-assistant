import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RecordedProvider } from '../src/extraction/providers';
import { runEval } from '../src/evals/eval-lib';

const repoRoot = path.resolve(__dirname, '..', '..', '..');

/**
 * Regression gate: replays recorded model responses over snapshotted page text, so it is
 * deterministic, offline and free. A prompt or validation change that lets a wrong item
 * through unflagged fails this test.
 */
describe('guardrails on seeded failures (replay)', () => {
  it('meets recall and lets no wrong item through silently', async () => {
    const summary = await runEval({
      repoRoot,
      // The seeded fixtures contain deliberate model mistakes, so this pins the guardrail behaviour
      // regardless of what a real recording in fixtures/llm returns.
      provider: new RecordedProvider('replay', path.join(repoRoot, 'fixtures', 'seeded'), 'claude-sonnet-5-5'),
      validation: { ocrLowConfidence: 85, modelLowConfidence: 0.7 },
    });
    expect(summary.totals.silentErrors).toBe(0);
    expect(summary.totals.recall).toBeGreaterThanOrEqual(0.75);
    expect(summary.passed).toBe(true);
  });
});
