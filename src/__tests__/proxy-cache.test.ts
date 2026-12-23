import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { runInNewContext } from 'node:vm';
import type { CustomModel } from '../proxy';

const requireCjs = createRequire(import.meta.url);
const cryptoStore = requireCjs('../../dist/cryptoStore.js') as {
  configureCredentialDirectory: (directory: string) => void;
  encryptString: (plainText: string) => string;
  decryptModels: (models: unknown) => unknown;
  removePlaintextBackup: (filePath: string) => boolean;
};
const modelStore = requireCjs('../../dist/modelStore.js');
const schemaValidator = requireCjs('../../dist/schemaValidator.js');
const compiledProxy = fs.readFileSync(path.resolve(__dirname, '../../dist/proxy.js'), 'utf8');

interface ProxyCacheExports {
  loadCustomModels: () => CustomModel[];
  invalidateCustomModelsCache: () => void;
}

function loadIsolatedProxy(homeDir: string, readModelConfigSpy: ReturnType<typeof vi.fn>): ProxyCacheExports {
  const deps: Record<string, unknown> = {
    http,
    https,
    fs,
    path,
    'electron-log': { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    electron: { app: { getPath: () => homeDir } },
    './cryptoStore': cryptoStore,
    './modelStore': { ...modelStore, readModelConfig: readModelConfigSpy },
    './schemaValidator': schemaValidator,
    './proxy/shared': {
      modelToolCallIds: new Map(),
      modelReasoningContent: new Map(),
      activeStreamContexts: new Map(),
      translatedToolCalls: new Map(),
      stateTimestamps: new Map(),
      startCleanupInterval: vi.fn(),
      stopCleanupInterval: vi.fn(),
      recordOfficialQuota: vi.fn(),
    },
    './proxy/modelUtils': {},
    './proxy/cloudCodeRouting': {},
    './proxy/modelCatalog': {},
    './modelIdentity': {},
    './proxy/customRequest': { runCustomModelRequest: vi.fn(), getProxyMetrics: vi.fn(), stopCustomRequests: vi.fn() },
    './proxy/modelSync': { syncAiStudioModelsOnStartup: () => Promise.resolve() },
    './proxy/listen': {},
    './proxy/subagentRouting': { subagentRouting: { clear: vi.fn() } },
    './proxy/subagentModels': {},
    './proxy/loopbackSecurity': {},
    './proxy/nativeSubagentResponse': {},
    './proxy/googlePoolFailover': {},
  };
  const mod = { exports: {} as ProxyCacheExports };
  runInNewContext(compiledProxy, {
    exports: mod.exports,
    module: mod,
    Buffer,
    URL,
    console,
    process,
    setTimeout,
    clearTimeout,
    AbortController,
    require: (id: string) => {
      if (!Object.hasOwn(deps, id)) throw new Error(`Unexpected dependency: ${id}`);
      return deps[id];
    },
  });
  return mod.exports;
}

function makeEncryptedModel(index: number) {
  return {
    name: `models/cache-test-model-${index}`,
    displayName: `Model ${index}`,
    description: `Test model ${index}`,
    provider: 'openai',
    apiFormat: 'openai',
    apiKey: cryptoStore.encryptString(`secret-key-${index}`),
    encrypted: true,
    apiUrl: 'http://127.0.0.1:2048/v1/chat/completions',
    externalModelName: `model-${index}`,
    customHeaders: { 'X-Test-Header': cryptoStore.encryptString(`header-val-${index}`) },
    encryptedHeaders: true,
    maxRetries: 2,
    enabled: true,
  };
}

describe('loadCustomModels caching and latency benchmark', () => {
  let tempRoot: string;
  let configDir: string;
  let configPath: string;
  let proxyModule: ProxyCacheExports;
  let readModelConfigSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-proxy-cache-'));
    configDir = path.join(tempRoot, '.gemini', 'antigravity');
    fs.mkdirSync(configDir, { recursive: true });
    cryptoStore.configureCredentialDirectory(configDir);
    configPath = path.join(configDir, 'custom_models.json');
    readModelConfigSpy = vi.fn((...args: unknown[]) => modelStore.readModelConfig(...args));
    proxyModule = loadIsolatedProxy(tempRoot, readModelConfigSpy);
    proxyModule.invalidateCustomModelsCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    proxyModule.invalidateCustomModelsCache();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  });

  it('caches parsed and decrypted models by (filePath, mtimeMs, size) and avoids redundant disk reads', () => {
    const models = [makeEncryptedModel(1), makeEncryptedModel(2)];
    fs.writeFileSync(configPath, JSON.stringify({ models }, null, 2), 'utf8');

    const first = proxyModule.loadCustomModels();
    expect(first).toHaveLength(2);
    expect(first[0].apiKey).toBe('secret-key-1');
    expect(readModelConfigSpy).toHaveBeenCalledTimes(1);

    readModelConfigSpy.mockClear();
    const second = proxyModule.loadCustomModels();
    const third = proxyModule.loadCustomModels();
    expect(second).toHaveLength(2);
    expect(third).toHaveLength(2);
    expect(second[0].apiKey).toBe('secret-key-1');
    expect(second).not.toBe(first);
    expect(readModelConfigSpy).not.toHaveBeenCalled();
  });

  it('invalidates cache when custom_models.json changes on disk or invalidateCustomModelsCache() is called', () => {
    fs.writeFileSync(configPath, JSON.stringify({ models: [makeEncryptedModel(1)] }, null, 2), 'utf8');
    expect(proxyModule.loadCustomModels()).toHaveLength(1);

    fs.writeFileSync(
      configPath,
      JSON.stringify({ models: [makeEncryptedModel(1), makeEncryptedModel(2), makeEncryptedModel(3)] }, null, 2),
      'utf8',
    );
    const reloaded = proxyModule.loadCustomModels();
    expect(reloaded).toHaveLength(3);
    expect(reloaded[2].apiKey).toBe('secret-key-3');

    readModelConfigSpy.mockClear();
    proxyModule.invalidateCustomModelsCache();
    proxyModule.loadCustomModels();
    expect(readModelConfigSpy).toHaveBeenCalledTimes(1);
  });

  it('benchmark: cached loadCustomModels significantly reduces per-request overhead vs uncached reload', () => {
    const models = Array.from({ length: 40 }, (_, i) => makeEncryptedModel(i));
    fs.writeFileSync(configPath, JSON.stringify({ models }, null, 2), 'utf8');

    proxyModule.loadCustomModels();
    const iterations = 25;

    const coldStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      proxyModule.invalidateCustomModelsCache();
      proxyModule.loadCustomModels();
    }
    const coldMs = performance.now() - coldStart;

    proxyModule.loadCustomModels();
    const warmStart = performance.now();
    for (let i = 0; i < iterations; i++) {
      proxyModule.loadCustomModels();
    }
    const warmMs = performance.now() - warmStart;

    console.info(
      `[Benchmark] loadCustomModels (${iterations}x 40 encrypted models): cold=${coldMs.toFixed(1)}ms (${(coldMs / iterations).toFixed(2)}ms/req), cached=${warmMs.toFixed(2)}ms (${(warmMs / iterations).toFixed(3)}ms/req), speedup=${(coldMs / Math.max(warmMs, 0.01)).toFixed(1)}x`,
    );
    expect(warmMs).toBeLessThan(coldMs / 3);
    expect(warmMs / iterations).toBeLessThan(2);
  }, 15_000);

  it('verifies user custom_models.json has no timeout or idleTimeout fields when present', () => {
    const userConfigPath = path.join(os.homedir(), '.gemini', 'antigravity', 'custom_models.json');
    if (!fs.existsSync(userConfigPath)) return;
    const raw = JSON.parse(fs.readFileSync(userConfigPath, 'utf8'));
    const list: Record<string, unknown>[] = Array.isArray(raw) ? raw : Array.isArray(raw?.models) ? raw.models : [];
    for (const entry of list) {
      expect(entry).not.toHaveProperty('timeout');
      expect(entry).not.toHaveProperty('idleTimeout');
    }
  });
});
