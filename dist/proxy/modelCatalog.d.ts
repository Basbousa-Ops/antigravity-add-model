export interface CatalogIdentity {
    name: string;
    externalModelName?: string;
    displayName?: string;
    enabled?: boolean;
}
export type ThinkingEffortSuffix = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export interface ParsedEffortTag {
    baseLabel: string;
    suffix: ThinkingEffortSuffix;
    displayName: string;
    order: number;
}
export interface SupportedThinkingLevel {
    thinkingSuffix: ThinkingEffortSuffix;
    thinkingDisplayName: string;
}
export interface GroupedModelVariantList {
    displayName: string;
    supportedThinkingLevels: SupportedThinkingLevel[];
    defaultThinkingSuffix: ThinkingEffortSuffix;
}
export interface CatalogGroupingResult {
    groupedModels: Record<string, GroupedModelVariantList>;
    slugsByName: Map<string, string>;
}
export declare function parseEffortTag(displayName?: string): ParsedEffortTag | null;
export declare function customGroupKey(baseLabel: string): string;
export declare function catalogGrouping(models: CatalogIdentity[]): CatalogGroupingResult;
export declare function legacyModelSlug(model: CatalogIdentity): string;
/** An always-available routing alias tied to the saved model, including its effort settings. */
export declare function localModelSlug(model: CatalogIdentity): string;
export declare function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string;
export declare function effectiveCatalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[], grouping?: CatalogGroupingResult): string;
export declare function matchesModelSlug(model: CatalogIdentity, value: string, models: CatalogIdentity[], grouping?: CatalogGroupingResult): boolean;
/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export declare function catalogDisplayNames(models: CatalogIdentity[], upstream?: unknown): Map<string, string>;
export interface CatalogEntry {
    slug: string;
    mapEntry: Record<string, unknown>;
    listEntry: Record<string, unknown>;
}
/** Preserve native metadata while advertising only configured custom models in every response shape. */
export declare function mergeCloudCodeCatalog(upstream: unknown, entries: CatalogEntry[], groupedModels?: Record<string, GroupedModelVariantList>): Record<string, unknown>;
//# sourceMappingURL=modelCatalog.d.ts.map