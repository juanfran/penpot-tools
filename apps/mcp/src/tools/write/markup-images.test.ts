import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PenpotApiError } from '@penpot-tools/penpot-edit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MediaInfo } from '../../runtime.ts';
import {
  blockedAddress,
  fetchPublic,
  imageSize,
  imageSources,
  readImageFile,
  uploadMarkupImages,
  type MarkupImagesOptions,
} from './markup-images.ts';

// 1×1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const DATA = `data:image/png;base64,${PNG.toString('base64')}`;
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"></svg>`;
/** An svg data: URL told apart by its width (40 + n). */
const svg = (n: number) =>
  `data:image/svg+xml;base64,${Buffer.from(SVG.replace('40', String(40 + n))).toString('base64')}`;

function uploader() {
  const calls: string[] = [];
  let n = 0;
  const upload = async (bytes: Uint8Array, name: string, type: string): Promise<MediaInfo> => {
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

/**
 * `uploadMarkupImages` as a write uses it: the uploads committed and their
 * real ids swapped in; `summary` is the upload's or the dry run's line.
 */
async function images(markup: string, opts: MarkupImagesOptions) {
  const r = await uploadMarkupImages(markup, opts);
  const done = await r.commit?.();
  let out = r.markup;
  for (const [madeUp, real] of Object.entries(done?.ids ?? {})) out = out.replaceAll(madeUp, real);
  return { ...r, markup: out, summary: done?.summary ?? r.dryRunSummary() };
}

// a PNG signature and header, then junk: passes a byte sniff, not a decoder
const CORRUPT = Buffer.concat([PNG.subarray(0, 33), Buffer.from('this is not image data at all')]);

describe('every image is decoded before any upload', () => {
  it('a corrupt image is a warning and an empty box, in a dry run and a real call', async () => {
    const markup = `<img alt="Good" src="${DATA}"><img alt="Bad" src="data:image/png;base64,${CORRUPT.toString('base64')}">`;
    for (const real of [false, true]) {
      const { calls, upload } = uploader();
      const r = await images(markup, real ? { upload } : {});
      expect(r.failures, String(real)).toEqual([
        expect.stringMatching(
          /^<img alt="Bad">: image .* not uploaded \(not a valid image: the browser cannot decode it\)/,
        ),
      ]);
      expect(r.summary).toMatch(/1 image\b/);
      expect(calls).toHaveLength(real ? 1 : 0);
      // the bad source is out of the markup: no second warning from the builder or the sandbox
      expect(r.markup).toMatch(/<img alt="Good" src="penpot-media:[0-9a-f-]{36}">/);
      expect(r.markup).toContain('<img alt="Bad">');
    }
  });

  it('a failed background url() is dropped from the markup too', async () => {
    const r = await images(
      `<div style="background:url('/nonexistent/x.png') center / cover, #fff"></div>`,
      {},
    );
    expect(r.failures).toHaveLength(1);
    expect(r.markup).toBe(`<div style="background:none center / cover, #fff"></div>`);
    // the box keeps its colour: no "empty box" (verifier finding F6)
    expect(r.failures[0]).toContain(
      'that background layer is dropped (the layer keeps its other background layers and colour, if any)',
    );
    expect(r.failures[0]).not.toContain('empty box');
    expect(r.failures[0]).toContain('url(penpot-media:<id>)');
  });

  it('an upload Penpot refuses: the error names what this call already uploaded', async () => {
    let n = 0;
    const upload = async (_b: Uint8Array, name: string, type: string): Promise<MediaInfo> => {
      if (++n === 2)
        throw new PenpotApiError('upload-file-media-object', 400, {
          code: 'invalid-image',
          hint: 'ImageMagick said things',
        });
      return { id: '00000000-0000-0000-0000-000000000001', name, width: 1, height: 1, mtype: type };
    };
    const svg = `data:image/svg+xml;base64,${Buffer.from(SVG).toString('base64')}`;
    const r = await uploadMarkupImages(`<img alt="A" src="${DATA}"><img alt="B" src="${svg}">`, {
      upload,
    });
    await expect(r.commit!()).rejects.toThrow(
      /^Penpot refused the image of <img alt="B"> \(invalid-image\)\. Nothing was written; 1 image this call uploaded \(<img alt="A">, media 00000000-0000-0000-0000-000000000001\) is unused/,
    );
    await expect(r.commit!()).rejects.not.toThrow(/ImageMagick/);
  });
});

describe('an image written as text is never read nor rewritten; a rule that styles nothing uploads nothing', () => {
  it('an <img> written as text in textarea / xmp / plaintext / noscript / title is text', async () => {
    const inText = `<img src="${DATA}">`;
    for (const tag of ['textarea', 'xmp', 'noscript', 'title', 'plaintext']) {
      const markup = `<${tag}>${inText}</${tag}>`;
      const { calls, upload } = uploader();
      const r = await images(markup, { upload });
      expect(calls, tag).toEqual([]);
      expect(r.markup, tag).toBe(markup);
    }
    // the same URL as a real image too: uploaded once, the textarea's text untouched
    const { calls, upload } = uploader();
    const both = `<img alt="Real" src="${DATA}"><textarea data-name="TA">${inText}</textarea>`;
    const r = await images(both, { upload });
    expect(calls).toHaveLength(1);
    expect(r.markup).toBe(
      `<img alt="Real" src="penpot-media:00000000-0000-0000-0000-000000000001"><textarea data-name="TA">${inText}</textarea>`,
    );
  });

  it('a style rule that matches no element (or only prints, or styles a pseudo-element) uploads nothing', async () => {
    const { calls, upload } = uploader();
    const r = await images(
      `<style>.nomatch{background:url(${svg(1)})} @media print{.pr{background-image:url(${svg(2)})}}` +
        ` .pr::before{background:url(${svg(3)})} .pr:hover{background:url(${svg(4)})}` +
        ` @media (min-width:1px){.pr{background:url(${svg(5)})}}</style><div class="pr"></div>`,
      { upload },
    );
    expect(r.failures).toEqual([]);
    // only the rule that styles a real element on screen
    expect(calls).toEqual(['image:image/svg+xml:' + SVG.length]);
    expect(r.markup).toContain('url(penpot-media:');
    expect(r.markup).toContain(`.nomatch{background:url(${svg(1)})}`);
  });
});

describe('a source is read only when a rendered element draws it', () => {
  function widths() {
    const got: number[] = [];
    let k = 0;
    const upload = async (bytes: Uint8Array, name: string, type: string) => {
      got.push(Number(/width="(\d+)"/.exec(Buffer.from(bytes).toString())![1]) - 40);
      return {
        id: `00000000-0000-0000-0000-0000000000${String(++k).padStart(2, '0')}`,
        name,
        width: 1,
        height: 1,
        mtype: type,
      };
    };
    return { got, upload };
  }

  it('display:none (rule, inline, hidden, a hidden parent), overridden, @media / @supports / <style media> that do not apply', async () => {
    const { got, upload } = widths();
    const r = await images(
      `<style>.gone{display:none;background:url(${svg(1)})}` +
        ` .ov{background:url(${svg(2)})} .ov{background-image:url(${svg(3)})}` +
        ` @media (max-width:1px){.ov{background-image:url(${svg(4)})}}` +
        ` @supports (display:nope){.ov{background-image:url(${svg(5)})}}</style>` +
        `<style media="print">.ov{background-image:url(${svg(6)})}</style>` +
        `<div class="gone" style="width:10px;height:10px"></div>` +
        `<div class="ov" style="width:10px;height:10px"></div>` +
        `<div style="display:none;background:url(${svg(7)})"></div>` +
        `<img hidden src="${svg(8)}">` +
        `<div style="display:none"><img src="${svg(9)}"></div>` +
        `<img alt="Shown" src="${svg(10)}">`,
      { upload },
    );
    expect(r.failures).toEqual([]);
    // only the declaration that wins on a rendered element, and the shown img
    expect(got.sort((a, b) => a - b)).toEqual([3, 10]);
    expect(r.summary).toMatch(/uploaded 2 images/);
  });

  it('a responsive background is read at the viewport width the write lays out in', async () => {
    const markup =
      `<style>.hero{background-image:url(${svg(2)})}` +
      ` @media (min-width:1024px){.hero{background-image:url(${svg(3)})}}` +
      ` @media (min-width:1366px){.hero{background-image:url(${svg(4)})}}` +
      ` @media (min-width:1920px){.hero{background-image:url(${svg(5)})}}</style>` +
      `<main><div class="hero" style="height:10px"></div></main>`;
    for (const [viewport, want] of [
      [1440, 4],
      [2400, 5],
      [800, 2],
    ] as const) {
      const { got, upload } = widths();
      const r = await images(markup, { upload, viewport });
      expect(got, String(viewport)).toEqual([want]);
      expect(r.failures).toEqual([]);
    }
  });

  it('once planned, only the images the layers use are uploaded and counted', async () => {
    const { got, upload } = widths();
    const r = await uploadMarkupImages(
      `<img alt="A" src="${svg(1)}"><img alt="B" src="${svg(2)}">`,
      { upload },
    );
    expect(Object.keys(r.media)).toHaveLength(2);
    const a = Object.values(r.media).find((m) => m.width === 41)!;
    r.only(new Set([a.id]));
    const done = await r.commit!();
    expect(got).toEqual([1]);
    expect(Object.keys(done.ids)).toEqual([a.id]);
    expect(done.summary).toMatch(/uploaded 1 image\b/);
  });
});

describe('machine safety and one warning per source', () => {
  it('an image over 50 megapixels by its header is not decoded nor uploaded', async () => {
    // a PNG header claiming 20000×20000 (the bytes after it do not matter: never decoded)
    const big = Buffer.from(PNG);
    big.writeUInt32BE(20000, 16);
    big.writeUInt32BE(20000, 20);
    const decoded: number[] = [];
    const { calls, upload } = uploader();
    const r = await images(
      `<img alt="Bomb" src="data:image/png;base64,${big.toString('base64')}">`,
      {
        upload,
        decode: async (imgs) => {
          decoded.push(imgs.length);
          return imgs.map(() => ({ width: 1, height: 1 }));
        },
      },
    );
    expect(decoded.filter((n) => n > 0)).toEqual([]);
    expect(calls).toEqual([]);
    expect(r.failures).toEqual([
      expect.stringMatching(
        /^<img alt="Bomb">: image .* not uploaded \(20000×20000 is more than 50 megapixels\)/,
      ),
    ]);
  });

  it('a source of another scheme (ftp:) is one warning and leaves the markup', async () => {
    const r = await images(`<img alt="F" src="ftp://example.com/x.png">`, {});
    expect(r.failures).toEqual([
      expect.stringMatching(
        /^<img alt="F">: image "ftp:\/\/example.com\/x.png" not uploaded \(not a data:, file or http\(s\) source\)/,
      ),
    ]);
    expect(r.markup).toBe('<img alt="F">');
  });
});

describe('imageSources', () => {
  it('finds img src and url() sources it can upload, labelled by element', () => {
    const s = imageSources(
      `<style>.hero{background:url('https://x.test/h.jpg')}</style><img alt="Logo" src="${DATA}"><img src="penpot-media:00000000-0000-0000-0000-000000000001"><img src="rel.png"><div data-name="Band" style="background-image:url(&quot;/tmp/a.png&quot;)"></div>`,
    );
    expect(s.map((x) => [x.url.slice(0, 22), x.label])).toEqual([
      ['https://x.test/h.jpg', '.hero { url() }'],
      [DATA.slice(0, 22), '<img alt="Logo">'],
      ['/tmp/a.png', '<div data-name="Band"> style'],
    ]);
  });

  it('reads the parsed markup: only img src and background(-image) url()', () => {
    const s = imageSources(
      `<!-- <img src="/etc/hostname"> -->` +
        `<img alt="x>y" title='<img src="/etc/passwd">' src="/tmp/real.png">` +
        `<div data-x="background:url(/etc/a.png)" style="mask-image:url(/tmp/mask.png); background-image: url('/tmp/bg.png')"></div>` +
        `<style>/* .a{background:url(/tmp/c.png)} */ @import url(/tmp/i.css); @font-face{font-family:F;src:url(/tmp/f.woff2)}` +
        `@media (min-width:1px){.m{background:url(/tmp/m.png) center}} .k{mask:url(/tmp/k.png)}</style>` +
        `<body style="background:url(/tmp/body.png)"></body>`,
    );
    expect(s.map((x) => x.url)).toEqual([
      '/tmp/real.png',
      '/tmp/bg.png',
      '/tmp/m.png',
      '/tmp/body.png',
    ]);
  });
});

describe('uploadMarkupImages', () => {
  it('uploads data: URLs once per bytes and rewrites img src and url()', async () => {
    const { calls, upload } = uploader();
    const known = new Map<string, MediaInfo>();
    const r = await images(
      `<img src="${DATA}"><img src='${DATA}'><div style="background:url(${DATA}) center/cover"></div>`,
      { upload, known },
    );
    expect(calls).toEqual(['image:image/png:' + PNG.length]);
    expect(r.markup).toBe(
      '<img src="penpot-media:00000000-0000-0000-0000-000000000001"><img src="penpot-media:00000000-0000-0000-0000-000000000001"><div style="background:url(penpot-media:00000000-0000-0000-0000-000000000001) center/cover"></div>',
    );
    expect(r.summary).toMatch(/^uploaded 1 image, 0 KB/);
    // the same bytes again (another call on that file): reused, not uploaded
    const again = await images(`<img src="${DATA}">`, { upload, known });
    expect(calls).toHaveLength(1);
    expect(again.summary).toMatch(/uploaded 0 images \(\+1 already uploaded\)/);
  });

  it('rewrites a url() whatever entities its quotes and address are written with', async () => {
    const quotes = ['&#x27;', '&#X0027;', '&#39;', '&#34;', '&#x22;', '&apos;', '&quot;'];
    const spelled = (n: number) => svg(n).replaceAll('/', '&#x2F;');
    const { calls, upload } = uploader();
    const r = await images(
      quotes
        .map((q, i) => `<div style="height:9px;background-image:url(${q}${spelled(i)}${q})"></div>`)
        .join('') +
        `<div style="height:9px;background:url(${spelled(7)})"></div>` +
        `<img src="${spelled(8)}">`,
      { upload },
    );
    expect(r.failures).toEqual([]);
    expect(calls).toHaveLength(9);
    expect(r.markup.match(/url\(penpot-media:[^)]+\)/g)).toHaveLength(8);
    expect(r.markup).toMatch(/<img src="penpot-media:/);
    expect(r.markup).not.toContain('data:');
  });

  it('an entity in the text of a <style> is part of the address, as the browser reads it', async () => {
    const address = `data:image/svg+xml;charset=utf-8,${SVG.replace('></svg>', '><text>&#8226;</text></svg>')}`;
    const { calls, upload } = uploader();
    const r = await images(
      `<style>.a{height:9px;background-image:url('${address}')}</style><div class="a"></div>`,
      { upload },
    );
    expect(r.failures).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(r.markup).toContain('background-image:url(penpot-media:');
  });

  it('reads absolute paths and file:// URLs; refuses special files and non-images', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'mimg-'));
    writeFileSync(join(dir, 'a.svg'), SVG);
    writeFileSync(join(dir, 'notes.txt'), 'hello');
    symlinkSync('/dev/null', join(dir, 'null.png'));
    symlinkSync(join(dir, 'a.svg'), join(dir, 'link.svg'));
    const { calls, upload } = uploader();
    const r = await images(
      `<img data-name="A" src="${join(dir, 'a.svg')}"><img data-name="L" src="file://${join(dir, 'link.svg')}"><img data-name="T" src="${join(dir, 'notes.txt')}"><img data-name="N" src="${join(dir, 'null.png')}">`,
      { upload },
    );
    expect(calls).toEqual(['a.svg:image/svg+xml:' + SVG.length]);
    expect(r.failures).toHaveLength(2);
    expect(r.failures[0]).toMatch(
      /^<img data-name="T">: image ".*notes.txt" not uploaded \(not a PNG, JPEG, GIF, WebP or SVG image \(checked its bytes\)\); .*src="penpot-media:<id>"$/,
    );
    expect(r.failures[1]).toMatch(/<img data-name="N">: .*a system file \(\/dev\)/);
  });

  it('reads no file under /proc, /sys or /dev, and reads at most the cap', async () => {
    const t0 = Date.now();
    await expect(readImageFile('/proc/self/pagemap', 1000)).rejects.toThrow(/system file/);
    await expect(readImageFile('/proc/self/environ', 1000)).rejects.toThrow(/system file/);
    const dir = mkdtempSync(join(tmpdir(), 'mimg-'));
    symlinkSync('/proc/self/pagemap', join(dir, 'p.png'));
    symlinkSync('/dev/zero', join(dir, 'z.png'));
    await expect(readImageFile(join(dir, 'p.png'), 1000)).rejects.toThrow(/system file/);
    await expect(readImageFile(join(dir, 'z.png'), 1000)).rejects.toThrow(/system file/);
    writeFileSync(join(dir, 'big.png'), new Uint8Array(3000));
    await expect(readImageFile(join(dir, 'big.png'), 1000)).rejects.toThrow(/larger than 1 KB/);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('a dry run uploads nothing and sizes images from their decoded pixels', async () => {
    const r = await images(`<img src="data:image/svg+xml,${encodeURIComponent(SVG)}">`, {});
    const m = Object.values(r.media)[0]!;
    expect(m).toMatchObject({ width: 40, height: 20, mtype: 'image/svg+xml' });
    expect(r.summary).toMatch(/^dry run: would upload 1 image/);
  });
});

describe('helpers', () => {
  it('blockedAddress: anything but a public unicast address, IPv4-mapped and NAT64 included', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.1.2.3',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      '::',
      'fd00::1',
      'fe80::1',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '[::ffff:7f00:1]',
      '::ffff:a9fe:a9fe',
      '::ffff:8.8.8.8',
      '::ffff:0:7f00:1',
      '::ffff:0:a00:1',
      '::7f00:1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      '2002:c0a8:101::1',
      '2002:808:808::1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      'fe80::1%eth0',
      'not-an-ip',
    ])
      expect(blockedAddress(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '93.184.216.34', '2606:4700::1111', '2a00:1450:4003::200e'])
      expect(blockedAddress(ip), ip).toBe(false);
  });
  it('imageSize reads PNG and SVG headers', () => {
    expect(imageSize(new Uint8Array(PNG), 'image/png')).toEqual({ width: 1, height: 1 });
    expect(imageSize(new TextEncoder().encode(SVG), 'image/svg+xml')).toEqual({
      width: 40,
      height: 20,
    });
  });
});

describe('http(s) sources (a server on 127.0.0.1)', () => {
  let server: Server;
  let port = 0;
  const hits: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      const to = (loc: string) => res.writeHead(302, { location: loc }).end();
      switch (req.url?.split('?')[0]) {
        case '/ok.png':
          return res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
        case '/big.png':
          return res.writeHead(200).end(new Uint8Array(2000));
        case '/stream.png':
          res.writeHead(200);
          res.write(new Uint8Array(800));
          return res.end(new Uint8Array(800));
        case '/silent':
          return; // never answers
        case '/dribble': {
          res.writeHead(200, { 'content-type': 'image/png' });
          const t = setInterval(() => res.write(new Uint8Array(1)), 50);
          req.on('close', () => clearInterval(t));
          return;
        }
        case '/to-mapped':
          return to(`http://[::ffff:127.0.0.1]:${port}/ok.png`);
        case '/to-metadata':
          return to('http://[::ffff:a9fe:a9fe]/latest/meta-data/');
        case '/to-name':
          return to(`http://intranet.test:${port}/ok.png`);
        default:
          return res.writeHead(404).end('no');
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('a slow source: no answer in time, and one time cap for the whole call', async () => {
    const open = { blocked: () => false };
    const t0 = Date.now();
    const r = await images(
      ['silent', 'dribble']
        .map((p) => `<img alt="${p}" src="http://127.0.0.1:${port}/${p}">`)
        .join(''),
      { ...open, limits: { timeoutMs: 300 } },
    );
    expect(
      r.failures.map((f) => f.replace(/^<img alt="([^"]+)">.* not uploaded \((.*)\);.*/, '$1: $2')),
    ).toEqual(['silent: no answer within 0.3 s', 'dribble: not received within 0.3 s']);
    // five slow sources stop at the call's cap, not five times the per-image one
    const t1 = Date.now();
    const many = await images(
      [1, 2, 3, 4, 5]
        .map((i) => `<img alt="d${i}" src="http://127.0.0.1:${port}/dribble?${i}">`)
        .join(''),
      { ...open, limits: { timeoutMs: 400, callTimeoutMs: 600 } },
    );
    expect(Date.now() - t1).toBeLessThan(1500);
    expect(many.failures).toHaveLength(5);
    expect(many.failures.at(-1)).toMatch(/the images of this call took more than 0\.6 s/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('refuses loopback in every spelling, by default, without connecting', async () => {
    hits.length = 0;
    const urls = [
      `http://127.0.0.1:${port}/ok.png`,
      `http://[::ffff:127.0.0.1]:${port}/ok.png`,
      `http://[::ffff:7f00:1]:${port}/ok.png`,
      `http://0x7f.1:${port}/ok.png`,
      `http://localhost:${port}/ok.png`,
      'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
    ];
    const { calls, upload } = uploader();
    const r = await images(urls.map((u) => `<img src="${u}">`).join(''), { upload });
    expect(calls).toEqual([]);
    expect(r.failures).toHaveLength(urls.length);
    for (const f of r.failures) expect(f).toMatch(/local or private address/);
    expect(hits).toEqual([]);
  });

  it('checks the address it connects to on every hop (redirects, names), and caps the size', async () => {
    hits.length = 0;
    const resolved: string[] = [];
    // this server stands for a public host: 127.0.0.1 alone is let through
    const blocked = (ip: string) => ip !== '127.0.0.1' && blockedAddress(ip);
    const hosts: Record<string, string[]> = {
      'cdn.test': ['127.0.0.1'],
      'intranet.test': ['10.0.0.5'],
    };
    const { calls, upload } = uploader();
    const r = await images(
      ['ok.png', 'to-mapped', 'to-metadata', 'to-name', 'big.png', 'stream.png', 'missing.png']
        .map((p) => `<img alt="${p}" src="http://cdn.test:${port}/${p}">`)
        .join(''),
      {
        upload,
        blocked,
        resolveHost: async (h) => {
          resolved.push(h);
          return hosts[h] ?? [];
        },
        limits: { perImage: 1000 },
      },
    );
    expect(calls).toEqual(['ok.png:image/png:' + PNG.length]);
    expect(
      r.failures.map((f) => f.replace(/^<img alt="([^"]+)">.* not uploaded \((.*)\);.*/, '$1: $2')),
    ).toEqual([
      'to-mapped: ::ffff:7f00:1 is a local or private address',
      'to-metadata: ::ffff:a9fe:a9fe is a local or private address',
      'to-name: intranet.test resolves to 10.0.0.5, a local or private address',
      'big.png: larger than 1 KB',
      'stream.png: larger than 1 KB',
      'missing.png: HTTP 404',
    ]);
    // the redirect targets were never requested; names resolved only through the checked lookup
    expect(hits.filter((h) => h === '/ok.png')).toHaveLength(1);
    expect(new Set(resolved)).toEqual(new Set(['cdn.test', 'intranet.test']));
  });
});

describe('fetchPublic (upload_media fonts)', () => {
  let server: Server;
  let port = 0;
  const accepts: string[] = [];
  beforeAll(async () => {
    server = createServer((req, res) => {
      accepts.push(String(req.headers['accept']));
      if (req.url === '/big') return res.writeHead(200).end(Buffer.alloc(2048));
      if (req.url === '/moved') return res.writeHead(302, { location: '/Brand-Bold.woff2' }).end();
      res.writeHead(200).end(Buffer.from('wOF2rest'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('downloads with the caller accept and cap, following redirects; private addresses refused', async () => {
    const open = { blocked: () => false, accept: 'font/*', cap: 1024 };
    const got = await fetchPublic(`http://127.0.0.1:${port}/moved`, open);
    expect(Buffer.from(got.bytes).toString()).toBe('wOF2rest');
    expect(got.name).toBe('Brand-Bold.woff2');
    expect(accepts).toEqual(['font/*', 'font/*']);
    await expect(fetchPublic(`http://127.0.0.1:${port}/big`, open)).rejects.toThrow(/larger than/);
    await expect(
      fetchPublic(`http://127.0.0.1:${port}/x`, { accept: '*/*', cap: 1024 }),
    ).rejects.toThrow(/local or private address/);
  });
});
