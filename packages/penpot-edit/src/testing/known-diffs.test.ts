import { describe, expect, it, vi } from 'vitest';
import { inRange, KNOWN_DIFFS, knownDiffs, type KnownDiff } from './known-diffs.ts';

describe('inRange', () => {
  it('compares release versions, ignoring the build suffix', () => {
    expect(inRange('2.19.5-1795510585', '<2.20')).toBe(true);
    expect(inRange('2.20.0-1800000000', '<2.20')).toBe(false);
    expect(inRange('2.19.5', '>=2.19 <2.20')).toBe(true);
    expect(inRange('2.18.9', '>=2.19 <2.20')).toBe(false);
    expect(inRange('2.19.5', '=2.19.5')).toBe(true);
  });

  it('treats a non-release frontend (develop) as newer than every release', () => {
    expect(inRange('develop', '<2.20')).toBe(false);
    expect(inRange('develop', '>=2.20')).toBe(true);
    expect(inRange(undefined, '<99')).toBe(false);
  });

  it('rejects a malformed range', () => {
    expect(() => inRange('2.19.5', '~2.19')).toThrow(/bad version comparator/);
  });
});

describe('knownDiffs', () => {
  const list: KnownDiff[] = [
    { suite: 'layout', case: 'c', check: 'edit', penpot: '<2.20', match: /^A\./, reason: 'r' },
    {
      suite: 'layout',
      case: 'd',
      check: 'edit',
      penpot: '<2.20',
      renderer: 'svg',
      match: /./,
      reason: 'svg only',
    },
  ];

  it('takes the covered lines and keeps the others', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const k = knownDiffs({ suite: 'layout', version: '2.19.5', renderer: 'wasm', list });
    expect(k.active.map((e) => e.case)).toEqual(['c']);
    expect(k.take('c', ['A.x: 1 ≠ 2', 'B.y: 1 ≠ 2'], 'edit')).toEqual(['B.y: 1 ≠ 2']);
    expect(k.take('c', ['A.x: 1 ≠ 2'], 'parity')).toEqual(['A.x: 1 ≠ 2']);
    expect(k.gone('c', 'edit')).toEqual([]);
  });

  it('reports an applicable known diff that covered nothing as gone', () => {
    const k = knownDiffs({ suite: 'layout', version: '2.19.5', renderer: 'wasm', list });
    expect(k.take('c', [], 'edit')).toEqual([]);
    expect(k.gone('c', 'edit')).toEqual([
      expect.stringMatching(/known diff gone on Penpot 2\.19\.5/),
    ]);
  });

  it('takes an intermittent difference either way', () => {
    const k = knownDiffs({
      suite: 'layout',
      version: '2.19.5',
      renderer: 'wasm',
      list: [{ ...list[0]!, intermittent: true }],
    });
    expect(k.take('c', [], 'edit')).toEqual([]);
    expect(k.gone('c', 'edit')).toEqual([]);
    expect(k.unchecked()).toEqual([]);
  });

  it('reports an applicable entry whose case was never compared', () => {
    const k = knownDiffs({ suite: 'layout', version: '2.19.5', renderer: 'wasm', list });
    expect(k.unchecked()).toEqual([expect.stringMatching(/never checked.*edit c$/)]);
    k.take('c', [], 'parity');
    expect(k.unchecked()).toHaveLength(1);
    k.gone('c', 'edit');
    expect(k.unchecked()).toEqual([]);
  });

  it('does not apply outside its version range', () => {
    const k = knownDiffs({ suite: 'layout', version: 'develop', renderer: 'wasm', list });
    expect(k.active).toEqual([]);
    expect(k.take('c', ['A.x'], 'edit')).toEqual(['A.x']);
    expect(k.gone('c', 'edit')).toEqual([]);
  });

  it('every listed entry has a valid range and a reason', () => {
    for (const k of KNOWN_DIFFS) {
      expect(() => inRange('2.19.5', k.penpot)).not.toThrow();
      expect(k.reason.length).toBeGreaterThan(10);
    }
  });
});
