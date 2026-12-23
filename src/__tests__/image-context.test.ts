import { describe, expect, it } from 'vitest';
import { applyRequestOptions, trimContext, type GeminiBody } from '../proxy/requestOptions';
import type { CustomModel } from '../proxy';

describe('image context budgeting', () => {
  it.each(['inlineData', 'fileData'] as const)(
    'budgets %s images independently of base64 size and preserves bytes',
    (field) => {
      for (const size of [100, 1024 * 1024]) {
        const data = 'a'.repeat(size);
        const part =
          field === 'inlineData'
            ? { inlineData: { mimeType: 'image/png', data } }
            : { fileData: { mimeType: 'image/png', fileUri: `data:image/png;base64,${data}` } };
        const body: GeminiBody = { contents: [{ role: 'user', parts: [{ text: 'Describe this image.' }, part] }] };
        const snapshot = JSON.stringify(body);

        const result = trimContext(body, 4096, 1024);

        expect(result.contents).toEqual(body.contents);
        expect(result.contents?.[0].parts?.[1]).toEqual(part);
        expect(JSON.stringify(body)).toBe(snapshot);
      }
    },
  );

  it('recognizes data image URLs without relying on their declared MIME type', () => {
    const body: GeminiBody = {
      contents: [{ role: 'user', parts: [{ fileData: { fileUri: `data:image/png;base64,${'a'.repeat(100_000)}` } }] }],
    };
    expect(trimContext(body, 6000).contents).toEqual(body.contents);
  });

  it('still reserves output tokens and rejects a latest image turn that exceeds the budget', () => {
    const body: GeminiBody = {
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: 'aGVsbG8=' } }] }],
    };
    expect(() => trimContext(body, 4096, 3072)).toThrow(/latest turn/);
  });

  it('drops an old image turn together with its tool exchange and leaves the input unchanged', () => {
    const body: GeminiBody = {
      contents: [
        { role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: 'old-image' } }] },
        { role: 'model', parts: [{ functionCall: { name: 'inspect', args: {} } }] },
        { role: 'user', parts: [{ functionResponse: { name: 'inspect', response: { ok: true } } }] },
        { role: 'model', parts: [{ text: 'The old image shows a tree.' }] },
        {
          role: 'user',
          parts: [{ text: 'What about this image?' }, { inlineData: { mimeType: 'image/png', data: 'new-image' } }],
        },
      ],
    };
    const snapshot = structuredClone(body);

    expect(trimContext(body, 4096, 2200).contents).toEqual(body.contents?.slice(4));
    expect(body).toEqual(snapshot);
  });

  it.each([
    { contents: [{ role: 'user', parts: [{ text: 'x'.repeat(30_000) }] }] },
    {
      systemInstruction: { parts: [{ text: 'x'.repeat(30_000) }] },
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
    },
    { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'text/plain', data: 'x'.repeat(30_000) } }] }] },
    {
      contents: [
        {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: 'inspect',
                args: { inlineData: { mimeType: 'image/png', data: 'x'.repeat(30_000) } },
              },
            },
          ],
        },
      ],
    },
  ])('does not exempt text, system instructions, non-image data or tool arguments from the budget', (body) => {
    expect(() => trimContext(body, 6000)).toThrow(/latest turn/);
  });

  it.each([
    ['application/pdf', 'application/pdf'],
    ['application/pdf; charset=binary', 'application/pdf'],
    ['audio/mpeg', 'audio/mpeg'],
    ['video/mp4', 'video/mp4'],
    ['application/octet-stream', 'application/octet-stream'],
  ] as const)('budgets %s binary attachments at a fixed token count without mutating input', (declaredMime, dataMime) => {
    const data = 'A'.repeat(200_000);
    for (const part of [
      { inlineData: { mimeType: declaredMime, data } },
      { fileData: { mimeType: declaredMime, fileUri: `data:${dataMime};base64,${data}` } },
      { fileData: { fileUri: `data:${dataMime};base64,${data}` } },
    ]) {
      const body: GeminiBody = {
        contents: [
          { role: 'user', parts: [{ text: 'Analyze attachment.' }, part] },
          {
            role: 'user',
            parts: [{ functionResponse: { name: 'fetch_file', response: { ok: true }, parts: [part] } }],
          },
        ],
      };
      const snapshot = structuredClone(body);
      const result = trimContext(body, 4096, 1024);
      expect(result.contents).toEqual(body.contents);
      expect(body).toEqual(snapshot);
    }
  });

  it('rejects a latest binary attachment turn when remaining budget is below ESTIMATED_BINARY_TOKENS', () => {
    const body: GeminiBody = {
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'application/pdf', data: 'JVBERi0xLjQ=' } }] }],
    };
    expect(() => trimContext(body, 4096, 3072)).toThrow(/latest turn/);
  });

  it.each(['application/json', 'application/xml', 'text/javascript'])('continues counting %s inlineData by UTF-8 length', (mimeType) => {
    const body: GeminiBody = {
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType, data: 'x'.repeat(30_000) } }] }],
    };
    expect(() => trimContext(body, 6000)).toThrow(/latest turn/);
  });
});

describe('applyRequestOptions Anthropic thinking sampling cleanup', () => {
  const anthropicModel: CustomModel = {
    name: 'models/claude-thinking',
    displayName: 'Claude Thinking',
    description: '',
    provider: 'anthropic',
    apiKey: 'test-key',
    apiUrl: 'https://api.anthropic.com/v1/messages',
    externalModelName: 'claude-sonnet-4',
    thinkingBudget: 2048,
    maxOutputTokens: 4096,
  };

  it('deletes temperature, top_p, and top_k when enabling Anthropic thinking', () => {
    const result = applyRequestOptions(
      { max_tokens: 4096, temperature: 0.5, top_p: 0.9, top_k: 40 },
      anthropicModel,
      'anthropic',
      true,
    );
    expect(result.thinking).toEqual({ type: 'enabled', budget_tokens: 2048 });
    expect(result.temperature).toBeUndefined();
    expect(result.top_p).toBeUndefined();
    expect(result.top_k).toBeUndefined();
  });

  it('preserves top_p and top_k when Anthropic thinking is disabled (thinkingBudget=0)', () => {
    const result = applyRequestOptions(
      { max_tokens: 4096, temperature: 0.5, top_p: 0.9, top_k: 40 },
      { ...anthropicModel, thinkingBudget: 0 },
      'anthropic',
      false,
    );
    expect(result.thinking).toEqual({ type: 'disabled' });
    expect(result.top_p).toBe(0.9);
    expect(result.top_k).toBe(40);
  });
});
