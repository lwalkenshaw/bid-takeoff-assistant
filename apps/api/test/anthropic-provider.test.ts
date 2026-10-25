import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { AnthropicProvider, type MessagesClient } from '../src/extraction/providers';

const fixture = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, '../../../fixtures/llm/48c79e3e2e269c1b.takeoff-extract@1.claude-sonnet-5-5.json'),
    'utf8',
  ),
);

const input = { documentSha256: 'abc', pages: [{ page: 1, text: 'R-1 roof panels 12450 SF', method: 'text' as const, ocrConfidence: null }] };

function fakeClient(reply: Partial<Anthropic.Message>) {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client: MessagesClient = {
    messages: {
      create: async (params) => {
        calls.push(params);
        return { stop_reason: 'tool_use', content: [], ...reply } as Anthropic.Message;
      },
    },
  };
  return { client, calls };
}

const toolUse = (inputValue: unknown) => ({ type: 'tool_use', id: 't1', name: 'record_takeoff', input: inputValue });

describe('AnthropicProvider', () => {
  it('sends a request current models accept: auto tool choice, no temperature', async () => {
    const { client, calls } = fakeClient({ content: [toolUse(fixture.response)] as Anthropic.ContentBlock[] });
    await new AnthropicProvider('key', 'claude-sonnet-5-5', client).extract(input);

    expect(calls).toHaveLength(1);
    expect(calls[0].tool_choice).toEqual({ type: 'auto' });
    expect(calls[0]).not.toHaveProperty('temperature');
    expect(calls[0].tools?.[0]).toMatchObject({ name: 'record_takeoff' });
  });

  it('returns the validated tool input, ignoring thinking blocks before it', async () => {
    const content = [{ type: 'thinking', thinking: '', signature: 's' }, toolUse(fixture.response)];
    const { client } = fakeClient({ content: content as Anthropic.ContentBlock[] });
    const result = await new AnthropicProvider('key', 'm', client).extract(input);
    expect(result.items).toHaveLength(fixture.response.items.length);
  });

  it('fails loudly when the model answers in text instead of calling the tool', async () => {
    const { client } = fakeClient({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Here are the items' }] as Anthropic.ContentBlock[] });
    await expect(new AnthropicProvider('key', 'm', client).extract(input)).rejects.toThrow('did not call record_takeoff');
  });

  it('fails loudly on truncation and on refusal', async () => {
    const truncated = fakeClient({ stop_reason: 'max_tokens' });
    await expect(new AnthropicProvider('key', 'm', truncated.client).extract(input)).rejects.toThrow('truncated');
    const refused = fakeClient({ stop_reason: 'refusal' });
    await expect(new AnthropicProvider('key', 'm', refused.client).extract(input)).rejects.toThrow('declined');
  });

  it('rejects a tool call whose input does not match the schema', async () => {
    const { client } = fakeClient({ content: [toolUse({ items: 'not a list' })] as Anthropic.ContentBlock[] });
    await expect(new AnthropicProvider('key', 'm', client).extract(input)).rejects.toThrow();
  });
});
