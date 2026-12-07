import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  imageSize,
  imageSources,
  privateAddress,
  uploadMarkupImages,
  type UploadedImage,
} from './markup-images.ts';

// 1×1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const DATA = `data:image/png;base64,${PNG.toString('base64')}`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"></svg>`;

function uploader() {
  const calls: string[] = [];
  let n = 0;
  const upload = async (bytes: Uint8Array, name: string, type: string): Promise<UploadedImage> => {
    calls.push(`${name}:${type}:${bytes.length}`);
    n++;
    return {
      id: `00000000-0000-0000-0000-00000000000${n}`,
      name,
      width: 1,
      height: 1,
      mtype: type,
    };
  };
  return { calls, upload };
}

describe('imageSources', () => {
  it('finds img src and url() sources it can upload, labelled by element', () => {
    const s = imageSources(
      `<style>.hero{background:url('https://x.test/h.jpg')}</style><img alt="Logo" src="${DATA}"><img src="penpot-media:00000000-0000-0000-0000-000000000001"><img src="rel.png"><div data-name="Band" style="background-image:url(&quot;/tmp/a.png&quot;)"></div>`,
    );
    expect(s.map((x) => [x.url.slice(0, 22), x.label])).toEqual([
      [DATA.slice(0, 22), '<img alt="Logo">'],
      ['/tmp/a.png', '<div data-name="Band"> style'],
      ['https://x.test/h.jpg', '.hero { url() }'],
    ]);
  });
});

describe('uploadMarkupImages', () => {
  it('uploads data: URLs once per bytes and rewrites img src and url()', async () => {
    const { calls, upload } = uploader();
    const known = new Map<string, UploadedImage>();
    const r = await uploadMarkupImages(
      `<img src="${DATA}"><img src='${DATA}'><div style="background:url(${DATA}) center/cover"></div>`,
      { upload, known },
    );
    expect(calls).toEqual(['image:image/png:' + PNG.length]);
    expect(r.markup).toBe(
      '<img src="penpot-media:00000000-0000-0000-0000-000000000001"><img src="penpot-media:00000000-0000-0000-0000-000000000001"><div style="background:url(penpot-media:00000000-0000-0000-0000-000000000001) center/cover"></div>',
    );
    expect(r.summary).toMatch(/^uploaded 1 image, 0 KB/);
    // the same bytes again (another call on that file): reused, not uploaded
    const again = await uploadMarkupImages(`<img src="${DATA}">`, { upload, known });
    expect(calls).toHaveLength(1);
    expect(again.summary).toMatch(/uploaded 0 images \(\+1 already uploaded\)/);
  });

  it('reads absolute paths and file:// URLs; refuses relative paths, special files and non-images', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimg-'));
    writeFileSync(join(dir, 'a.svg'), SVG);
    writeFileSync(join(dir, 'notes.txt'), 'hello');
    symlinkSync('/dev/null', join(dir, 'null.png'));
    symlinkSync(join(dir, 'a.svg'), join(dir, 'link.svg'));
    const { calls, upload } = uploader();
    const r = await uploadMarkupImages(
      `<img data-name="A" src="${join(dir, 'a.svg')}"><img data-name="L" src="file://${join(dir, 'link.svg')}"><img data-name="T" src="${join(dir, 'notes.txt')}"><img data-name="N" src="${join(dir, 'null.png')}">`,
      { upload },
    );
    expect(calls).toEqual(['a.svg:image/svg+xml:' + SVG.length]);
    expect(r.failures).toHaveLength(2);
    expect(r.failures[0]).toMatch(
      /^<img data-name="T">: image ".*notes.txt" not uploaded \(not a PNG, JPEG, GIF, WebP or SVG image \(checked its bytes\)\); .*src="penpot-media:<id>"$/,
    );
    expect(r.failures[1]).toMatch(/<img data-name="N">: .*not a regular file/);
  });

  it('fetches http(s) in Node: public hosts only, redirects re-checked, size capped', async () => {
    const hosts: Record<string, string[]> = {
      'cdn.test': ['93.184.216.34'],
      'intranet.test': ['10.0.0.5'],
    };
    const fetched: string[] = [];
    const fakeFetch = (async (url: string) => {
      fetched.push(url);
      if (url === 'https://cdn.test/moved')
        return new Response(null, {
          status: 302,
          headers: { location: 'https://intranet.test/x.png' },
        });
      if (url === 'https://cdn.test/big.png') return new Response(new Uint8Array(2000));
      if (url === 'https://cdn.test/missing.png') return new Response('no', { status: 404 });
      return new Response(PNG);
    }) as unknown as typeof fetch;
    const { calls, upload } = uploader();
    const r = await uploadMarkupImages(
      ['ok.png', 'moved', 'big.png', 'missing.png']
        .map((p) => `<img alt="${p}" src="https://cdn.test/${p}">`)
        .join('') + '<img alt="local" src="http://127.0.0.1:8080/a.png">',
      {
        upload,
        fetch: fakeFetch,
        resolveHost: async (h) => hosts[h] ?? [],
        limits: { perImage: 1000 },
      },
    );
    expect(calls).toEqual(['ok.png:image/png:' + PNG.length]);
    expect(r.failures.map((f) => f.replace(/ not uploaded.*?\((.*)\);.*/, ': $1'))).toEqual([
      '<img alt="moved">: image "https://cdn.test/moved": intranet.test is a local or private address',
      '<img alt="big.png">: image "https://cdn.test/big.png": larger than 1 KB',
      '<img alt="missing.png">: image "https://cdn.test/missing.png": HTTP 404',
      '<img alt="local">: image "http://127.0.0.1:8080/a.png": 127.0.0.1 is a local or private address',
    ]);
    expect(fetched).not.toContain('https://intranet.test/x.png');
  });

  it('a dry run uploads nothing and sizes images from their header', async () => {
    const r = await uploadMarkupImages(
      `<img src="data:image/svg+xml,${encodeURIComponent(SVG)}">`,
      {},
    );
    const m = Object.values(r.media)[0]!;
    expect(m).toMatchObject({ width: 40, height: 20, mtype: 'image/svg+xml' });
    expect(r.summary).toMatch(/^dry run: would upload 1 image/);
  });
});

describe('helpers', () => {
  it('privateAddress', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '0.0.0.0',
    ])
      expect(privateAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '93.184.216.34', '2606:4700::1111'])
      expect(privateAddress(ip), ip).toBe(false);
  });
  it('imageSize reads PNG and SVG headers', () => {
    expect(imageSize(new Uint8Array(PNG), 'image/png')).toEqual({ width: 1, height: 1 });
    expect(imageSize(new TextEncoder().encode(SVG), 'image/svg+xml')).toEqual({
      width: 40,
      height: 20,
    });
  });
});
