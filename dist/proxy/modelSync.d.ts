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
export declare function isEligibleChatModel(modelId: string): boolean;
export declare function mapThinkingLevel(level: string): CustomModel['reasoningEffort'] | undefined;
export declare function syncAiStudioModels(filePath: string, options?: SyncOptions): Promise<SyncResult>;
export declare function syncAiStudioModelsOnStartup(filePath: string, options?: SyncOptions): Promise<void>;
//# sourceMappingURL=modelSync.d.ts.map