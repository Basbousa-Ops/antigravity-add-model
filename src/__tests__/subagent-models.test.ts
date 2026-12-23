import { describe, expect, it } from 'vitest';
import type { CustomModel } from '../proxy';
import { catalogModelSlug, customGroupKey, localModelSlug } from '../proxy/modelCatalog';
import { resolveConfiguredSubagentModel } from '../proxy/subagentModels';

const model = (name: string, enabled = true): CustomModel => ({
  name,
  enabled,
  displayName: 'Same visible label',
  description: '',
  provider: 'openai',
  apiUrl: 'http://127.0.0.1:1/v1',
  apiKey: '',
  externalModelName: 'shared-upstream',
});

describe('configured subagent model selection', () => {
  it('keeps effort variants distinct despite identical display and external names', () => {
    const models = [model('models/medium'), model('models/high')];
    for (const entry of models) {
      expect(resolveConfiguredSubagentModel(models, entry.name)).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, localModelSlug(entry))).toBe(entry);
      expect(resolveConfiguredSubagentModel(models, `models/${catalogModelSlug(entry, models)}`)).toBe(entry);
    }
    expect(resolveConfiguredSubagentModel(models, 'Same visible label')).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, 'custom-shared-upstream')).toBeUndefined();
  });

  it('does not let a looser name match make a unique catalog alias ambiguous', () => {
    const qwen = { ...model('models/qwen'), displayName: 'Qwen coder', externalModelName: 'qwen3-coder' };
    const local = { ...model('models/local'), displayName: 'Local', externalModelName: 'coder' };
    const models = [qwen, local];
    expect(resolveConfiguredSubagentModel(models, 'custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'models/custom-qwen3-coder')).toBe(qwen);
    expect(resolveConfiguredSubagentModel(models, 'coder')).toBe(local);
  });

  it('falls back to display or upstream names, then to the last path segment', () => {
    const omni = {
      ...model('models/custom/openrouter/omni-intelligent'),
      displayName: 'Omni',
      externalModelName: 'openrouter/omni-intelligent',
    };
    const other = { ...model('models/other'), displayName: 'Other', externalModelName: 'other-model' };
    const models = [omni, other];
    expect(resolveConfiguredSubagentModel(models, 'Omni')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'openrouter/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'models/custom/omni-intelligent')).toBe(omni);
    expect(resolveConfiguredSubagentModel(models, 'intelligent')).toBeUndefined();
  });

  it('rejects disabled entries and gives exact saved names priority over another entry alias', () => {
    const first = model('models/first');
    const disabled = model(`models/${localModelSlug(first)}`, false);
    const models = [first, disabled];
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, localModelSlug(disabled))).toBeUndefined();
    disabled.enabled = true;
    expect(resolveConfiguredSubagentModel(models, disabled.name)).toBe(disabled);
  });

  it('resolves grouped ${groupKey}-${suffix} selectors deterministically and excludes disabled or colliding variants', () => {
    const low = { ...model('models/h-low'), displayName: 'Gemini 4 [Low] (Tablet)' };
    const med = { ...model('models/h-med'), displayName: 'Gemini 4 [Medium] (Tablet)' };
    const high = { ...model('models/h-high'), displayName: 'Gemini 4 [High] (Tablet)', enabled: false };
    const models = [low, med, high];
    const groupKey = customGroupKey('Gemini 4 (Tablet)');

    expect(resolveConfiguredSubagentModel(models, `${groupKey}-low`)).toBe(low);
    expect(resolveConfiguredSubagentModel(models, `models/${groupKey}-medium`)).toBe(med);
    expect(resolveConfiguredSubagentModel(models, `${groupKey}-high`)).toBeUndefined();

    // Disabling med leaves only low enabled (singleton) -> no group slug resolves
    med.enabled = false;
    expect(resolveConfiguredSubagentModel(models, `${groupKey}-low`)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(models, localModelSlug(low))).toBe(low);

    // Colliding suffixes remain flat -> no group slug resolves
    const dup1 = { ...model('models/c1'), displayName: 'Collider [XHigh]' };
    const dup2 = { ...model('models/c2'), displayName: 'Collider [Extra High]' };
    const dup3 = { ...model('models/c3'), displayName: 'Collider [Low]' };
    const colliding = [dup1, dup2, dup3];
    const collideKey = customGroupKey('Collider');
    expect(resolveConfiguredSubagentModel(colliding, `${collideKey}-low`)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(colliding, `${collideKey}-xhigh`)).toBeUndefined();
    expect(resolveConfiguredSubagentModel(colliding, dup3.name)).toBe(dup3);
  });
});
