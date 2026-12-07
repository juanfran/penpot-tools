/**
 * Sandbox for the measurement Chromium. The HTML it renders is written by an
 * LLM, so it is untrusted: it must not run scripts nor reach the network
 * (localhost, the LAN, cloud metadata endpoints...). Four layers, each one
 * enough on its own for the case it covers:
 *
 *   1. The browser context runs with JavaScript disabled. Playwright's
 *      `page.evaluate` still works (it goes through the DevTools protocol),
 *      but only promise-based waits resolve: timers and event listeners never
 *      fire, so the driver waits on `img.decode()` / `document.fonts.load()`.
 *   2. Every request goes through `isAllowedMeasureRequest`: `data:`/`blob:`,
 *      Google Fonts (CSS + font files) and the Penpot instance's fonts and
 *      media. Everything else is aborted and reported as a warning.
 *   3. `sanitizeMarkup` strips, before mounting, what could navigate the
 *      page or embed another document: `<script>`, `<iframe>`, `<object>`,
 *      `<embed>`, `<frame>`, `<meta http-equiv=refresh>`, `<link rel=import>`
 *      and `<base>`. `SANITIZE_DOM_SOURCE` then removes inline `on*=`
 *      handlers and `javascript:` URLs from the parsed DOM, plus anything the
 *      string pass missed.
 *   4. A CSP `<meta>` (`script-src 'none'`, no frames/objects/workers) is the
 *      first element of the mounted document.
 */

/** Content-Security-Policy injected as the first `<meta>` of the document. */
export const MEASURE_CSP = [
  "script-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export interface MeasureNetworkPolicy {
  /**
   * Penpot instance whose `/fonts/`, `/internal/gfonts/` and `/assets/` paths
   * may be fetched (fonts and uploaded media). Defaults to `PENPOT_BASE_URL`.
   * Its `/api/` and anything else stay blocked.
   */
  penpotBaseUrl?: string;
}

const PENPOT_ALLOWED_PATHS = ['/fonts/', '/internal/gfonts/', '/assets/'];

function resolvePenpotBase(policy: MeasureNetworkPolicy): URL | null {
  const raw = policy.penpotBaseUrl ?? process.env['PENPOT_BASE_URL'];
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * Whether the measurement page may load `rawUrl`. Only GET; only the font and
 * media sources a design can legitimately need.
 */
export function isAllowedMeasureRequest(
  rawUrl: string,
  method: string,
  policy: MeasureNetworkPolicy = {},
): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol === 'data:' || url.protocol === 'blob:') return true;
  if (method.toUpperCase() !== 'GET') return false;
  if (url.username || url.password) return false;

  if (url.protocol === 'https:') {
    if (url.host === 'fonts.gstatic.com') return true;
    if (url.host === 'fonts.googleapis.com' && /^\/css2?$/.test(url.pathname)) return true;
  }

  const penpot = resolvePenpotBase(policy);
  if (penpot && url.origin === penpot.origin) {
    const basePath = penpot.pathname.replace(/\/+$/, '');
    if (!url.pathname.startsWith(basePath)) return false;
    const rest = url.pathname.slice(basePath.length);
    if (rest.includes('..')) return false;
    return PENPOT_ALLOWED_PATHS.some((prefix) => rest.startsWith(prefix));
  }
  return false;
}

const MAX_BLOCKED_WARNINGS = 8;

function shortUrl(url: string): string {
  return url.length > 160 ? `${url.slice(0, 157)}...` : url;
}

/** One warning per blocked URL (deduplicated, capped). */
export function blockedRequestWarnings(blocked: readonly string[]): string[] {
  const unique = [...new Set(blocked)];
  if (unique.length === 0) return [];
  const warnings = unique
    .slice(0, MAX_BLOCKED_WARNINGS)
    .map(
      (url) =>
        `blocked request to ${shortUrl(url)} — the measurement sandbox only loads data:/blob: URLs, ` +
        `Google Fonts and the Penpot instance's fonts/media; the layout was measured without this resource. ` +
        `Images: use src="penpot-media:<id>" (write_markup uploads data:, file and http(s) images itself; upload_media uploads files).`,
    );
  if (unique.length > MAX_BLOCKED_WARNINGS) {
    warnings.push(`blocked ${unique.length - MAX_BLOCKED_WARNINGS} more request(s).`);
  }
  return warnings;
}

const EMBED_TAGS = 'iframe|object|embed|frame|frameset|applet|portal|fencedframe';

/** Elements removed before mounting, with the reason given to the LLM. */
const STRIP_RULES: Array<{ label: string; re: RegExp; reason: string }> = [
  {
    label: '<script>',
    re: /<script\b[\s\S]*?(?:<\/script\s*>|$)/gi,
    reason: 'scripts never run in the measurement sandbox and have no Penpot equivalent',
  },
  {
    label: '<iframe>/<object>/<embed>',
    re: new RegExp(
      `<(${EMBED_TAGS})\\b[^>]*>(?:[\\s\\S]*?<\\/\\1\\s*>)?|<\\/(?:${EMBED_TAGS})\\s*>`,
      'gi',
    ),
    reason: 'embedded documents cannot be measured nor represented in Penpot',
  },
  {
    label: '<meta http-equiv="refresh">',
    re: /<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi,
    reason: 'the measurement page never navigates',
  },
  {
    label: '<link rel="import">',
    re: /<link\b[^>]*\brel\s*=\s*["']?[^"'>]*\bimport\b[^>]*>/gi,
    reason: 'HTML imports are not supported',
  },
  {
    label: '<base>',
    re: /<base\b[^>]*>/gi,
    reason: 'relative URLs are not rewritten',
  },
];

export interface SanitizeResult {
  html: string;
  warnings: string[];
}

/** String-level pass run before the markup is mounted. */
export function sanitizeMarkup(html: string): SanitizeResult {
  let out = html;
  const counts = new Map<(typeof STRIP_RULES)[number], number>();
  // Repeat until stable: removing `<script></script>` from
  // `<scr<script></script>ipt>` would otherwise splice a new `<script>`.
  for (let pass = 0; pass < 10; pass++) {
    let changed = false;
    for (const rule of STRIP_RULES) {
      out = out.replace(rule.re, () => {
        changed = true;
        counts.set(rule, (counts.get(rule) ?? 0) + 1);
        return '';
      });
    }
    if (!changed) break;
  }
  const warnings = STRIP_RULES.filter((rule) => counts.has(rule)).map(
    (rule) => `Removed ${counts.get(rule)} ${rule.label} element(s): ${rule.reason}.`,
  );
  return { html: out, warnings };
}

/**
 * In-page DOM pass (string-injected, self-contained like `WALKER_SOURCE`).
 * Returns warnings for what it removed.
 */
export const SANITIZE_DOM_SOURCE = `
(() => {
  const warnings = [];
  const root = document.getElementById('penpot-inner') || document.body;
  const killSel = 'script, iframe, object, embed, frame, frameset, applet, portal, fencedframe, base, meta[http-equiv], link[rel~="import" i]';
  const killed = document.querySelectorAll(killSel);
  const killedInBody = Array.from(killed).filter((el) => root.contains(el));
  for (const el of killedInBody) el.remove();
  if (killedInBody.length) {
    warnings.push('Removed ' + killedInBody.length + ' script/embedded/meta element(s) left after parsing.');
  }
  const URL_ATTRS = ['href', 'src', 'action', 'formaction', 'xlink:href', 'srcdoc', 'data', 'poster', 'background', 'ping'];
  let handlerEls = 0;
  const handlerNames = new Set();
  let jsUrls = 0;
  for (const el of Array.from(root.querySelectorAll('*'))) {
    let hadHandler = false;
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        hadHandler = true;
        handlerNames.add(name);
        continue;
      }
      if (URL_ATTRS.indexOf(name) !== -1) {
        const v = attr.value.replace(/[\\u0000-\\u0020]/g, '').toLowerCase();
        if (name === 'srcdoc' || v.startsWith('javascript:') || v.startsWith('vbscript:')) {
          el.removeAttribute(attr.name);
          jsUrls++;
        }
      }
    }
    if (hadHandler) handlerEls++;
  }
  if (handlerEls) {
    warnings.push('Removed inline event handler(s) (' + Array.from(handlerNames).sort().join(', ') + ') on ' + handlerEls + ' element(s): scripts never run and Penpot has no event handlers.');
  }
  if (jsUrls) {
    warnings.push('Removed ' + jsUrls + ' javascript: URL(s).');
  }
  return warnings;
})()
`;
