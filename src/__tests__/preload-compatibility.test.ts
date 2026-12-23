import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { customGroupKey } from '../proxy/modelCatalog';
import { planRuntimePatch } from '../../scripts/runtime-patch.mjs';

const preload = ts.transpileModule(readFileSync(path.resolve('src/customPreload.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const modelsUrl = 'http://localhost:50999/fetchAvailableModels';
const customModel = { name: 'example', displayName: 'Example', externalModelName: 'example-model' };

function createFixture(response: Response, models: unknown[] = [customModel]) {
  let onDomLoaded = () => {};
  const exposeInMainWorld = vi.fn();
  const vendorStorage = Object.freeze({ getItems: vi.fn(), updateItems: vi.fn() });
  const nativeFetch = vi.fn().mockResolvedValue(response);
  const getModels = vi.fn().mockResolvedValue(models);
  const nativeOpen = vi.fn();
  const nativeSend = vi.fn();
  class TestXHR {
    readyState = 0;
    status = 0;
    responseType = '';
    contentType = 'application/json';
    responseText = '{"models":{"existing":{"displayName":"Existing"}}}';
    response: unknown = this.responseText;
    onreadystatechange: ((event: Event) => unknown) | null = null;
    onload: (() => void) | null = null;
    open(...args: unknown[]) {
      nativeOpen(...args);
    }
    send(...args: unknown[]) {
      nativeSend(...args);
    }
    getResponseHeader() {
      return this.contentType;
    }
    complete() {
      this.readyState = 4;
      this.status = 200;
      const result = this.onreadystatechange?.(new Event('readystatechange'));
      this.onload?.();
      return result;
    }
  }
  const window = {
    location: { href: 'http://localhost:54321/', pathname: '/', hash: '' },
    nativeStorage: vendorStorage,
    fetch: nativeFetch as typeof fetch,
    addEventListener: (name: string, callback: () => void) => {
      if (name === 'DOMContentLoaded') onDomLoaded = callback;
    },
  };
  runInNewContext(preload, {
    exports: {},
    require: (id: string) => {
      if (id !== 'electron') throw new Error(`Unexpected preload dependency: ${id}`);
      return {
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke: getModels },
        webFrame: {},
      };
    },
    window,
    document: { querySelectorAll: () => [], getElementById: () => null },
    location: window.location,
    setInterval: vi.fn(),
    XMLHttpRequest: TestXHR,
    URL,
    Request,
    Response,
    console,
  });
  onDomLoaded();
  return { window, nativeFetch, getModels, TestXHR, nativeOpen, nativeSend, exposeInMainWorld, vendorStorage };
}

describe('preload model-response compatibility', () => {
  it('runs with Electron alone and preserves APIs exposed by the vendor preload', () => {
    const fixture = createFixture(new Response());
    expect(fixture.exposeInMainWorld).not.toHaveBeenCalled();
    expect(fixture.window.nativeStorage).toBe(fixture.vendorStorage);
    expect(Object.keys(fixture.window.nativeStorage)).toEqual(['getItems', 'updateItems']);
  });

  it.each(['string', 'URL', 'Request'])('accepts %s fetch input and injects plain JSON model lists', async (kind) => {
    const original = new Response('{"models":{"existing":{"displayName":"Existing"}}}', {
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
    });
    const fixture = createFixture(original);
    const input = kind === 'URL' ? new URL(modelsUrl) : kind === 'Request' ? new Request(modelsUrl) : modelsUrl;
    const result = await fixture.window.fetch(input);
    expect(fixture.nativeFetch).toHaveBeenCalledWith(input, undefined);
    expect(await result.json()).toMatchObject({
      models: { existing: { displayName: 'Existing' }, 'custom-example-model': { displayName: 'Example' } },
    });
    expect(original.bodyUsed).toBe(false);
  });

  it.each([
    'http://localhost:54321/exa.language_server_pb.LanguageServerService/GetAvailableModels',
    'http://localhost:54321/LanguageServerService/GetAvailableModels',
  ])('leaves RPC responses untouched even when labeled JSON: %s', async (url) => {
    const original = new Response('\0\0\0\0\x02{}', { headers: { 'content-type': 'application/json' } });
    const clone = vi.spyOn(original, 'clone');
    const fixture = createFixture(original);
    expect(await fixture.window.fetch(url)).toBe(original);
    expect(clone).not.toHaveBeenCalled();
    expect(fixture.getModels).not.toHaveBeenCalled();
    expect(original.bodyUsed).toBe(false);
  });

  it.each(['application/connect+json', 'application/proto', 'application/json-seq', 'text/event-stream', ''])(
    'does not read, clone, or replace a %s response',
    async (contentType) => {
      const original = new Response('protocol frame', { headers: { 'content-type': contentType } });
      const clone = vi.spyOn(original, 'clone');
      const fixture = createFixture(original);
      expect(await fixture.window.fetch(modelsUrl)).toBe(original);
      expect(clone).not.toHaveBeenCalled();
      expect(fixture.getModels).not.toHaveBeenCalled();
      expect(original.bodyUsed).toBe(false);
    },
  );

  it('preserves invalid JSON and its unread original body', async () => {
    const original = new Response('not valid JSON', { headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original);
    expect(await fixture.window.fetch(modelsUrl)).toBe(original);
    expect(original.bodyUsed).toBe(false);
    expect(await original.text()).toBe('not valid JSON');
  });

  it('passes unrelated URLs and unsuccessful responses through', async () => {
    const original = new Response('forbidden', { status: 403, headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original);
    expect(await fixture.window.fetch(modelsUrl)).toBe(original);
    expect(await fixture.window.fetch(new URL('http://localhost:54321/health'))).toBe(original);
    expect(fixture.getModels).not.toHaveBeenCalled();
  });

  it('preserves the fetch rejection when the request fails', async () => {
    const fixture = createFixture(new Response());
    const failure = new TypeError('Network request failed');
    fixture.nativeFetch.mockRejectedValue(failure);
    await expect(fixture.window.fetch(new URL(modelsUrl))).rejects.toBe(failure);
  });

  it('preserves omitted and explicit synchronous XHR open modes', () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    xhr.open('GET', modelsUrl);
    expect(fixture.nativeOpen).toHaveBeenLastCalledWith('GET', modelsUrl, true, undefined, undefined);
    xhr.open('GET', modelsUrl, false);
    expect(fixture.nativeOpen).toHaveBeenLastCalledWith('GET', modelsUrl, false, undefined, undefined);
  });

  it('never replaces a Connect-RPC XHR event handler', () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    const onReady = vi.fn();
    xhr.onreadystatechange = onReady;
    xhr.open('POST', 'http://localhost:54321/exa.language_server_pb.LanguageServerService/GetAvailableModels');
    xhr.send();
    expect(xhr.onreadystatechange).toBe(onReady);
    expect(fixture.getModels).not.toHaveBeenCalled();
  });

  it.each([
    { contentType: 'application/connect+json', responseType: '' },
    { contentType: 'text/event-stream', responseType: '' },
    { contentType: 'application/json', responseType: 'arraybuffer' },
    { contentType: 'application/json', responseType: 'json' },
  ])('does not read unsupported XHR responses and preserves native event order: %j', (options) => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    Object.assign(xhr, options);
    const readText = vi.fn(() => {
      throw new Error('Unsupported responseText access');
    });
    Object.defineProperty(xhr, 'responseText', { get: readText });
    const events: string[] = [];
    xhr.onreadystatechange = () => events.push('readystatechange');
    xhr.onload = () => events.push('load');
    xhr.open('GET', modelsUrl);
    xhr.send();
    expect(xhr.complete()).toBeUndefined();
    expect(events).toEqual(['readystatechange', 'load']);
    expect(readText).not.toHaveBeenCalled();
  });

  it('injects cached XHR JSON without delaying readystatechange behind load', async () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    const events: string[] = [];
    xhr.onreadystatechange = () => events.push('readystatechange');
    xhr.onload = () => events.push('load');
    xhr.open('GET', modelsUrl);
    xhr.send();
    await new Promise((resolve) => setImmediate(resolve));
    xhr.complete();
    expect(JSON.parse(xhr.responseText)).toMatchObject({
      models: { existing: { displayName: 'Existing' }, 'custom-example-model': { displayName: 'Example' } },
    });
    expect(events).toEqual(['readystatechange', 'load']);
  });

  it('keeps synchronous XHR completion synchronous when the model cache is empty', () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    const original = xhr.responseText;
    const onReady = vi.fn();
    xhr.onreadystatechange = onReady;
    xhr.open('GET', modelsUrl, false);
    xhr.send();
    expect(xhr.complete()).toBeUndefined();
    expect(onReady).toHaveBeenCalledOnce();
    expect(fixture.getModels).not.toHaveBeenCalled();
    expect(xhr.responseText).toBe(original);
  });

  it.each(['fetch', 'xhr'])('preserves authoritative proxy effort variants without duplicate injection through %s', async (transport) => {
    const models = ['low', 'medium', 'high'].map((effort, index) => ({
      ...customModel, name: `models/effort-${effort}`, displayName: `Example ${effort}`,
      nativeCatalogId: `custom-effort-${effort}-identity`, nativeModelId: `MODEL_PLACEHOLDER_M${30 + index}`,
      nativePickerAvailable: true,
    }));
    const catalog = { models: Object.fromEntries(models.map((model) => [model.nativeCatalogId, {
      displayName: model.displayName, model: model.nativeModelId,
      supportsImages: true, maxTokens: 32000, quotaInfo: { remainingFraction: 0.25 },
    }])) };
    const responseText = JSON.stringify(catalog);
    const original = new Response(responseText, { headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original, models);
    if (transport === 'fetch') {
      const response = await fixture.window.fetch(modelsUrl);
      expect(response).toBe(original);
      expect(await response.json()).toEqual(catalog);
    } else {
      const xhr = new fixture.TestXHR();
      xhr.responseText = responseText;
      xhr.open('GET', modelsUrl);
      xhr.send();
      await new Promise((resolve) => setImmediate(resolve));
      xhr.complete();
      expect(xhr.responseText).toBe(responseText);
    }
  });

  it('uses IPC-assigned identities and never guesses for an unavailable native picker slot', async () => {
    const fixture = createFixture(new Response('{"models":{}}', { headers: { 'content-type': 'application/json' } }), [
      { ...customModel, nativeCatalogId: 'custom-assigned-id', nativeModelId: 'MODEL_PLACEHOLDER_M640', nativePickerAvailable: true },
      { ...customModel, name: 'overflow', nativeCatalogId: 'custom-overflow', nativePickerAvailable: false },
    ]);
    const result = await (await fixture.window.fetch(modelsUrl)).json();
    expect(Object.keys(result.models)).toEqual(['custom-assigned-id']);
    expect(result.models['custom-assigned-id'].model).toBe('MODEL_PLACEHOLDER_M640');
  });

  it.each(['fetch', 'xhr'])('preserves calculated checkpoint policy and real model limits in %s fallback', async (transport) => {
    const nativeModelExperiments = {
      experiments: { CASCADE_USE_EXPERIMENT_CHECKPOINTER: { stringValue: JSON.stringify({
        useLastPlannerModel: true, maxOutputTokens: 8192, maxTokenLimit: 75784, tokenThreshold: 68000,
      }) } },
    };
    const fixture = createFixture(new Response('{"models":{}}', { headers: { 'content-type': 'application/json' } }), [{
      ...customModel, nativeCatalogId: 'custom-threshold', nativeModelId: 'MODEL_PLACEHOLDER_M640',
      nativePickerAvailable: true, contextWindow: 85000, nativeContextWindow: 90000, nativeMaxOutputTokens: 8192,
      nativeModelExperiments,
    }]);
    let result: any;
    if (transport === 'fetch') result = await (await fixture.window.fetch(modelsUrl)).json();
    else {
      const xhr = new fixture.TestXHR();
      xhr.open('GET', modelsUrl);
      xhr.send();
      await new Promise((resolve) => setImmediate(resolve));
      xhr.complete();
      result = JSON.parse(xhr.responseText);
    }
    expect(result.models['custom-threshold']).toMatchObject({
      maxTokens: 90000, maxOutputTokens: 8192, modelExperiments: nativeModelExperiments,
    });
  });

  it('does not invent a shared legacy alias for older IPC effort variants', async () => {
    const original = new Response('{"models":{}}', { headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original, [customModel, { ...customModel, name: 'another-effort' }]);
    expect(await fixture.window.fetch(modelsUrl)).toBe(original);
  });

  it('disambiguates labels in plain JSON fallback while preserving native and already-injected entries', async () => {
    const native = { displayName: 'Example', model: 'NATIVE_MODEL' };
    const fixture = createFixture(new Response(JSON.stringify({ models: { native } }), { headers: { 'content-type': 'application/json' } }), [
      { ...customModel, name: 'models/one', nativeCatalogId: 'custom-one', nativeModelId: 'MODEL_PLACEHOLDER_M640', nativePickerAvailable: true },
      { ...customModel, name: 'models/two', nativeCatalogId: 'custom-two', nativeModelId: 'MODEL_PLACEHOLDER_M641', nativePickerAvailable: true },
    ]);
    const result = await (await fixture.window.fetch(modelsUrl)).json();
    expect(result.models.native).toEqual(native);
    expect(new Set(Object.values(result.models).map((entry: any) => entry.displayName)).size).toBe(3);
  });

  it('passes runtime-patch AST sandbox validation (only electron require, no dynamic import)', () => {
    const vendorFiles: Record<string, string> = {
      'dist/main.js': "const e = require('electron'); e.app.whenReady().then(() => {});",
      'dist/languageServer.js': `
        exports.startLanguageServer = startLanguageServer;
        function startLanguageServer(port, csrf, options = {}) {
          return new Promise((resolve) => {
            const args = ['--standalone', '--https_server_port', String(port), '--csrf_token', csrf,
              '--api_server_url', 'https://generativelanguage.googleapis.com',
              '--cloud_code_endpoint', 'https://daily-cloudcode-pa.googleapis.com', '--enable_sidecars'];
            resolve({ args });
          });
        }
      `,
      'dist/preload.js': "require('electron').contextBridge.exposeInMainWorld('nativeStorage', {});",
    };
    const patched = planRuntimePatch(
      (file: string) => Buffer.from(vendorFiles[file]),
      (file: string) => Buffer.from(file === 'customPreload.js' ? preload : '// context preload'),
    );
    expect(patched.get('dist/preload.js')!.toString()).toContain('vendor-runtime-v1');
  });

  it('groups [Tag] variants in plain JSON fallback with matching groupKey and preserves native groupedModels', async () => {
    const groupKey = customGroupKey('Gemini 4 Café (Tablet)');
    const models = [
      {
        name: 'models/g-high',
        displayName: 'Gemini 4 Café [High] (Tablet)',
        externalModelName: 'gemini-4',
        nativeCatalogId: 'custom-g-high',
        nativeModelId: 'MODEL_PLACEHOLDER_M640',
        nativePickerAvailable: true,
      },
      {
        name: 'models/g-low',
        displayName: 'Gemini 4 Café [Low] (Tablet)',
        externalModelName: 'gemini-4',
        nativeCatalogId: 'custom-g-low',
        nativeModelId: 'MODEL_PLACEHOLDER_M641',
        nativePickerAvailable: true,
      },
      {
        name: 'models/singleton',
        displayName: 'Singleton [Medium] (Local)',
        externalModelName: 'singleton-model',
        nativeCatalogId: 'custom-singleton',
        nativeModelId: 'MODEL_PLACEHOLDER_M642',
        nativePickerAvailable: true,
      },
      {
        name: 'models/overflow',
        displayName: 'Singleton [High] (Local)',
        externalModelName: 'singleton-model',
        nativeCatalogId: 'custom-overflow',
        nativePickerAvailable: false,
      },
    ];
    const nativeGrouped = { 'native-g': { displayName: 'Native Group', supportedThinkingLevels: [], defaultThinkingSuffix: 'high' } };
    const fixture = createFixture(
      new Response(JSON.stringify({ models: {}, groupedModels: nativeGrouped }), {
        headers: { 'content-type': 'application/json' },
      }),
      models,
    );
    const result = await (await fixture.window.fetch(modelsUrl)).json();
    expect(Object.keys(result.models).sort()).toEqual([
      `${groupKey}-high`,
      `${groupKey}-low`,
      'custom-singleton',
    ].sort());
    expect(result.groupedModels['native-g']).toEqual(nativeGrouped['native-g']);
    expect(result.groupedModels[groupKey]).toEqual({
      displayName: 'Gemini 4 Café (Tablet)',
      supportedThinkingLevels: [
        { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
        { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
      ],
      defaultThinkingSuffix: 'high',
    });
    expect(result.groupedModels[customGroupKey('Singleton (Local)')]).toBeUndefined();
  });

  it('returns the original response unmutated when proxy-injected grouped models and groupedModels are already present', async () => {
    const groupKey = customGroupKey('Example Model (Tablet)');
    const models = [
      {
        ...customModel,
        name: 'models/ex-low',
        displayName: 'Example Model [Low] (Tablet)',
        nativeCatalogId: 'custom-ex-low',
        nativeModelId: 'MODEL_PLACEHOLDER_M30',
        nativePickerAvailable: true,
      },
      {
        ...customModel,
        name: 'models/ex-med',
        displayName: 'Example Model [Medium] (Tablet)',
        nativeCatalogId: 'custom-ex-med',
        nativeModelId: 'MODEL_PLACEHOLDER_M31',
        nativePickerAvailable: true,
      },
    ];
    const catalog = {
      models: {
        [`${groupKey}-low`]: { displayName: 'Example Model [Low] (Tablet)', model: 'MODEL_PLACEHOLDER_M30' },
        [`${groupKey}-medium`]: { displayName: 'Example Model [Medium] (Tablet)', model: 'MODEL_PLACEHOLDER_M31' },
      },
      groupedModels: {
        [groupKey]: {
          displayName: 'Example Model (Tablet)',
          supportedThinkingLevels: [
            { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
            { thinkingSuffix: 'medium', thinkingDisplayName: 'Medium' },
          ],
          defaultThinkingSuffix: 'medium',
        },
      },
    };
    const responseText = JSON.stringify(catalog);
    const original = new Response(responseText, { headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original, models);
    const fetched = await fixture.window.fetch(modelsUrl);
    expect(fetched).toBe(original);
    expect(await fetched.json()).toEqual(catalog);

    const xhr = new fixture.TestXHR();
    xhr.responseText = responseText;
    xhr.open('GET', modelsUrl);
    xhr.send();
    await new Promise((resolve) => setImmediate(resolve));
    xhr.complete();
    expect(xhr.responseText).toBe(responseText);
  });
});
