import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

vi.mock('electron-log', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { configureCredentialDirectory, decryptString, encryptString } from '../cryptoStore';
import {
  EXCLUDED_MODEL_PATTERNS,
  isEligibleChatModel,
  mapThinkingLevel,
  syncAiStudioModels,
  syncAiStudioModelsOnStartup,
} from '../proxy/modelSync';

function makeFetchResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('AIStudio2API startup model sync', () => {
  let tempDir: string;
  let configPath: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-model-sync-'));
    configureCredentialDirectory(tempDir);
    configPath = path.join(tempDir, 'custom_models.json');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('filters excluded model categories and allows eligible chat models', () => {
    const excluded = [
      'gemini-2.5-pro-search',
      'gemini-robotics-er-1.5',
      'gemini-omni-1.2-flash',
      'gemini-2.5-flash-tts',
      'imagen-3-image-gen',
      'gemini-nano-banana-3',
      'gemini-nano-banana-2.1',
      'veo-3',
      'gemini-live-2.5-flash',
      'gemini-transcribe-1',
      'lyria-realtime-exp',
      'gemini-decision-2',
      'deep-research-pro-preview',
    ];
    for (const id of excluded) {
      expect(isEligibleChatModel(id)).toBe(false);
    }
    expect(isEligibleChatModel('custom-non-chat', { capabilities: { chat_model: false } })).toBe(false);
    expect(isEligibleChatModel('custom-img-gen', { capabilities: { image_generation: true } })).toBe(false);
    expect(EXCLUDED_MODEL_PATTERNS.length).toBeGreaterThanOrEqual(10);
    expect(isEligibleChatModel('gemini-2.5-pro')).toBe(true);
    expect(isEligibleChatModel('gemini-3-flash-preview')).toBe(true);
  });

  it('maps thinking levels including extra_high -> xhigh', () => {
    expect(mapThinkingLevel('none')).toBe('none');
    expect(mapThinkingLevel('minimal')).toBe('minimal');
    expect(mapThinkingLevel('low')).toBe('low');
    expect(mapThinkingLevel('medium')).toBe('medium');
    expect(mapThinkingLevel('high')).toBe('high');
    expect(mapThinkingLevel('extra_high')).toBe('xhigh');
    expect(mapThinkingLevel('EXTRA_HIGH')).toBe('xhigh');
    expect(mapThinkingLevel('xhigh')).toBe('xhigh');
    expect(mapThinkingLevel('unknown_level')).toBeUndefined();
  });

  it('short-circuits with zero network calls when file is missing or has no AIStudio2API endpoints', async () => {
    const fetchSpy = vi.fn();
    const missingRes = await syncAiStudioModels(configPath, { fetchImpl: fetchSpy as unknown as typeof fetch });
    expect(missingRes).toEqual({ updated: false, added: 0, removed: 0, endpointsChecked: 0, endpointsFailed: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();

    fs.writeFileSync(
      configPath,
      JSON.stringify({
        models: [
          {
            name: 'models/openai-gpt-4o',
            displayName: 'GPT-4o',
            description: 'OpenAI',
            provider: 'openai',
            apiKey: encryptString('sk-test'),
            encrypted: true,
            apiUrl: 'https://api.openai.com/v1/chat/completions',
            externalModelName: 'gpt-4o',
          },
        ],
      }),
      'utf8',
    );
    const nonAiStudioRes = await syncAiStudioModels(configPath, { fetchImpl: fetchSpy as unknown as typeof fetch });
    expect(nonAiStudioRes.endpointsChecked).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('adds new models, removes removed models, maps extra_high -> xhigh, filters excluded, and avoids double-encryption', async () => {
    const encryptedKey = encryptString('my-aistudio-secret');
    const encryptedHeader = encryptString('true');
    const existingNonAiStudio = {
      name: 'models/custom-other',
      displayName: 'Other Model',
      description: 'Keep me',
      provider: 'openai',
      apiKey: encryptString('other-secret'),
      encrypted: true,
      apiUrl: 'https://other.example.com/v1/chat/completions',
      externalModelName: 'other-1',
    };
    const existingRemoved = {
      name: 'models/aistudio2api-local-old-model',
      displayName: 'Old Model (Local)',
      description: 'AIStudio2API Local',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: encryptedKey,
      encrypted: true,
      customHeaders: { 'ngrok-skip-browser-warning': encryptedHeader },
      encryptedHeaders: true,
      apiUrl: 'http://127.0.0.1:2048/v1/chat/completions',
      externalModelName: 'old-model',
      maxRetries: 2,
    };
    fs.writeFileSync(configPath, JSON.stringify({ models: [existingNonAiStudio, existingRemoved] }, null, 2), 'utf8');

    const seenAuthHeaders: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      expect(url).toBe('http://127.0.0.1:2048/v1/models');
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(headers.get('authorization') || '');
      return makeFetchResponse({
        data: [
          {
            id: 'gemini-3-pro',
            thinking_levels: ['low', 'extra_high'],
            context_window: 1000000,
            max_output_tokens: 65536,
          },
          {
            id: 'gemini-2.5-flash-tts',
          },
          {
            id: 'gemini-3-pro-search',
          },
        ],
      });
    });

    const onUpdated = vi.fn();
    const result = await syncAiStudioModels(configPath, {
      fetchImpl: fetchMock as unknown as typeof fetch,
      onUpdated,
    });

    expect(result.updated).toBe(true);
    expect(result.endpointsChecked).toBe(1);
    expect(result.endpointsFailed).toBe(0);
    expect(result.added).toBe(2);
    expect(result.removed).toBe(1);
    expect(onUpdated).toHaveBeenCalledTimes(1);
    expect(seenAuthHeaders).toEqual(['Bearer my-aistudio-secret']);

    const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const models: Record<string, unknown>[] = saved.models;
    // Non-AIStudio model preserved verbatim without double-encryption
    const preserved = models.find((m) => m.name === 'models/custom-other');
    expect(preserved).toBeDefined();
    expect(preserved?.apiKey).toBe(existingNonAiStudio.apiKey);

    // Old model removed, excluded models not added
    expect(models.some((m) => m.externalModelName === 'old-model')).toBe(false);
    expect(models.some((m) => String(m.externalModelName).includes('tts'))).toBe(false);
    expect(models.some((m) => String(m.externalModelName).includes('-search'))).toBe(false);

    // New models added with low and xhigh (mapped from extra_high), no timeout/idleTimeout, encrypted credentials intact
    const synced = models.filter((m) => m.externalModelName === 'gemini-3-pro');
    expect(synced).toHaveLength(2);
    const efforts = synced.map((m) => m.reasoningEffort).sort();
    expect(efforts).toEqual(['low', 'xhigh']);
    const displays = synced.map((m) => String(m.displayName)).sort();
    expect(displays).toEqual(['Gemini 3 Pro [Low] (Local)', 'Gemini 3 Pro [XHigh] (Local)']);
    for (const entry of synced) {
      expect(entry).not.toHaveProperty('timeout');
      expect(entry).not.toHaveProperty('idleTimeout');
      expect(entry.encrypted).toBe(true);
      expect(String(entry.apiKey)).toMatch(/^(enc:|local-gcm:)/);
      // Must decrypt cleanly to the original secret (not double-encrypted)
      expect(decryptString(String(entry.apiKey))).toBe('my-aistudio-secret');
    }
  });

  it('preserves existing models on network error, non-2xx status, invalid JSON, or empty data', async () => {
    const existing = {
      name: 'models/aistudio2api-local-keep-me',
      displayName: 'Keep Me (Local)',
      description: 'AIStudio2API Local',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: encryptString('secret'),
      encrypted: true,
      apiUrl: 'http://127.0.0.1:2048/v1/chat/completions',
      externalModelName: 'keep-me',
    };
    const initialContent = JSON.stringify({ models: [existing] }, null, 2);
    fs.writeFileSync(configPath, initialContent, 'utf8');

    const failureModes: Array<() => Promise<Response>> = [
      () => Promise.reject(new Error('ECONNREFUSED')),
      () => Promise.resolve(makeFetchResponse({ error: 'down' }, 503)),
      () => Promise.resolve(makeFetchResponse('not-valid-json', 200)),
      () => Promise.resolve(makeFetchResponse({ data: [] }, 200)),
    ];

    for (const mode of failureModes) {
      const onUpdated = vi.fn();
      const res = await syncAiStudioModels(configPath, {
        fetchImpl: vi.fn(mode) as unknown as typeof fetch,
        onUpdated,
      });
      expect(res.updated).toBe(false);
      expect(res.endpointsFailed).toBe(1);
      expect(onUpdated).not.toHaveBeenCalled();
      expect(fs.readFileSync(configPath, 'utf8')).toBe(initialContent);
    }
  });

  it('honors AbortSignal cancellation and never writes after abort', async () => {
    const existing = {
      name: 'models/aistudio2api-local-keep-me',
      displayName: 'Keep Me (Local)',
      description: 'AIStudio2API Local',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: encryptString('secret'),
      encrypted: true,
      apiUrl: 'http://127.0.0.1:2048/v1/chat/completions',
      externalModelName: 'keep-me',
    };
    const initialContent = JSON.stringify({ models: [existing] }, null, 2);
    fs.writeFileSync(configPath, initialContent, 'utf8');

    const controller = new AbortController();
    controller.abort();

    const onUpdated = vi.fn();
    await expect(
      syncAiStudioModelsOnStartup(configPath, {
        signal: controller.signal,
        fetchImpl: vi.fn(async () => makeFetchResponse({ data: [{ id: 'gemini-3-pro' }] })) as unknown as typeof fetch,
        onUpdated,
      }),
    ).resolves.toBeUndefined();

    expect(onUpdated).not.toHaveBeenCalled();
    expect(fs.readFileSync(configPath, 'utf8')).toBe(initialContent);
  });

  it('registers proxy/modelSync.js in scripts/deploy.mjs REQUIRED_BUILD_FILES', () => {
    const deployScript = fs.readFileSync(path.resolve(__dirname, '../../scripts/deploy.mjs'), 'utf8');
    expect(deployScript).toMatch(/REQUIRED_BUILD_FILES[\s\S]*['"]proxy\/modelSync\.js['"]/);
  });
});
