import { afterEach, describe, expect, it, vi } from 'vitest';
import { takeCallNotices, withCallNotices } from './call-notices.ts';
import { fontCatalog, markupTextOptions, type EngineContext } from './runtime.ts';

const ctx = (editorRenderer?: () => Promise<{ renderer: 'wasm' | 'svg'; reason: string }>) =>
  ({
    baseUrl: 'http://penpot.test',
    token: 't',
    client: editorRenderer ? { editorRenderer } : {},
  }) as unknown as EngineContext;

describe('markupTextOptions', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("carries the renderer the user's editor runs to the markup measurers", async () => {
    const teams: unknown[] = [];
    const svg = ctx(async (...a: unknown[]) => {
      teams.push(a[0]);
      return { renderer: 'svg', reason: 'profile' };
    });
    expect(await markupTextOptions(svg, 'team-1')).toEqual({
      baseUrl: 'http://penpot.test',
      token: 't',
      renderer: 'svg',
    });
    expect(teams).toEqual(['team-1']);
    // a client that cannot tell: wasm, as writeRenderer
    expect((await markupTextOptions(ctx(), 'team-1'))?.renderer).toBe('wasm');
  });

  it('PENPOT_EDITOR_RENDERER overrides it', async () => {
    vi.stubEnv('PENPOT_EDITOR_RENDERER', 'svg');
    expect((await markupTextOptions(ctx(), undefined))?.renderer).toBe('svg');
  });
});

describe('fontCatalog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a failed read of the team's fonts is said, asked again, and only a good one is kept", async () => {
    const row = {
      id: 'v1',
      fontId: 'f1',
      fontFamily: 'Brand Sans',
      fontWeight: 400,
      fontStyle: 'normal',
      woff2FileId: 'w1',
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('down', { status: 500 }))
      .mockImplementation(async () => Response.json([row]));
    vi.stubGlobal('fetch', fetch);
    const call = () =>
      withCallNotices(async () => {
        const catalog = await fontCatalog(ctx(), 'team-fonts');
        return { brand: !!catalog.byKey.get('brand sans'), said: takeCallNotices().join() };
      });
    // two at once share the failed read, and both say so
    const failed = await Promise.all([call(), call()]);
    for (const r of failed) {
      expect(r.brand).toBe(false);
      expect(r.said).toMatch(/fonts could not be read.*fallback font/);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await call()).toEqual({ brand: true, said: '' });
    expect(await call()).toEqual({ brand: true, said: '' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
