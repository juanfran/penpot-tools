/**
 * Images in one step (`write_markup`): every `<img src>` and `background` /
 * `background-image` url() of the markup that is a `data:` URL, an absolute
 * path / `file://` URL or an `http(s)` URL is read (files and the network in
 * Node, never in the measuring sandbox), checked from its bytes, uploaded to
 * the file like `upload_media` and rewritten to `penpot-media:<id>`. Only
 * what a rendered element draws in Chromium (at the write's viewport width)
 * is read, and only what the write's layers use is uploaded.
 *
 * Limits: per image 30 MB (`upload_media`'s), 60 MB in all, 40 images per
 * call. http(s): only public addresses (`blockedAddress`), checked on the
 * address each connection is made to (the DNS answer is validated in the
 * socket's own lookup, so a name cannot resolve one way when checked and
 * another when fetched), on every redirect hop; 15 s each (60 s for all the
 * fetches of a call), at most 3 redirects.
 * Files: only the paths the markup names, regular files (a symlink is
 * followed only to one), never under /proc, /sys or /dev, read with a bounded
 * loop (never trusting the size the file system reports). The same bytes are
 * uploaded once per call and once per file in this process, and only when
 * the write is sent (placeholder ids until `commit`), after every
 * image was decoded (`image-decode.ts`; a raster over 50 megapixels by its
 * header is refused before); a source that cannot be used is one
 * warning and leaves the markup.
 */
import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { lstat, open, realpath } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { basename, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHtml, parseStyle, type MElement, type MNode } from '@penpot-tools/markup';
import { sniffImageType } from '@penpot-tools/penpot-edit';
import { decodeImages, drawnMarkers, type DecodeResult } from './image-decode.ts';

export const IMAGE_LIMITS = {
  perImage: 30 * 1024 * 1024,
  total: 60 * 1024 * 1024,
  count: 40,
  timeoutMs: 15_000,
  /** All the http(s) fetches of one call together. */
  callTimeoutMs: 60_000,
  /** Pixels of one raster image, by its header, before it is decoded (a decoded 20000×20000 PNG takes ~2 GB). */
  maxPixels: 50_000_000,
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
  /**
   * Uploads the bytes, when the write calls `commit`: until then new images
   * have made-up ids (sized from their pixels). Absent: a dry run (ids are
   * made up, nothing is uploaded).
   */
  upload?: (bytes: Uint8Array, name: string, type: string) => Promise<UploadedImage>;
  /** Hash → media already uploaded to this file (reused, filled with new uploads). */
  known?: Map<string, UploadedImage>;
  /**
   * The viewport width the write lays the markup out in (its media queries
   * resolve against it; default 1440, a page import's).
   */
  viewport?: number;
  /** Decodes the images before any upload (default: Chromium, `image-decode.ts`). */
  decode?: (images: ReadonlyArray<{ bytes: Uint8Array; type: string }>) => Promise<DecodeResult[]>;
  /** Test hooks: name resolution, and which addresses are refused. */
  resolveHost?: (host: string) => Promise<string[]>;
  blocked?: (ip: string) => boolean;
  limits?: Partial<typeof IMAGE_LIMITS>;
}

export interface MarkupImagesResult {
  markup: string;
  /** Media of the rewritten sources (id → size / type), for the builder. */
  media: Record<string, UploadedImage>;
  /** One per source that could not be used, naming its element. */
  failures: string[];
  /**
   * With `upload`: uploads the new images (`uploaded 2 images (…)`), made-up
   * id → real id. Absent when no source could be used.
   */
  commit?: () => Promise<{ ids: Record<string, string>; summary: string }>;
  /** Without `upload`: `dry run: would upload …`, or nothing. */
  dryRunSummary: () => string | undefined;
  /**
   * The media ids the write's layers use, once planned: `commit` uploads
   * only those and the summaries count only those (a responsive background
   * the layout did not take is read, never uploaded).
   */
  only: (ids: ReadonlySet<string>) => void;
}

interface Source {
  url: string;
  /** Where it appears: `<img alt="Logo">`, `<div class="hero"> style`, `.hero { url() }`. */
  label: string;
  /** Named by an element itself (img src, style attribute): its label wins. */
  direct: boolean;
  /** Some `<img src>` uses it (else only `background` url()s). */
  img?: boolean;
}

/**
 * Elements whose content is text, never layers: RCDATA / raw text
 * (textarea, title, xmp, plaintext, iframe, noembed, noframes), what the
 * walker does not draw (noscript, script, template). An `<img>` written in
 * them is text: not read, never rewritten.
 */
const TEXT_CONTENT = new Set([
  'textarea',
  'title',
  'xmp',
  'plaintext',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'script',
  'template',
]);
/** Of those, the ones that are no layer at all (their own attributes are not read either). */
const NOT_DRAWN = new Set(['noscript', 'script', 'template', 'title']);

/** A path, or a URL with a scheme (other schemes than data:, file and http(s) fail, one warning). */
const SOURCE_RE = /^([a-z][a-z0-9+.-]*:|\/)/i;

/** The properties whose url() is an image the importer draws. */
const IMAGE_PROPS = new Set(['background', 'background-image']);

/**
 * The sources of the markup the importer can upload, by URL, first label
 * kept. Read from the parsed markup: `<img src>` and the url() of
 * `background` / `background-image` (style attributes and `<style>` rules,
 * also inside `@media` / `@supports`). Comments, other attributes, other
 * properties (mask-image, …) and other at-rules (`@font-face`, `@import`)
 * are never read.
 */
export function imageSources(markup: string): Source[] {
  const out = new Map<string, Source>();
  const add = (raw: string, label: string, rule?: boolean, img?: boolean) => {
    const url = raw.trim();
    if (!url || /^penpot-media:/i.test(url) || !SOURCE_RE.test(url) || url.startsWith('//')) return;
    let s = out.get(url);
    if (!s) out.set(url, (s = { url, label, direct: false }));
    if (img) s.img = true;
    if (!rule && !s.direct) {
      // an element's own use names it better than a rule
      s.direct = true;
      s.label = label;
    }
  };
  // the parser unwraps <html>/<body>: read them as plain elements
  const { nodes } = parseHtml(markup.replace(/<(\/?)(html|body)(?=[\s>/])/gi, '<$1div'));
  const visit = (list: readonly MNode[]) => {
    for (const n of list) {
      if (n.type !== 'element') continue;
      const tag = n.tag.toLowerCase();
      if (tag === 'style') {
        const css = n.children.map((c) => (c.type === 'text' ? c.text : '')).join('');
        for (const { selector, body } of styleRules(css))
          for (const u of imageUrls(body)) add(u, `${selector.slice(0, 60)} { url() }`, true);
        continue;
      }
      if (NOT_DRAWN.has(tag)) continue;
      if (tag === 'img') {
        const src = n.attrs.get('src');
        if (src !== undefined) add(src, elementLabel(n), false, true);
      }
      const style = n.attrs.get('style');
      if (style) for (const u of imageUrls(style)) add(u, `${elementLabel(n)} style`);
      if (!TEXT_CONTENT.has(tag)) visit(n.children);
    }
  };
  visit(nodes);
  return [...out.values()];
}

const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi;

/** The url()s of `background` / `background-image` in a declaration list. */
function imageUrls(decls: string): string[] {
  const out: string[] = [];
  for (const [prop, value] of parseStyle(decls))
    if (IMAGE_PROPS.has(prop))
      for (const m of value.matchAll(URL_RE)) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  return out;
}

/** The style rules of a stylesheet: into `@media` / `@supports` / `@layer` / `@container`, other at-rules skipped. */
function styleRules(css: string): { selector: string; body: string }[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { selector: string; body: string }[] = [];
  let i = 0;
  while (i < text.length) {
    const brace = text.indexOf('{', i);
    const semi = text.indexOf(';', i);
    // `@import url(…);`, `@charset …;`: a statement without a block
    if (semi !== -1 && (brace === -1 || semi < brace)) {
      i = semi + 1;
      continue;
    }
    if (brace === -1) break;
    let depth = 1;
    let j = brace + 1;
    let quote = '';
    for (; j < text.length && depth; j++) {
      const ch = text[j]!;
      if (quote) {
        if (ch === quote && text[j - 1] !== '\\') quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    const prelude = text.slice(i, brace).trim();
    const body = text.slice(brace + 1, depth ? j : j - 1);
    if (/^@(media|supports|layer|container)\b/i.test(prelude)) out.push(...styleRules(body));
    else if (!prelude.startsWith('@')) out.push({ selector: prelude, body });
    i = j;
  }
  return out;
}

/** `<img data-name="Logo">`, `<img alt="Team photo">`, `<div class="hero">`. */
function elementLabel(el: MElement): string {
  const name = el.tag.toLowerCase();
  for (const a of ['data-name', 'alt', 'id', 'class']) {
    const v = el.attrs.get(a);
    if (v) return `<${name} ${a}="${v.slice(0, 40)}">`;
  }
  return `<${name}>`;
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

/** A write with images to upload on a client that cannot (`upload_media` too). */
export const CANNOT_UPLOAD = 'this client cannot upload media.';

/** What a source whose bytes are no image fails with (`upload_media` too). */
export const NOT_AN_IMAGE = 'not a PNG, JPEG, GIF, WebP or SVG image (checked its bytes)';

const sizeText = (n: number) =>
  n >= 1024 * 1024
    ? `${Math.round(n / 1024 / 1024)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;

const shortUrl = (u: string) =>
  u.startsWith('data:') ? `${u.slice(0, 30)}…` : u.length > 100 ? `${u.slice(0, 97)}…` : u;

/**
 * The sources a layer can use: those a rendered element draws in Chromium
 * (`image-decode.ts` `drawnMarkers`: computed styles, so `display:none`,
 * overridden declarations and media that do not apply count for nothing),
 * laid out at the viewport width the write measures in. The write then
 * uploads only what its layers use (`only`).
 */
async function usedSources(
  markup: string,
  sources: Source[],
  opts: MarkupImagesOptions,
): Promise<Source[]> {
  if (!sources.length) return sources;
  const index = new Map(sources.map((s, i) => [s.url, i]));
  const marked = rewrite(markup, (url) => {
    const i = index.get(url);
    return i === undefined ? undefined : `https://penpot-tools.invalid/img/${i}`;
  });
  const drawn = await drawnMarkers(marked, opts.viewport ?? 1440);
  return sources.filter((_, i) => drawn.has(i));
}

/** Reads every source, uploads it (or not, in a dry run) and rewrites the markup. */
export async function uploadMarkupImages(
  markup: string,
  opts: MarkupImagesOptions,
): Promise<MarkupImagesResult> {
  const limits = { ...IMAGE_LIMITS, ...opts.limits };
  const callSignal = AbortSignal.timeout(limits.callTimeoutMs);
  const sources = await usedSources(markup, imageSources(markup), opts);
  const failures: string[] = [];
  const media: Record<string, UploadedImage> = {};
  const failed: string[] = [];
  if (!sources.length)
    return { markup, media, failures, only: () => {}, dryRunSummary: () => undefined };
  const byUrl = new Map<string, UploadedImage>();
  const byHash = new Map<string, UploadedImage>();
  const pending: Array<{ m: UploadedImage; bytes: Uint8Array; hash: string; label: string }> = [];
  const fail = (s: Source, why: string) => {
    failed.push(s.url);
    failures.push(
      `${s.label}: image "${shortUrl(s.url)}" not uploaded (${why}); ${
        s.img
          ? 'it stays out of the design (an empty box)'
          : 'that background layer is dropped (the layer keeps its other background layers and colour, if any)'
      }. Fix the source or upload it with upload_media and use ${s.img ? 'src="penpot-media:<id>"' : 'url(penpot-media:<id>)'}`,
    );
  };
  // 1. read every source and check its type from the bytes
  const read: Array<{ s: Source; bytes: Uint8Array; name: string; type: string }> = [];
  let total = 0;
  for (const [i, s] of sources.entries()) {
    try {
      if (i >= limits.count) throw new Error(`more than ${limits.count} images in one call`);
      const { bytes, name } = await readSource(s.url, limits, opts, callSignal);
      total += bytes.length;
      if (total > limits.total)
        throw new Error(`the images add up to more than ${sizeText(limits.total)}`);
      const type = sniffImageType(bytes);
      if (!type) throw new Error(NOT_AN_IMAGE);
      const head = type === 'image/svg+xml' ? undefined : imageSize(bytes, type);
      if (head && head.width * head.height > limits.maxPixels)
        throw new Error(
          `${head.width}×${head.height} is more than ${limits.maxPixels / 1_000_000} megapixels`,
        );
      read.push({ s, bytes, name, type });
    } catch (err) {
      fail(s, (err as Error).message);
    }
  }
  // 2. decode them all before anything is uploaded: a bad one is refused
  // here (warning, empty box), not by Penpot half way through the write
  const decoded = await (opts.decode ?? decodeImages)(read);
  // 3. made-up ids for the new ones (`commit` uploads them)
  /** Each media once: whether it was already in the file, its size (for `only`). */
  const counted = new Map<string, { reused: boolean; bytes: number }>();
  for (const [k, { s, bytes, name, type }] of read.entries()) {
    const d = decoded[k];
    if (!d || 'error' in d) {
      fail(s, 'not a valid image: the browser cannot decode it');
      continue;
    }
    try {
      const hash = createHash('sha256').update(bytes).digest('hex');
      let m = byHash.get(hash) ?? opts.known?.get(hash);
      const size =
        d.width > 0 && d.height > 0
          ? { width: d.width, height: d.height }
          : (imageSize(bytes, type) ?? { width: 100, height: 100 });
      if (m) {
        if (!counted.has(m.id)) counted.set(m.id, { reused: true, bytes: 0 });
      } else {
        m = { id: randomUUID(), name, mtype: type, ...size };
        pending.push({ m, bytes, hash, label: s.label });
      }
      if (!counted.has(m.id)) counted.set(m.id, { reused: false, bytes: bytes.length });
      byHash.set(hash, m);
      byUrl.set(s.url, m);
      media[m.id] = m;
    } catch (err) {
      fail(s, (err as Error).message);
    }
  }
  const dropped = new Set(failed);
  const out = rewrite(markup, (url) => {
    const m = byUrl.get(url);
    return m ? `penpot-media:${m.id}` : dropped.has(url) ? null : undefined;
  });
  let keep: ReadonlySet<string> | undefined;
  const kept = (id: string) => !keep || keep.has(id);
  const line = (verb: string, up: number, bytes: number, again: number) =>
    `${verb} ${up} image${up === 1 ? '' : 's'}${again ? ` (+${again} already uploaded)` : ''}, ${Math.round(bytes / 1024)} KB → src="penpot-media:<id>"`;
  const dryRunSummary = () => {
    if (opts.upload) return undefined;
    const use = [...counted].filter(([id]) => kept(id)).map(([, c]) => c);
    const up = use.filter((c) => !c.reused);
    return up.length || use.length > up.length
      ? line(
          'dry run: would upload',
          up.length,
          up.reduce((n, c) => n + c.bytes, 0),
          use.length - up.length,
        )
      : undefined;
  };
  const upload = opts.upload;
  let committed: Promise<{ ids: Record<string, string>; summary: string }> | undefined;
  const commit = () =>
    (committed ??= (async () => {
      const ids: Record<string, string> = {};
      const uploadedLabels: string[] = [];
      let bytes = 0;
      const again = [...counted].filter(([id, c]) => c.reused && kept(id)).length;
      const sent = pending.filter((p) => kept(p.m.id));
      for (const p of sent) {
        let real: UploadedImage;
        try {
          real = await upload!(p.bytes, p.m.name, p.m.mtype);
        } catch (err) {
          // Penpot has no call that deletes a media object: say what is
          // left (its file cleanup purges media no layer uses)
          const msg = (err as Error).message;
          const why = /\(HTTP \d+ ([\w-]+)\)/.exec(msg)?.[1] ?? msg.split(':')[0];
          throw new Error(
            `Penpot refused the image of ${p.label} (${why}). Nothing was written` +
              (uploadedLabels.length
                ? `; ${unusedUploads(uploadedLabels.length, 'this call uploaded', `(${uploadedLabels.join('; ')})`)} (${unusedUploadsTail(uploadedLabels.length)})`
                : ''),
          );
        }
        opts.known?.set(p.hash, real);
        ids[p.m.id] = real.id;
        uploadedLabels.push(`${p.label}, media ${real.id}`);
        bytes += p.bytes.length;
      }
      return { ids, summary: line('uploaded', sent.length, bytes, again) };
    })());
  return {
    markup: out,
    media,
    failures,
    only: (ids) => {
      keep = ids;
    },
    dryRunSummary,
    ...(upload && counted.size ? { commit } : {}),
  };
}

/** `2 images <what> <which> are unused`: media a refused write leaves in the file. */
export const unusedUploads = (n: number, what: string, which: string) =>
  `${n} image${n === 1 ? '' : 's'} ${what} ${which} ${n === 1 ? 'is' : 'are'} unused`;

/** Why unused media are no harm (Penpot has no call that deletes one). */
export const unusedUploadsTail = (n: number) =>
  `Penpot's file cleanup removes unused media; a retry reuses ${n === 1 ? 'it' : 'them'}`;

/** `<img …>` with quoted attribute values that may hold `>`. */
const IMG_TAG_RE = /<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;

/**
 * Every occurrence of a source URL (img src or url()) → what `swap` gives:
 * a new URL (`penpot-media:<id>`), `null` to take it out of the markup
 * (`<img>` without src, url() → none: a source that could not be used, so
 * its one warning is not said again by the sandbox and the builder), or
 * undefined to leave it.
 */
function rewrite(markup: string, swap: (url: string) => string | null | undefined): string {
  // text content (a textarea's value, a title, a comment) is never rewritten:
  // only the opening tag of such an element is
  let out = '';
  let last = 0;
  for (const m of markup.matchAll(TEXT_REGION_RE)) {
    out += rewriteMarkup(markup.slice(last, m.index), swap);
    const open = m[1] ?? '';
    out += rewriteMarkup(open, swap) + m[0].slice(open.length);
    last = m.index + m[0].length;
  }
  return out + rewriteMarkup(markup.slice(last), swap);
}

/** An element whose content is text (group 1: its opening tag), `<plaintext>` to the end, a comment. */
const TEXT_REGION_RE = new RegExp(
  `(<(${[...TEXT_CONTENT].filter((t) => t !== 'plaintext').join('|')})\\b(?:[^>"']|"[^"]*"|'[^']*')*>)[\\s\\S]*?<\\/\\2\\s*>` +
    `|(<plaintext\\b(?:[^>"']|"[^"]*"|'[^']*')*>)[\\s\\S]*$|<!--[\\s\\S]*?-->`,
  'gi',
);

function rewriteMarkup(markup: string, to: (url: string) => string | null | undefined): string {
  const swap = (raw: string) => to(decodeAttr(raw.trim()));
  let out = markup.replace(IMG_TAG_RE, (tag) =>
    tag.replace(
      /(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
      (all, pre: string, a?: string, b?: string, c?: string) => {
        const id = swap(a ?? b ?? c ?? '');
        return id ? `${pre}"${id}"` : id === null ? '' : all;
      },
    ),
  );
  out = out.replace(
    /url\(\s*(?:(&quot;|"|')([\s\S]*?)\1|([^)\s]*))\s*\)/gi,
    (all, _q: string, quoted?: string, bare?: string) => {
      const id = swap(quoted ?? bare ?? '');
      return id ? `url(${id})` : id === null ? 'none' : all;
    },
  );
  return out;
}

async function readSource(
  url: string,
  limits: typeof IMAGE_LIMITS,
  opts: MarkupImagesOptions,
  callSignal: AbortSignal,
): Promise<{ bytes: Uint8Array; name: string }> {
  if (/^data:/i.test(url)) return { bytes: dataUrlBytes(url, limits.perImage), name: 'image' };
  if (/^https?:/i.test(url)) return fetchImage(url, limits, opts, callSignal);
  if (!/^file:/i.test(url) && /^[a-z][a-z0-9+.-]*:/i.test(url))
    throw new Error('not a data:, file or http(s) source');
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

/** Kernel file systems: their files report size 0 and can be endless or huge. */
const SYSTEM_DIRS = ['/proc', '/sys', '/dev'];

/**
 * A regular file (through symlinks only to one), at most `cap` bytes, never
 * under /proc, /sys or /dev. Read with a loop that stops after `cap + 1`
 * bytes: the reported size is not trusted (procfs reports 0).
 */
export async function readImageFile(path: string, cap: number): Promise<Uint8Array> {
  const real = await realpath(path);
  if (SYSTEM_DIRS.some((d) => real === d || real.startsWith(`${d}/`)))
    throw new Error(`a system file (${real.split('/', 2).join('/')}), not an image`);
  // lstat on the resolved path: a FIFO or device is refused before open() can block on it
  if (!(await lstat(real)).isFile()) throw new Error('not a regular file');
  const fh = await open(real, 'r');
  try {
    if (!(await fh.stat()).isFile()) throw new Error('not a regular file');
    const buf = Buffer.alloc(Math.min(cap + 1, 1024 * 1024));
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > cap) throw new Error(`larger than ${sizeText(cap)}`);
      chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
    }
    return new Uint8Array(Buffer.concat(chunks, size));
  } finally {
    await fh.close();
  }
}

/**
 * Addresses an image is never fetched from: unspecified, loopback, private,
 * CGNAT, link-local, benchmarking, reserved and multicast IPv4; and IPv6
 * unspecified, loopback, unique-local, link-local / site-local, multicast,
 * the IPv4-mapped (`::ffff:0:0/96`) and -compatible (`::/96`) ranges and
 * NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`) and Teredo
 * (`2001::/32`), which all reach IPv4 hosts
 * (`[::ffff:7f00:1]` is 127.0.0.1).
 */
const [BLOCKED_V4, BLOCKED_V6] = (() => {
  // one list per family: a BlockList also matches IPv4 against IPv6 rules
  const v4 = new BlockList();
  const v6 = new BlockList();
  for (const [net, bits] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const)
    v4.addSubnet(net, bits, 'ipv4');
  for (const [net, bits] of [
    ['::', 96],
    ['::ffff:0:0', 96],
    // IPv4-translated (SIIT, RFC 2765): ::ffff:0:7f00:1 is 127.0.0.1
    ['::ffff:0:0:0', 96],
    ['64:ff9b::', 96],
    ['64:ff9b:1::', 48],
    // 6to4 and Teredo embed an IPv4 address (2002:7f00:1:: is 127.0.0.1): blocked outright
    ['2002::', 16],
    ['2001::', 32],
    ['100::', 64],
    ['fc00::', 7],
    ['fe80::', 10],
    ['fec0::', 10],
    ['ff00::', 8],
  ] as const)
    v6.addSubnet(net, bits, 'ipv6');
  return [v4, v6];
})();

/** True for an address images are not fetched from (anything but a public unicast address). */
export function blockedAddress(ip: string): boolean {
  const v = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const family = isIP(v);
  if (family === 4) return BLOCKED_V4.check(v, 'ipv4');
  // the mapped / compatible / NAT64 ranges hold every IPv4 spelling (`::ffff:7f00:1`)
  if (family === 6) return BLOCKED_V6.check(v, 'ipv6');
  return true;
}

class BlockedError extends Error {}

/** The address the socket connects to, resolved and checked in one step. */
function guardedLookup(
  resolve: (host: string) => Promise<{ address: string; family: number }[]>,
  blocked: (ip: string) => boolean,
): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (addrs) => {
        const bad = addrs.find((a) => blocked(a.address));
        if (!addrs.length || bad) {
          callback(
            new BlockedError(
              `${hostname}${bad ? ` resolves to ${bad.address},` : ''} a local or private address`,
            ),
            '',
          );
          return;
        }
        if (options.all) (callback as (e: null, a: typeof addrs) => void)(null, addrs);
        else callback(null, addrs[0]!.address, addrs[0]!.family);
      },
      (err: Error) => callback(err as NodeJS.ErrnoException, ''),
    );
  };
}

/** One GET; the connection goes only to addresses `lookup` let through. */
function get(
  url: URL,
  lookupFn: LookupFunction,
  signal: AbortSignal,
  accept: string,
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: 'GET',
      headers: { accept, 'accept-encoding': 'identity', 'user-agent': 'penpot-tools' },
      lookup: lookupFn,
      // a fresh socket per request: never one validated for another host
      agent: false,
      signal,
    });
    req.on('response', resolve);
    req.on('error', reject);
    req.end();
  });
}

/**
 * One http(s) download under the image rules (public addresses only, size
 * cap, timeouts, redirects re-checked), for other files than images.
 */
export function fetchPublic(
  url: string,
  opts: Pick<MarkupImagesOptions, 'blocked' | 'resolveHost'> & { accept: string; cap: number },
): Promise<{ bytes: Uint8Array; name: string }> {
  return fetchImage(
    url,
    { ...IMAGE_LIMITS, perImage: opts.cap },
    { blocked: opts.blocked, resolveHost: opts.resolveHost } as MarkupImagesOptions,
    AbortSignal.timeout(IMAGE_LIMITS.callTimeoutMs),
    opts.accept,
  );
}

async function fetchImage(
  start: string,
  limits: typeof IMAGE_LIMITS,
  opts: MarkupImagesOptions,
  callSignal: AbortSignal,
  accept = 'image/*',
): Promise<{ bytes: Uint8Array; name: string }> {
  const blocked = opts.blocked ?? blockedAddress;
  const resolve = opts.resolveHost
    ? async (host: string) =>
        (await opts.resolveHost!(host)).map((address) => ({ address, family: isIP(address) }))
    : (host: string) => lookup(host, { all: true, verbatim: true });
  const lookupFn = guardedLookup(resolve, blocked);
  const own = AbortSignal.timeout(limits.timeoutMs);
  const signal = AbortSignal.any([own, callSignal]);
  /** Why a fetch was aborted, in words (`waiting`: for the answer, else the body). */
  const late = (waiting: boolean) =>
    callSignal.aborted
      ? new Error(`the images of this call took more than ${limits.callTimeoutMs / 1000} s`)
      : new Error(`${waiting ? 'no answer' : 'not received'} within ${limits.timeoutMs / 1000} s`);
  if (callSignal.aborted) throw late(true);
  let url = start;
  for (let hop = 0; hop <= limits.redirects; hop++) {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('not http(s)');
    // an address literal is connected to without a lookup: checked here
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && blocked(host)) throw new Error(`${host} is a local or private address`);
    let res: IncomingMessage;
    try {
      res = await get(u, lookupFn, signal, accept);
    } catch (err) {
      if (err instanceof BlockedError) throw err;
      if (signal.aborted) throw late(true);
      throw new Error(`could not fetch it: ${(err as Error).message}`);
    }
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      url = new URL(res.headers.location, url).toString();
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new Error(`HTTP ${status}`);
    }
    const declared = Number(res.headers['content-length'] ?? '0');
    if (declared > limits.perImage) {
      res.destroy();
      throw new Error(`larger than ${sizeText(limits.perImage)}`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of res as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > limits.perImage) {
          res.destroy();
          throw new Error(`larger than ${sizeText(limits.perImage)}`);
        }
        chunks.push(chunk);
      }
    } catch (err) {
      if (signal.aborted) throw late(false);
      throw err;
    }
    const name = decodeURIComponent(u.pathname.split('/').pop() || '') || u.hostname;
    return { bytes: new Uint8Array(Buffer.concat(chunks, size)), name: name.slice(0, 120) };
  }
  throw new Error(`more than ${limits.redirects} redirects`);
}

/**
 * Pixel size from the image header (PNG, GIF, JPEG, WebP, SVG): the pixel
 * cap before decoding, and the size when the decoder reports none.
 */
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
