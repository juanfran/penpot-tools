import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  flagOn,
  parsePenpotFlags,
  parseRendererOverride,
  resolveEditorRenderer,
} from './editor-renderer.ts';
import { PenpotClient } from './client.ts';

describe('resolveEditorRenderer (frontend setup-wasm-features)', () => {
  it('with the default flags the profile decides, svg unless it chose wasm; the team is not read', () => {
    expect(resolveEditorRenderer({}).renderer).toBe('svg');
    expect(resolveEditorRenderer({ profileRenderer: 'svg' }).renderer).toBe('svg');
    expect(
      resolveEditorRenderer({ profileRenderer: undefined, teamFeatures: ['render-wasm/v1'] })
        .renderer,
    ).toBe('svg');
    expect(resolveEditorRenderer({ profileRenderer: 'wasm' }).renderer).toBe('wasm');
  });

  it('without the renderer switch: the instance flag, else the team feature', () => {
    const flags = 'enable-login disable-render-switch';
    expect(resolveEditorRenderer({ flags, profileRenderer: 'svg' }).renderer).toBe('wasm');
    const off = `${flags} disable-feature-render-wasm`;
    expect(resolveEditorRenderer({ flags: off, profileRenderer: 'wasm' }).renderer).toBe('svg');
    expect(resolveEditorRenderer({ flags: off, teamFeatures: ['render-wasm/v1'] }).renderer).toBe(
      'wasm',
    );
  });

  it('flags: defaults, then enable/disable in order (last wins)', () => {
    expect(flagOn(undefined, 'render-switch')).toBe(true);
    expect(flagOn('disable-render-switch enable-render-switch', 'render-switch')).toBe(true);
    expect(flagOn('enable-render-switch disable-render-switch', 'render-switch')).toBe(false);
    expect(flagOn('', 'mcp')).toBe(false);
  });

  it('parses config.js and overrides', () => {
    expect(parsePenpotFlags('var penpotFlags = "enable-a disable-b";\nvar x = 1;')).toBe(
      'enable-a disable-b',
    );
    expect(parsePenpotFlags('nothing')).toBeUndefined();
    expect(parseRendererOverride('SVG')).toBe('svg');
    expect(parseRendererOverride('cljs')).toBe('svg');
    expect(parseRendererOverride('wasm')).toBe('wasm');
    expect(parseRendererOverride('auto')).toBeUndefined();
  });
});

describe('PenpotClient.editorRenderer', () => {
  function client(profile: unknown, flags: string | null, team?: unknown) {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      const u = String(url);
      calls.push(u.replace('http://p.test', ''));
      if (u.endsWith('/js/config.js'))
        return new Response(flags === null ? 'x' : `var penpotFlags = "${flags}";`, {
          status: flags === null ? 404 : 200,
        });
      const body = u.endsWith('/get-profile') ? profile : team;
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    return {
      c: new PenpotClient({ baseUrl: 'http://p.test', token: 't', fetch: fetchImpl }),
      calls,
    };
  }

  it('reads the profile setting under the default flags (cached), the team only without the switch', async () => {
    const { c, calls } = client({ props: { renderer: 'wasm' } }, 'enable-mcp');
    expect((await c.editorRenderer('team' as never)).renderer).toBe('wasm');
    await c.editorRenderer('team' as never);
    // both asked at once
    expect([...calls].sort()).toEqual(['/api/rpc/command/get-profile', '/js/config.js']);

    const off = client({ props: {} }, 'disable-render-switch disable-feature-render-wasm', {
      features: ['render-wasm/v1'],
    });
    expect((await off.c.editorRenderer('team' as never)).renderer).toBe('wasm');
    expect(off.calls).toContain('/api/rpc/command/get-team');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('an unreadable config or profile counts as the defaults (svg), cached briefly, then read again', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { c, calls } = client({}, null);
    expect((await c.editorRenderer()).renderer).toBe('svg');
    await c.editorRenderer();
    // not one read per write
    expect(calls.filter((u) => u === '/js/config.js')).toHaveLength(1);
    now += 11_000;
    await c.editorRenderer();
    expect(calls.filter((u) => u === '/js/config.js')).toHaveLength(2);

    let fail = true;
    let profileReads = 0;
    const flaky = new PenpotClient({
      baseUrl: 'http://p.test',
      token: 't',
      fetch: (async (url: string | URL) => {
        if (String(url).endsWith('/js/config.js')) return new Response('var penpotFlags = "";');
        profileReads++;
        if (fail) return new Response('{}', { status: 403 });
        return new Response(JSON.stringify({ props: { renderer: 'wasm' } }), {
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    expect((await flaky.editorRenderer()).renderer).toBe('svg');
    fail = false;
    expect((await flaky.editorRenderer()).renderer).toBe('svg');
    expect(profileReads).toBe(1);
    now += 11_000;
    expect((await flaky.editorRenderer()).renderer).toBe('wasm');
  });

  it('without the switch but with the instance flag: the profile does not decide and the team is not read', async () => {
    const { c, calls } = client({}, 'disable-render-switch enable-feature-render-wasm');
    expect((await c.editorRenderer('team' as never)).renderer).toBe('wasm');
    expect(calls).not.toContain('/api/rpc/command/get-team');
  });

  it('with the renderer switch the team does not decide: one cached answer for every team', async () => {
    const { c, calls } = client({ props: { renderer: 'wasm' } }, '');
    await c.editorRenderer('a' as never);
    await c.editorRenderer('b' as never);
    expect([...calls].sort()).toEqual(['/api/rpc/command/get-profile', '/js/config.js']);
  });

  it('past a minute the last answer is served while the setting is read again for the next call', async () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const profile = { props: { renderer: 'wasm' } };
    const { c, calls } = client(profile, '');
    const reads = () => calls.filter((u) => u.endsWith('/get-profile')).length;
    expect((await c.editorRenderer()).renderer).toBe('wasm');
    profile.props.renderer = 'svg';
    now += 61_000;
    expect((await c.editorRenderer()).renderer).toBe('wasm');
    expect(reads()).toBe(2);
    expect((await c.editorRenderer()).renderer).toBe('svg');
    // too old to serve: read first
    profile.props.renderer = 'wasm';
    now += 11 * 60_000;
    expect((await c.editorRenderer()).renderer).toBe('wasm');
  });
});
