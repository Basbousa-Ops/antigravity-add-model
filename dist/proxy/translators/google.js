"use strict";
/**
 * Google AI Studio Translator.
 *
 * Google AI Studio speaks Gemini format natively, so request/response
 * translation is a passthrough. The main addition is SSE streaming chunk
 * parsing and proper endpoint URL handling.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.mapGeminiToGoogle = mapGeminiToGoogle;
exports.mapGoogleToGemini = mapGoogleToGemini;
exports.mapGoogleChunkToGemini = mapGoogleChunkToGemini;
exports.getGoogleApiUrl = getGoogleApiUrl;
const fs_1 = require("fs");
const loopbackSecurity_1 = require("../loopbackSecurity");
// ─── Request Translation (Passthrough) ────────────────────────────────────
function normalizeBaseMime(mimeType) {
    return typeof mimeType === 'string' ? mimeType.split(';', 1)[0].trim().toLowerCase() : '';
}
function isBinaryGoogleFileUri(fileUri, baseMime) {
    if (baseMime.startsWith('image/') ||
        baseMime === 'application/pdf' ||
        baseMime.startsWith('audio/') ||
        baseMime.startsWith('video/') ||
        baseMime === 'application/octet-stream') {
        return true;
    }
    return !baseMime && /^file:\/\//i.test(fileUri) && /\.pdf(?:$|[?#])/i.test(fileUri);
}
function convertFileDataToInlineData(file) {
    const uri = file.fileUri;
    if (typeof uri !== 'string' || !uri)
        return undefined;
    const baseMime = normalizeBaseMime(file.mimeType);
    if (/^data:/i.test(uri)) {
        const match = /^data:([^;,]+)(?:;[^,]+)*;base64,([\s\S]*)$/i.exec(uri);
        if (!match)
            return undefined;
        const data = match[2].replace(/\s/g, '');
        if (!data)
            return undefined;
        const resolvedMime = baseMime || normalizeBaseMime(match[1]) || 'application/octet-stream';
        return { inlineData: { mimeType: resolvedMime, data } };
    }
    let url;
    try {
        url = new URL(uri);
    }
    catch {
        return undefined;
    }
    if (url.protocol !== 'file:' || !isBinaryGoogleFileUri(uri, baseMime))
        return undefined;
    const localPath = (0, loopbackSecurity_1.localFilePath)(url);
    try {
        const bytes = (0, fs_1.readFileSync)(localPath);
        if (!bytes.length)
            return undefined;
        const resolvedMime = baseMime || (/\.pdf(?:$|[?#])/i.test(uri) ? 'application/pdf' : 'application/octet-stream');
        return { inlineData: { mimeType: resolvedMime, data: bytes.toString('base64') } };
    }
    catch {
        return undefined;
    }
}
function cloneAndMapGooglePart(part) {
    let mapped = { ...part };
    if (mapped.fileData) {
        const converted = convertFileDataToInlineData(mapped.fileData);
        if (converted) {
            const rest = { ...mapped };
            delete rest.fileData;
            mapped = { ...rest, ...converted };
        }
        else {
            mapped = { ...mapped, fileData: { ...mapped.fileData } };
        }
    }
    if (mapped.inlineData)
        mapped = { ...mapped, inlineData: { ...mapped.inlineData } };
    if (mapped.functionResponse) {
        mapped = {
            ...mapped,
            functionResponse: {
                ...mapped.functionResponse,
                ...(Array.isArray(mapped.functionResponse.parts)
                    ? { parts: mapped.functionResponse.parts.map(cloneAndMapGooglePart) }
                    : {}),
            },
        };
    }
    return mapped;
}
/**
 * Google AI Studio uses the same Gemini format — just pass through.
 * The caller handles URL routing (streamGenerateContent vs generateContent).
 */
function mapGeminiToGoogle(geminiBody, _modelName) {
    // Native Gemini identifies the model and streaming method in the URL.
    const body = { ...geminiBody };
    delete body.model;
    delete body.modelId;
    delete body.model_id;
    delete body.stream;
    delete body.sessionId;
    delete body.conversationId;
    if (Array.isArray(body.contents)) {
        body.contents = body.contents.map((content) => ({
            ...content,
            ...(Array.isArray(content.parts) ? { parts: content.parts.map(cloneAndMapGooglePart) } : {}),
        }));
    }
    return body;
}
// ─── Response Translation (Passthrough) ───────────────────────────────────
/**
 * Google AI Studio returns Gemini-format responses directly.
 * Just pass through — the proxy wraps it in the Cloud Code envelope.
 */
function mapGoogleToGemini(googleRes, _modelName) {
    // Google AI Studio response is already in Gemini format
    // Wrapped by caller in { response, traceId, metadata }
    return googleRes;
}
// ─── Streaming Chunk Translation ──────────────────────────────────────────
/**
 * Parse a Google AI Studio SSE streaming chunk into a Gemini candidate.
 *
 * Google AI Studio streams JSON chunks like:
 *   {"candidates":[{"content":{"parts":[{"text":"Hello"}],"role":"model"},...}]}
 *
 * Each chunk contains complete candidate objects (not deltas).
 */
function mapGoogleChunkToGemini(chunk, _modelName) {
    if (!chunk || typeof chunk !== 'object')
        return null;
    const data = chunk;
    // Extract first candidate
    if (!data.candidates || data.candidates.length === 0)
        return null;
    const candidate = data.candidates[0];
    // Check if there's actual content to emit
    const parts = candidate.content?.parts;
    if (!parts || parts.length === 0) {
        // Might be a final chunk with just finishReason
        if (candidate.finishReason) {
            return {
                content: { parts: [], role: 'model' },
                finishReason: candidate.finishReason,
                index: candidate.index ?? 0,
            };
        }
        return null;
    }
    return {
        content: candidate.content,
        finishReason: candidate.finishReason || 'OTHER',
        index: candidate.index ?? 0,
        safetyRatings: candidate.safetyRatings,
    };
}
// ─── URL Helpers ──────────────────────────────────────────────────────────
/**
 * Constructs the correct Google AI Studio endpoint URL based on streaming mode.
 *
 * Google AI Studio uses different endpoints:
 *   - Non-streaming: :generateContent
 *   - Streaming:     :streamGenerateContent
 *
 * If the user's URL already contains one of these endpoints, it's kept as-is.
 */
function getGoogleApiUrl(baseUrl, modelName, isStream) {
    const url = new URL(baseUrl);
    let pathname = url.pathname.replace(/\/+$/, '').replace(/:(?:streamGenerateContent|generateContent)$/, '');
    const modelsIndex = pathname.lastIndexOf('/models/');
    const existingModel = modelsIndex >= 0 ? pathname.slice(modelsIndex + 8) : '';
    const chosenModel = (modelName || '').replace(/^models\//, '') || decodeURIComponent(existingModel);
    if (!chosenModel)
        throw new Error('Google endpoint requires a model name');
    if (modelsIndex >= 0)
        pathname = pathname.slice(0, modelsIndex);
    else if (pathname.endsWith('/models'))
        pathname = pathname.slice(0, -7);
    if (!pathname)
        pathname = '/v1beta';
    url.pathname = `${pathname}/models/${encodeURIComponent(chosenModel)}:${isStream ? 'streamGenerateContent' : 'generateContent'}`;
    if (isStream)
        url.searchParams.set('alt', 'sse');
    else if (url.searchParams.get('alt') === 'sse')
        url.searchParams.delete('alt');
    return url.toString();
}
//# sourceMappingURL=google.js.map