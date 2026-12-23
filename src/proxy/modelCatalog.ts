import { createHash } from 'node:crypto';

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

const EFFORT_LEVELS: Record<string, { suffix: ThinkingEffortSuffix; displayName: string; order: number }> = {
  none: { suffix: 'none', displayName: 'None', order: 0 },
  minimal: { suffix: 'minimal', displayName: 'Minimal', order: 1 },
  low: { suffix: 'low', displayName: 'Low', order: 2 },
  medium: { suffix: 'medium', displayName: 'Medium', order: 3 },
  high: { suffix: 'high', displayName: 'High', order: 4 },
  xhigh: { suffix: 'xhigh', displayName: 'Extra High', order: 5 },
  'extra high': { suffix: 'xhigh', displayName: 'Extra High', order: 5 },
  max: { suffix: 'max', displayName: 'Max', order: 6 },
};

const EFFORT_TAG_PATTERN = /\[(none|minimal|low|medium|high|xhigh|extra\s+high|max)\]/gi;

export function parseEffortTag(displayName?: string): ParsedEffortTag | null {
  if (typeof displayName !== 'string' || !displayName.trim()) return null;
  const matches = [...displayName.matchAll(EFFORT_TAG_PATTERN)];
  if (matches.length !== 1) return null;
  const match = matches[0];
  const token = match[1].toLowerCase().replace(/\s+/g, ' ');
  const level = EFFORT_LEVELS[token];
  if (!level) return null;
  const before = displayName.slice(0, match.index ?? 0);
  const after = displayName.slice((match.index ?? 0) + match[0].length);
  const baseLabel = `${before} ${after}`.replace(/\s+/g, ' ').trim();
  if (!baseLabel) return null;
  return {
    baseLabel,
    suffix: level.suffix,
    displayName: level.displayName,
    order: level.order,
  };
}

export function customGroupKey(baseLabel: string): string {
  return `custom-group-${createHash('sha256').update(baseLabel).digest('hex').slice(0, 12)}`;
}

export function catalogGrouping(models: CatalogIdentity[]): CatalogGroupingResult {
  const groupedModels: Record<string, GroupedModelVariantList> = {};
  const slugsByName = new Map<string, string>();
  const buckets = new Map<string, { model: CatalogIdentity; parsed: ParsedEffortTag }[]>();

  for (const model of models) {
    if (model.enabled === false) continue;
    const parsed = parseEffortTag(model.displayName);
    if (!parsed) continue;
    const existing = buckets.get(parsed.baseLabel);
    if (existing) existing.push({ model, parsed });
    else buckets.set(parsed.baseLabel, [{ model, parsed }]);
  }

  for (const [baseLabel, members] of buckets) {
    if (members.length < 2) continue;
    const suffixes = new Set(members.map((member) => member.parsed.suffix));
    if (suffixes.size !== members.length) continue;
    const groupKey = customGroupKey(baseLabel);
    if (Object.prototype.hasOwnProperty.call(groupedModels, groupKey)) continue;
    const sorted = [...members].sort((a, b) => a.parsed.order - b.parsed.order);
    const defaultThinkingSuffix: ThinkingEffortSuffix = suffixes.has('medium')
      ? 'medium'
      : suffixes.has('high')
        ? 'high'
        : sorted[0].parsed.suffix;
    groupedModels[groupKey] = {
      displayName: baseLabel,
      supportedThinkingLevels: sorted.map((member) => ({
        thinkingSuffix: member.parsed.suffix,
        thinkingDisplayName: member.parsed.displayName,
      })),
      defaultThinkingSuffix,
    };
    for (const member of sorted) {
      slugsByName.set(member.model.name, `${groupKey}-${member.parsed.suffix}`);
    }
  }

  return { groupedModels, slugsByName };
}

const slugPart = (value: string) =>
  value
    .replace(/^models\//, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
export function legacyModelSlug(model: CatalogIdentity): string {
  return 'custom-' + slugPart(model.externalModelName || model.name);
}
/** An always-available routing alias tied to the saved model, including its effort settings. */
export function localModelSlug(model: CatalogIdentity): string {
  return `custom-${slugPart(model.name)}-${createHash('sha256').update(model.name).digest('hex').slice(0, 12)}`;
}
export function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string {
  const legacy = legacyModelSlug(model);
  return models.filter((item) => legacyModelSlug(item) === legacy).length === 1 &&
    !models.some((item) => item.name !== model.name && localModelSlug(item) === legacy)
    ? legacy
    : localModelSlug(model);
}
export function effectiveCatalogModelSlug(
  model: CatalogIdentity,
  models: CatalogIdentity[],
  grouping: CatalogGroupingResult = catalogGrouping(models),
): string {
  return grouping.slugsByName.get(model.name) || catalogModelSlug(model, models);
}
export function matchesModelSlug(
  model: CatalogIdentity,
  value: string,
  models: CatalogIdentity[],
  grouping: CatalogGroupingResult = catalogGrouping(models),
): boolean {
  const id = value.replace(/^models\//, '');
  const groupSlug = grouping.slugsByName.get(model.name);
  return (
    id === localModelSlug(model) ||
    id === catalogModelSlug(model, models) ||
    (groupSlug !== undefined && id === groupSlug)
  );
}

/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export function catalogDisplayNames(models: CatalogIdentity[], upstream: unknown = {}): Map<string, string> {
  const used = new Set<string>();
  if (upstream && typeof upstream === 'object') {
    for (const key of ['models', 'availableModels', 'available_models']) {
      const collection = (upstream as Record<string, unknown>)[key];
      if (!collection || typeof collection !== 'object') continue;
      for (const entry of Object.values(collection)) {
        if (typeof entry?.displayName === 'string') used.add(entry.displayName);
      }
    }
  }
  const counts = new Map<string, number>();
  for (const model of models) {
    const label = model.displayName || model.name;
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const model of [...models].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const base = model.displayName || model.name;
    let label = base;
    if (counts.get(base)! > 1 || used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')})`;
    let suffix = 2;
    while (used.has(label)) label = `${base} (${model.name.replace(/^models\//, '')} #${suffix++})`;
    used.add(label);
    labels.set(model.name, label);
  }
  return labels;
}

export interface CatalogEntry {
  slug: string;
  mapEntry: Record<string, unknown>;
  listEntry: Record<string, unknown>;
}

/** Preserve native metadata while advertising only configured custom models in every response shape. */
export function mergeCloudCodeCatalog(
  upstream: unknown,
  entries: CatalogEntry[],
  groupedModels: Record<string, GroupedModelVariantList> = {},
): Record<string, unknown> {
  const result: Record<string, unknown> =
    upstream && typeof upstream === 'object' && !Array.isArray(upstream)
      ? { ...(upstream as Record<string, unknown>) }
      : {};
  let merged = false;
  for (const key of ['models', 'availableModels', 'available_models']) {
    const value = result[key];
    if (Array.isArray(value)) {
      const customNames = new Set(entries.map((entry) => entry.listEntry.name));
      result[key] = [
        ...entries.map((entry) => ({ ...entry.listEntry })),
        ...value.filter((item) => !customNames.has(item?.name)),
      ];
      merged = true;
    } else if (value && typeof value === 'object') {
      result[key] = {
        ...(value as Record<string, unknown>),
        ...Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }])),
      };
      merged = true;
    }
  }
  if (!merged) result.models = Object.fromEntries(entries.map((entry) => [entry.slug, { ...entry.mapEntry }]));
  if (!entries.length) return result;

  const groupEntries = Object.entries(groupedModels);
  if (groupEntries.length > 0) {
    const existingGrouped =
      result.groupedModels && typeof result.groupedModels === 'object' && !Array.isArray(result.groupedModels)
        ? (result.groupedModels as Record<string, unknown>)
        : {};
    result.groupedModels = {
      ...existingGrouped,
      ...Object.fromEntries(
        groupEntries.map(([key, value]) => [
          key,
          {
            ...value,
            supportedThinkingLevels: value.supportedThinkingLevels.map((level) => ({ ...level })),
          },
        ]),
      ),
    };
  }

  const ids = [...new Set(entries.map((entry) => entry.slug))];
  const sorts = Array.isArray(result.agentModelSorts) ? result.agentModelSorts : [];
  let attached = false;
  result.agentModelSorts = sorts.map((sort) => {
    if (!sort || typeof sort !== 'object' || !Array.isArray(sort.groups)) return sort;
    return {
      ...sort,
      groups: sort.groups.map((group: unknown) => {
        if (!group || typeof group !== 'object') return group;
        const original = group as Record<string, unknown>;
        if (!Array.isArray(original.modelIds)) return group;
        attached = true;
        return { ...original, modelIds: [...new Set([...original.modelIds, ...ids])] };
      }),
    };
  });
  if (!attached)
    (result.agentModelSorts as unknown[]).push({ displayName: 'Custom models', groups: [{ modelIds: ids }] });
  return result;
}
