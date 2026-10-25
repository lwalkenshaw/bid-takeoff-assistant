import { describe, expect, it } from 'vitest';
import { parseCliOutput, parseModelJson } from '../src/evals/record-with-claude-code';

describe('Claude Code recorder parsing', () => {
  it('reads the result text and model from --output-format json', () => {
    const stdout = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '{"items":[],"notes":["none"]}',
      total_cost_usd: 0.012,
      modelUsage: { 'claude-sonnet-5-5': {} },
    });
    expect(parseCliOutput(stdout)).toEqual({ text: '{"items":[],"notes":["none"]}', model: 'claude-sonnet-5-5', costUsd: 0.012 });
  });

  it('fails loudly when Claude Code reports an error', () => {
    expect(() => parseCliOutput(JSON.stringify({ is_error: true, result: 'not logged in' }))).toThrow(/not logged in/);
  });

  it('strips code fences and stray prose around the JSON', () => {
    expect(parseModelJson('```json\n{"items":[],"notes":[]}\n```')).toEqual({ items: [], notes: [] });
    expect(parseModelJson('Here you go: {"items":[],"notes":[]}')).toEqual({ items: [], notes: [] });
  });

  it('refuses output with no JSON object', () => {
    expect(() => parseModelJson('I could not read this document.')).toThrow(/No JSON object/);
  });
});
