import type { CustomModel } from '../proxy';
export interface SyncOptions {
    signal?: AbortSignal;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    onUpdated?: () => void;
}
export interface SyncResult {
    updated: boolean;
    added: number;
    removed: number;
    endpointsChecked: number;
    endpointsFailed: number;
}
export declare const EXCLUDED_MODEL_PATTERNS: readonly string[];
interface UpstreamModel {
    id?: string;
    name?: string;
    display_name?: string;
    displayName?: string;
    capabilities?: {
        chat_model?: boolean;
        thinking?: boolean;
        thinking_level?: boolean;
        image_generation?: boolean;
    };
    thinking_levels?: unknown;
    supported_thinking_levels?: unknown;
    reasoning_efforts?: unknown;
    metadata?: {
        thinking_levels?: unknown;
        supported_thinking_levels?: unknown;
        reasoning_efforts?: unknown;
        context_window?: number;
        max_output_tokens?: number;
        supports_vision?: boolean;
        supports_thinking?: boolean;
    };
    context_window?: number;
    contextWindow?: number;
    input_token_limit?: number;
    max_output_tokens?: number;
    maxOutputTokens?: number;
    output_token_limit?: number;
    supports_vision?: boolean;
    supportsVision?: boolean;
    supports_thinking?: boolean;
    supportsThinking?: boolean;
}
export declare function isEligibleChatModel(modelId: string, upstream?: UpstreamModel): boolean;
export declare function mapThinkingLevel(level: string): CustomModel['reasoningEffort'] | undefined;
export declare function syncAiStudioModels(filePath: string, options?: SyncOptions): Promise<SyncResult>;
export declare function syncAiStudioModelsOnStartup(filePath: string, options?: SyncOptions): Promise<void>;
export {};
//# sourceMappingURL=modelSync.d.ts.map