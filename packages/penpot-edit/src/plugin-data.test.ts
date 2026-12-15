import { describe, expect, it } from 'vitest';
import { displayNamespace, pluginNamespaces, storedNamespace } from './plugin-data.ts';

describe('plugin data namespaces', () => {
  const id = '0f0e0d0c-0000-4000-8000-000000000001';
  it.each([
    ['my-plugin', 'shared/my-plugin'],
    ['acme.tokens/v2', 'shared/acme.tokens/v2'],
    [id, `plugin/${id}`],
    ['shared/x', 'shared/x'],
    ['plugin/x', 'plugin/x'],
    [':legacy', 'legacy'],
  ])('%s is stored as :%s, and reads back as written', (written, stored) => {
    expect(storedNamespace(written)).toBe(stored);
    expect(storedNamespace(displayNamespace(stored))).toBe(stored);
  });

  it('reads show stored keywords as agents write them', () => {
    expect(displayNamespace('shared/my-plugin')).toBe('my-plugin');
    expect(displayNamespace(`plugin/${id}`)).toBe(id);
    expect(displayNamespace('my-plugin')).toBe(':my-plugin');
    expect(displayNamespace(`shared/${id}`)).toBe(`shared/${id}`);
    expect(
      pluginNamespaces({ 'shared/a': { k: 'v' }, 'shared/empty': {}, legacy: { k: 'v' } }),
    ).toEqual(['a', ':legacy']);
  });
});
