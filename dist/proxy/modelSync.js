"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.EXCLUDED_MODEL_PATTERNS = void 0;
exports.isEligibleChatModel = isEligibleChatModel;
exports.mapThinkingLevel = mapThinkingLevel;
exports.syncAiStudioModels = syncAiStudioModels;
exports.syncAiStudioModelsOnStartup = syncAiStudioModelsOnStartup;
const electron_log_1 = __importDefault(require("electron-log"));
const cryptoStore_1 = require("../cryptoStore");
const modelStore_1 = require("../modelStore");
exports.EXCLUDED_MODEL_PATTERNS = [
    '-search',
    'robotics',
    'omni',
    'tts',
    'image',
    'imagen',
    'nano-banana',
    'veo',
    'live',
    'transcribe',
    'lyria',
    'decision',
    'deep-research',
];
const DEFAULT_TIMEOUT_MS = 10000;
const THINKING_LEVEL_LABELS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'extra high']);
const VALID_THINKING_LEVELS = {
    none: 'none',
    minimal: 'minimal',
    low: 'low',
    medium: 'medium',
    high: 'high',
    xhigh: 'xhigh',
    extra_high: 'xhigh',
    'extra-high': 'xhigh',
};
function isEncryptedCiphertext(value) {
    return typeof value === 'string' && /^(enc:|local-gcm:)/.test(value);
}
function isEligibleChatModel(modelId, upstream) {
    if (!modelId || typeof modelId !== 'string')
        return false;
    const normalized = modelId.trim().toLowerCase();
    if (!normalized)
        return false;
    if (upstream?.capabilities?.chat_model === false)
        return false;
    if (upstream?.capabilities?.image_generation === true)
        return false;
    return !exports.EXCLUDED_MODEL_PATTERNS.some((pattern) => normalized.includes(pattern));
}
function mapThinkingLevel(level) {
    if (typeof level !== 'string')
        return undefined;
    const normalized = level.trim().toLowerCase();
    return VALID_THINKING_LEVELS[normalized];
}
function extractGroupPrefix(entry) {
    const name = typeof entry.name === 'string' ? entry.name : '';
    const apiUrl = typeof entry.apiUrl === 'string' ? entry.apiUrl : '';
    const isAiStudioName = /^models\/aistudio2api-/i.test(name);
    const isChatCompletions = /\/v1\/chat\/completions\/?$/i.test(apiUrl.split('?')[0] || '');
    if (!isAiStudioName && !(isChatCompletions && name.toLowerCase().includes('aistudio2api-'))) {
        return null;
    }
    const external = typeof entry.externalModelName === 'string' ? entry.externalModelName.replace(/^models\//, '') : '';
    if (external) {
        const idx = name.indexOf(external);
        if (idx > 'models/aistudio2api-'.length && name[idx - 1] === '-') {
            return name.slice(0, idx);
        }
    }
    const match = name.match(/^(models\/aistudio2api-[a-z0-9_]+-)/i);
    if (match)
        return match[1];
    if (isAiStudioName)
        return 'models/aistudio2api-';
    return null;
}
function deriveModelsUrl(apiUrl) {
    const parsed = new URL(apiUrl);
    if (/\/v1\/chat\/completions\/?$/i.test(parsed.pathname)) {
        parsed.pathname = parsed.pathname.replace(/\/v1\/chat\/completions\/?$/i, '/v1/models');
    }
    else if (/\/v1\/.+$/i.test(parsed.pathname)) {
        parsed.pathname = parsed.pathname.replace(/\/v1\/.+$/i, '/v1/models');
    }
    else {
        parsed.pathname = parsed.pathname.replace(/\/+$/, '') + '/v1/models';
    }
    parsed.search = '';
    return parsed.toString();
}
function extractDisplaySuffix(displayName) {
    if (!displayName)
        return '';
    const match = displayName.match(/\s*(\([^()]+\))\s*$/);
    if (!match)
        return '';
    const inner = match[1].slice(1, -1).trim().toLowerCase();
    if (THINKING_LEVEL_LABELS.has(inner))
        return '';
    return match[1];
}
function formatDisplayBase(model, modelId) {
    const raw = model.display_name || model.displayName || model.name;
    if (typeof raw === 'string' && raw.trim() && !raw.trim().startsWith('models/'))
        return raw.trim();
    const base = modelId
        .replace(/^models\//, '')
        .replace(/-build$/i, '')
        .split(/[-_]+/)
        .filter(Boolean)
        .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
        .join(' ');
    return /-build$/i.test(modelId) ? `${base} (Build)` : base;
}
function formatEffortLabel(effort) {
    if (effort === 'xhigh')
        return 'XHigh';
    return effort.charAt(0).toUpperCase() + effort.slice(1);
}
function extractThinkingLevels(model) {
    const raw = model.thinking_levels ??
        model.supported_thinking_levels ??
        model.reasoning_efforts ??
        model.metadata?.thinking_levels ??
        model.metadata?.supported_thinking_levels ??
        model.metadata?.reasoning_efforts;
    if (!Array.isArray(raw))
        return [];
    const levels = [];
    const seen = new Set();
    for (const item of raw) {
        const mapped = mapThinkingLevel(String(item));
        if (mapped && !seen.has(mapped)) {
            seen.add(mapped);
            levels.push(mapped);
        }
    }
    return levels;
}
function buildRequestHeaders(template) {
    const headers = { Accept: 'application/json' };
    if (template.customHeaders && typeof template.customHeaders === 'object') {
        for (const [key, value] of Object.entries(template.customHeaders)) {
            if (typeof value !== 'string' || !value)
                continue;
            const decoded = template.encryptedHeaders || isEncryptedCiphertext(value) ? (0, cryptoStore_1.decryptString)(value) : value;
            if (decoded && !decoded.startsWith('DECRYPTION_FAILED')) {
                headers[key] = decoded;
            }
        }
    }
    if (typeof template.apiKey === 'string' && template.apiKey && template.apiKey !== 'none') {
        const decodedKey = template.encrypted || isEncryptedCiphertext(template.apiKey) ? (0, cryptoStore_1.decryptString)(template.apiKey) : template.apiKey;
        if (decodedKey && !decodedKey.startsWith('DECRYPTION_FAILED')) {
            headers.Authorization = `Bearer ${decodedKey}`;
        }
    }
    return headers;
}
function prepareCredentialsForNewEntry(template) {
    const result = {};
    if (typeof template.apiKey === 'string' && template.apiKey) {
        if (template.apiKey === 'none') {
            result.apiKey = 'none';
            result.encrypted = false;
        }
        else if (template.encrypted || isEncryptedCiphertext(template.apiKey)) {
            result.apiKey = template.apiKey;
            result.encrypted = true;
        }
        else {
            result.apiKey = (0, cryptoStore_1.encryptString)(template.apiKey);
            result.encrypted = true;
        }
    }
    if (template.customHeaders && typeof template.customHeaders === 'object') {
        const rawHeaders = template.customHeaders;
        const nextHeaders = {};
        let hasHeaders = false;
        for (const [key, value] of Object.entries(rawHeaders)) {
            if (typeof value !== 'string')
                continue;
            hasHeaders = true;
            if (template.encryptedHeaders || isEncryptedCiphertext(value)) {
                nextHeaders[key] = value;
            }
            else {
                nextHeaders[key] = (0, cryptoStore_1.encryptString)(value);
            }
        }
        if (hasHeaders) {
            result.customHeaders = nextHeaders;
            result.encryptedHeaders = true;
        }
    }
    return result;
}
function createGeneratedEntry(group, template, upstream, modelId, effort) {
    const slug = modelId.replace(/^models\//, '');
    const name = effort ? `${group.groupPrefix}${slug}-${effort}` : `${group.groupPrefix}${slug}`;
    const displaySuffix = extractDisplaySuffix(template.displayName);
    const displayBase = formatDisplayBase(upstream, modelId);
    const effortPart = effort ? ` [${formatEffortLabel(effort)}]` : '';
    const suffixPart = displaySuffix ? ` ${displaySuffix}` : '';
    const displayName = `${displayBase}${effortPart}${suffixPart}`;
    const contextWindow = upstream.context_window ??
        upstream.contextWindow ??
        upstream.input_token_limit ??
        upstream.metadata?.context_window ??
        (typeof template.contextWindow === 'number' ? template.contextWindow : undefined);
    const maxOutputTokens = upstream.max_output_tokens ??
        upstream.maxOutputTokens ??
        upstream.output_token_limit ??
        upstream.metadata?.max_output_tokens ??
        (typeof template.maxOutputTokens === 'number' ? template.maxOutputTokens : undefined);
    const supportsVision = typeof upstream.supports_vision === 'boolean'
        ? upstream.supports_vision
        : typeof upstream.supportsVision === 'boolean'
            ? upstream.supportsVision
            : typeof upstream.metadata?.supports_vision === 'boolean'
                ? upstream.metadata.supports_vision
                : typeof template.supportsVision === 'boolean'
                    ? template.supportsVision
                    : true;
    const supportsThinking = effort
        ? effort !== 'none'
        : typeof upstream.supports_thinking === 'boolean'
            ? upstream.supports_thinking
            : typeof upstream.supportsThinking === 'boolean'
                ? upstream.supportsThinking
                : typeof upstream.metadata?.supports_thinking === 'boolean'
                    ? upstream.metadata.supports_thinking
                    : false;
    const credentials = prepareCredentialsForNewEntry(template);
    const entry = {
        name,
        displayName,
        description: template.description || `AIStudio2API model ${modelId}`,
        provider: template.provider || 'custom',
        apiFormat: template.apiFormat || 'openai',
        apiUrl: group.apiUrl,
        externalModelName: modelId,
        enabled: template.enabled ?? true,
        supportsVision,
        supportsThinking,
        ...credentials,
    };
    if (effort)
        entry.reasoningEffort = effort;
    if (typeof contextWindow === 'number')
        entry.contextWindow = contextWindow;
    if (typeof maxOutputTokens === 'number')
        entry.maxOutputTokens = maxOutputTokens;
    if (typeof template.maxRetries === 'number')
        entry.maxRetries = template.maxRetries;
    if (typeof template.allowUnauthorized === 'boolean')
        entry.allowUnauthorized = template.allowUnauthorized;
    if (typeof template.rawUrl === 'boolean')
        entry.rawUrl = template.rawUrl;
    return entry;
}
async function fetchUpstreamModels(modelsUrl, headers, fetchImpl, timeoutMs, externalSignal) {
    if (externalSignal?.aborted)
        return null;
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl(modelsUrl, {
            method: 'GET',
            headers,
            signal: controller.signal,
        });
        if (!response.ok)
            return null;
        const payload = (await response.json());
        if (!payload || !Array.isArray(payload.data) || payload.data.length === 0)
            return null;
        return payload.data;
    }
    finally {
        clearTimeout(timer);
        if (externalSignal) {
            externalSignal.removeEventListener('abort', onExternalAbort);
        }
    }
}
async function syncAiStudioModels(filePath, options = {}) {
    const result = {
        updated: false,
        added: 0,
        removed: 0,
        endpointsChecked: 0,
        endpointsFailed: 0,
    };
    if (options.signal?.aborted)
        return result;
    const currentModels = (0, modelStore_1.readModelConfig)(filePath);
    if (currentModels.length === 0)
        return result;
    const groups = new Map();
    currentModels.forEach((entry, index) => {
        const groupPrefix = extractGroupPrefix(entry);
        if (!groupPrefix || typeof entry.apiUrl !== 'string' || !entry.apiUrl)
            return;
        const key = `${entry.apiUrl}::${groupPrefix}`;
        let group = groups.get(key);
        if (!group) {
            group = { key, apiUrl: entry.apiUrl, groupPrefix, entries: [], indices: [] };
            groups.set(key, group);
        }
        group.entries.push(entry);
        group.indices.push(index);
    });
    if (groups.size === 0)
        return result;
    const fetchImpl = options.fetchImpl ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const replacementsByFirstIndex = new Map();
    const handledIndices = new Set();
    for (const group of groups.values()) {
        if (options.signal?.aborted)
            return result;
        result.endpointsChecked += 1;
        const template = group.entries[0];
        let modelsUrl;
        try {
            modelsUrl = deriveModelsUrl(group.apiUrl);
        }
        catch (error) {
            result.endpointsFailed += 1;
            electron_log_1.default.warn(`[ModelSync] Invalid apiUrl for ${group.groupPrefix}: ${String(error)}`);
            continue;
        }
        let upstreamModels = null;
        try {
            const headers = buildRequestHeaders(template);
            upstreamModels = await fetchUpstreamModels(modelsUrl, headers, fetchImpl, timeoutMs, options.signal);
        }
        catch (error) {
            if (options.signal?.aborted)
                return result;
            result.endpointsFailed += 1;
            electron_log_1.default.warn(`[ModelSync] Failed to fetch ${modelsUrl}: ${String(error)}`);
            continue;
        }
        if (options.signal?.aborted)
            return result;
        if (!upstreamModels) {
            result.endpointsFailed += 1;
            electron_log_1.default.warn(`[ModelSync] Empty or invalid model list from ${modelsUrl}; keeping existing models.`);
            continue;
        }
        const existingByName = new Map();
        for (const entry of group.entries) {
            existingByName.set(entry.name, entry);
        }
        const desiredEntries = [];
        const desiredNames = new Set();
        for (const upstream of upstreamModels) {
            const modelId = typeof upstream?.id === 'string' ? upstream.id.trim() : '';
            if (!isEligibleChatModel(modelId, upstream))
                continue;
            const levels = extractThinkingLevels(upstream);
            const targets = levels.length > 0 ? levels : [undefined];
            for (const effort of targets) {
                const generated = createGeneratedEntry(group, template, upstream, modelId, effort);
                if (desiredNames.has(generated.name))
                    continue;
                desiredNames.add(generated.name);
                const existing = existingByName.get(generated.name);
                if (existing) {
                    // Preserve already-encrypted entries verbatim with no double-encryption.
                    desiredEntries.push(existing);
                }
                else {
                    desiredEntries.push(generated);
                    result.added += 1;
                }
            }
        }
        // Safety guard: never wipe all existing models for an endpoint if filtering produced 0 eligible models.
        if (desiredEntries.length === 0) {
            result.endpointsFailed += 1;
            electron_log_1.default.warn(`[ModelSync] No eligible chat models from ${modelsUrl}; keeping existing models.`);
            continue;
        }
        let groupRemoved = 0;
        for (const entry of group.entries) {
            if (!desiredNames.has(entry.name)) {
                groupRemoved += 1;
            }
        }
        result.removed += groupRemoved;
        for (const idx of group.indices)
            handledIndices.add(idx);
        replacementsByFirstIndex.set(group.indices[0], desiredEntries);
    }
    if (options.signal?.aborted)
        return result;
    if (result.added === 0 && result.removed === 0)
        return result;
    const nextModels = [];
    currentModels.forEach((entry, index) => {
        if (replacementsByFirstIndex.has(index)) {
            nextModels.push(...(replacementsByFirstIndex.get(index) || []));
        }
        else if (!handledIndices.has(index)) {
            nextModels.push(entry);
        }
    });
    (0, modelStore_1.writeJsonAtomic)(filePath, { models: nextModels });
    result.updated = true;
    options.onUpdated?.();
    return result;
}
async function syncAiStudioModelsOnStartup(filePath, options = {}) {
    try {
        const summary = await syncAiStudioModels(filePath, options);
        if (summary.updated) {
            electron_log_1.default.info(`[ModelSync] Synced AIStudio2API models (+${summary.added}, -${summary.removed}, endpoints: ${summary.endpointsChecked}, failed: ${summary.endpointsFailed})`);
        }
    }
    catch (error) {
        if (!options.signal?.aborted) {
            electron_log_1.default.warn(`[ModelSync] Startup sync failed safely: ${String(error)}`);
        }
    }
}
//# sourceMappingURL=modelSync.js.map