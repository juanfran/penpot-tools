/**
 * Images in one step (`write_markup`): every `<img src>` and CSS `url()` of
 * the markup that is a `data:` URL, an absolute path / `file://` URL or an
 * `http(s)` URL is read (files and the network in Node, never in the
 * measuring sandbox), checked from its bytes, uploaded to the file like
 * `upload_media` and rewritten to `penpot-media:<id>`.
 *
 * Limits: per image 30 MB (`upload_media`'s), 60 MB in all, 40 images per
 * call; http(s) only to public addresses (no loopback / private / link-local
 * host), 15 s, at most 3 redirects. Files: only the paths the markup names,
 * regular files (a symlink is followed only to a regular file). The same
 * bytes are uploaded once per call and once per file in this process.
 */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { basename, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sniffImageType } from '@penpot-tools/penpot-edit';

export const IMAGE_LIMITS = {
  perImage: 30 * 1024 * 1024,
  total: 60 * 1024 * 1024,
  count: 40,
  timeoutMs: 15_000,
  redirects: 3,
};

export interface UploadedImage {
  id: string;
  name: string;
  width: number;
  height: number;
  mtype: string;
}

export interface MarkupImagesOptions {
  /** Uploads the bytes; absent: a dry run (ids are made up, nothing is written). */
  upload?: (bytes: Uint8Array, name: string, type: string) => Promise<UploadedImage>;
  /** Hash → media already uploaded to this file (reused, filled with new uploads). */
  known?: Map<string, UploadedImage>;
  /** Test hooks. */
  fetch?: typeof fetch;
  resolveHost?: (host: string) => Promise<string[]>;
  limits?: Partial<typeof IMAGE_LIMITS>;
}

export interface MarkupImagesResult {
  markup: string;
  /** Media of the rewritten sources (id → size / type), for the builder. */
  media: Record<string, UploadedImage>;
  /** `uploaded 2 images (…)` / `dry run: would upload …`, or nothing. */
  summary?: string;
  /** One per source that could not be used, naming its element. */
  failures: string[];
}

interface Source {
  url: string;
  /** Where it appears: `<img alt="Logo">`, `.hero background-image`. */
  label: string;
}

const SOURCE_RE = /^(data:|file:|https?:|\/)/i;

/** The sources of the markup the importer can upload, by URL, first label kept. */
export function imageSources(markup: string): Source[] {
  const out = new Map<string, Source>();
  const add = (raw: string, label: string) => {
    const url = decodeAttr(raw.trim());
    if (!url || /^penpot-media:/i.test(url) || !SOURCE_RE.test(url) || url.startsWith('//')) return;
    if (!out.has(url)) out.set(url, { url, label });
  };
  for (const m of markup.matchAll(/<img\b[^>]*>/gi)) {
    const src = attr(m[0], 'src');
    if (src !== undefined) add(src, elementLabel(m[0]));
  }
  // url() in style attributes and <style> blocks
  for (const m of markup.matchAll(/<([a-z][\w-]*)\b[^>]*\sstyle\s*=\s*("[^"]*"|'[^']*')[^>]*>/gi)) {
    for (const u of urls(m[2]!.slice(1, -1))) add(u, `${elementLabel(m[0])} style`);
  }
  for (const m of markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    for (const rule of m[1]!.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      for (const u of urls(rule[2]!)) add(u, `${rule[1]!.trim().slice(0, 60)} { url() }`);
    }
  }
  return [...out.values()];
}

function urls(css: string): string[] {
  return [...decodeAttr(css).matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? '',
  );
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

function decodeAttr(v: string): string {
  return v
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** `<img data-name="Logo">`, `<img alt="Team photo">`, `<div class="hero">`. */
function elementLabel(tag: string): string {
  const name = /^<([a-z][\w-]*)/i.exec(tag)?.[1]?.toLowerCase() ?? 'img';
  for (const a of ['data-name', 'alt', 'id', 'class']) {
    const v = attr(tag, a);
    if (v) return `<${name} ${a}="${v.slice(0, 40)}">`;
  }
  return `<${name}>`;
}

const sizeText = (n: number) =>
  n >= 1024 * 1024
    ? `${Math.round(n / 1024 / 1024)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;

const shortUrl = (u: string) =>
  u.startsWith('data:') ? `${u.slice(0, 30)}…` : u.length > 100 ? `${u.slice(0, 97)}…` : u;

/** Reads every source, uploads it (or not, in a dry run) and rewrites the markup. */
export async function uploadMarkupImages(
  markup: string,
  opts: MarkupImagesOptions,
): Promise<MarkupImagesResult> {
  const limits = { ...IMAGE_LIMITS, ...opts.limits };
  const sources = imageSources(markup);
  const failures: string[] = [];
  const media: Record<string, UploadedImage> = {};
  if (!sources.length) return { markup, media, failures };
  const byUrl = new Map<string, UploadedImage>();
  const byHash = new Map<string, UploadedImage>();
  let total = 0;
  let uploaded = 0;
  let reused = 0;
  let bytesUp = 0;
  for (const [i, s] of sources.entries()) {
    try {
      if (i >= limits.count) throw new Error(`more than ${limits.count} images in one call`);
      const { bytes, name } = await readSource(s.url, limits, opts);
      total += bytes.length;
      if (total > limits.total)
        throw new Error(`the images add up to more than ${sizeText(limits.total)}`);
      const type = sniffImageType(bytes);
      if (!type) throw new Error('not a PNG, JPEG, GIF, WebP or SVG image (checked its bytes)');
      const hash = createHash('sha256').update(bytes).digest('hex');
      let m = byHash.get(hash) ?? opts.known?.get(hash);
      if (m) reused++;
      else if (opts.upload) {
        m = await opts.upload(bytes, name, type);
        opts.known?.set(hash, m);
        uploaded++;
        bytesUp += bytes.length;
      } else {
        const size = imageSize(bytes, type) ?? { width: 100, height: 100 };
        m = { id: randomUUID(), name, mtype: type, ...size };
        uploaded++;
        bytesUp += bytes.length;
      }
      byHash.set(hash, m);
      byUrl.set(s.url, m);
      media[m.id] = m;
    } catch (err) {
      failures.push(
        `${s.label}: image "${shortUrl(s.url)}" not uploaded (${(err as Error).message}); it stays out of the design (an empty box). Fix the source or upload it with upload_media and use src="penpot-media:<id>"`,
      );
    }
  }
  const out = rewrite(markup, byUrl);
  const n = uploaded + reused;
  const summary = n
    ? `${opts.upload ? 'uploaded' : 'dry run: would upload'} ${uploaded} image${uploaded === 1 ? '' : 's'}${reused ? ` (+${reused} already uploaded)` : ''}, ${Math.round(bytesUp / 1024)} KB → src="penpot-media:<id>"`
    : undefined;
  return { markup: out, media, failures, ...(summary ? { summary } : {}) };
}

/** Every occurrence of a source URL (attribute or url()) → `penpot-media:<id>`. */
function rewrite(markup: string, byUrl: Map<string, UploadedImage>): string {
  if (!byUrl.size) return markup;
  const swap = (raw: string) => {
    const m = byUrl.get(decodeAttr(raw.trim()));
    return m ? `penpot-media:${m.id}` : undefined;
  };
  let out = markup.replace(/<img\b[^>]*>/gi, (tag) =>
    tag.replace(
      /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
      (all, pre: string, a?: string, b?: string, c?: string) => {
        const id = swap(a ?? b ?? c ?? '');
        return id ? `${pre}"${id}"` : all;
      },
    ),
  );
  out = out.replace(
    /url\(\s*(?:(&quot;|"|')([\s\S]*?)\1|([^)\s]*))\s*\)/gi,
    (all, _q: string, quoted?: string, bare?: string) => {
      const id = swap(quoted ?? bare ?? '');
      return id ? `url(${id})` : all;
    },
  );
  return out;
}

async function readSource(
  url: string,
  limits: typeof IMAGE_LIMITS,
  opts: MarkupImagesOptions,
): Promise<{ bytes: Uint8Array; name: string }> {
  if (/^data:/i.test(url)) return { bytes: dataUrlBytes(url, limits.perImage), name: 'image' };
  if (/^https?:/i.test(url)) return fetchImage(url, limits, opts);
  const path = /^file:/i.test(url) ? fileURLToPath(url) : url;
  if (!isAbsolute(path)) throw new Error('not an absolute path');
  return { bytes: await readImageFile(path, limits.perImage), name: basename(path) };
}

function dataUrlBytes(url: string, cap: number): Uint8Array {
  const m = /^data:([^,]*?),([\s\S]*)$/i.exec(url);
  if (!m) throw new Error('malformed data: URL');
  const base64 = /;base64$/i.test(m[1]!);
  const body = m[2]!;
  if ((base64 ? (body.length * 3) / 4 : body.length) > cap * 3)
    throw new Error(`larger than ${sizeText(cap)}`);
  const bytes = base64
    ? new Uint8Array(Buffer.from(body.replace(/\s+/g, ''), 'base64'))
    : new TextEncoder().encode(decodeURIComponent(body));
  if (bytes.length > cap) throw new Error(`larger than ${sizeText(cap)}`);
  return bytes;
}

/** A regular file (a symlink only to one), at most `cap` bytes. */
async function readImageFile(path: string, cap: number): Promise<Uint8Array> {
  const link = await lstat(path);
  const real = link.isSymbolicLink() ? await realpath(path) : path;
  const info = link.isSymbolicLink() ? await stat(real) : link;
  if (!info.isFile()) throw new Error('not a regular file');
  if (info.size > cap) throw new Error(`larger than ${sizeText(cap)}`);
  return new Uint8Array(await readFile(real));
}

/** Loopback, private, link-local, CGNAT, multicast and unspecified addresses. */
export function privateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '');
  if (isIP(v) === 4) {
    const [a, b] = v.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  return v === '::' || v === '::1' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || /^ff/.test(v);
}

async function fetchImage(
  start: string,
  limits: typeof IMAGE_LIMITS,
  opts: MarkupImagesOptions,
): Promise<{ bytes: Uint8Array; name: string }> {
  const doFetch = opts.fetch ?? fetch;
  const resolve =
    opts.resolveHost ??
    (async (host: string) => (await lookup(host, { all: true })).map((a) => a.address));
  let url = start;
  for (let hop = 0; hop <= limits.redirects; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('not http(s)');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const addrs = isIP(host) ? [host] : await resolve(host);
    if (!addrs.length || addrs.some(privateAddress))
      throw new Error(`${host} is a local or private address`);
    const res = await doFetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(limits.timeoutMs),
      headers: { accept: 'image/*' },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > limits.perImage) throw new Error(`larger than ${sizeText(limits.perImage)}`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (res.body) {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += chunk.length;
        if (size > limits.perImage) throw new Error(`larger than ${sizeText(limits.perImage)}`);
        chunks.push(chunk);
      }
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.length;
    }
    const name = decodeURIComponent(u.pathname.split('/').pop() || '') || u.hostname;
    return { bytes, name: name.slice(0, 120) };
  }
  throw new Error(`more than ${limits.redirects} redirects`);
}

/** Pixel size from the image header (PNG, GIF, JPEG, WebP, SVG), for dry runs. */
export function imageSize(
  b: Uint8Array,
  type: string,
): { width: number; height: number } | undefined {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    if (type === 'image/png' && b.length >= 24)
      return { width: dv.getUint32(16), height: dv.getUint32(20) };
    if (type === 'image/gif' && b.length >= 10)
      return { width: dv.getUint16(6, true), height: dv.getUint16(8, true) };
    if (type === 'image/jpeg') {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) return undefined;
        const marker = b[i + 1]!;
        const len = dv.getUint16(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
          return { width: dv.getUint16(i + 7), height: dv.getUint16(i + 5) };
        i += 2 + len;
      }
      return undefined;
    }
    if (type === 'image/webp' && b.length >= 30) {
      const kind = String.fromCharCode(b[12]!, b[13]!, b[14]!, b[15]!);
      if (kind === 'VP8 ')
        return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff };
      if (kind === 'VP8L') {
        const bits = dv.getUint32(21, true);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (kind === 'VP8X')
        return {
          width: 1 + (b[24]! | (b[25]! << 8) | (b[26]! << 16)),
          height: 1 + (b[27]! | (b[28]! << 8) | (b[29]! << 16)),
        };
    }
    if (type === 'image/svg+xml') {
      const head = new TextDecoder().decode(b.subarray(0, 4096));
      const tag = /<svg\b[^>]*>/i.exec(head)?.[0] ?? '';
      const w = parseFloat(attr(tag, 'width') ?? '');
      const h = parseFloat(attr(tag, 'height') ?? '');
      if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h) };
      const vb = (attr(tag, 'viewBox') ?? '').split(/[\s,]+/).map(Number);
      if (vb.length === 4 && vb[2]! > 0 && vb[3]! > 0)
        return { width: Math.round(vb[2]!), height: Math.round(vb[3]!) };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
