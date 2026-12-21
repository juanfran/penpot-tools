/**
 * get_page_tokens' CSS: the `:root` block of the tokens a page applies, at
 * the values Penpot resolves them to (every type: colour, radius, spacing,
 * sizing, typography…), and the `format` exports of the active theme's
 * tokens plus the library colours and typographies:
 * - `css`: `:root { --<token>: value }`, library colours as
 *   `--color-<name>`, typographies as `.typo-<name>` classes;
 * - `tailwind`: a Tailwind v4 `@theme` block (namespaced: `--color-*`,
 *   `--spacing-*`, `--radius-*`, `--text-*`…), aliases under the names
 *   get_html's code uses, typographies as `@utility typo-<name>`;
 * - `dtcg`: the token library as Penpot exports it (`tokens import-dtcg`
 *   reads it back).
 * Var names are get_html's (`cssVarIdent`: dots to dashes, `$` escaped),
 * library names its code export's (`color-<slug>`, `typo-<slug>`).
 */
import { joinPath, slug } from '@penpot-tools/converter/shape-code';
import { cssVarIdent } from '@penpot-tools/converter/tokens';
import {
  effectiveStatus,
  effectiveTokensLib,
  getTokensStatus,
  resolveTokens,
  tokenSourceLabel,
  tokensLibToDtcg,
  tokensSourceId,
  type ReplicaFile,
  type ResolvedToken,
} from '@penpot-tools/penpot-edit';

export type TokenExportFormat = 'css' | 'tailwind' | 'dtcg';

type Rec = Record<string, unknown>;

const PX = new Set([
  'spacing',
  'sizing',
  'dimensions',
  'border-radius',
  'stroke-width',
  'font-size',
  'letter-spacing',
]);

const num = (n: number) => String(Math.round(n * 1000) / 1000);
const family = (f: string) => (/^[\w-]+$/.test(f) ? f : JSON.stringify(f));

/** A resolved token as one CSS value, or undefined (composite typography, booleans, errors). */
export function tokenCss(t: Pick<ResolvedToken, 'type' | 'resolved'>): string | undefined {
  const v = t.resolved;
  if (v === undefined || v === null) return undefined;
  let css: string | undefined;
  if (typeof v === 'number') {
    css = PX.has(t.type) ? `${num(v)}px` : t.type === 'rotation' ? `${num(v)}deg` : num(v);
  } else if (typeof v === 'string') {
    if (t.type === 'boolean') return undefined;
    css = t.type === 'font-weight' ? v.split(/\s+/)[0] : v;
    if (/^-?\d+(\.\d+)?$/.test(css!) && PX.has(t.type)) css = `${css}px`;
  } else if (Array.isArray(v)) {
    if (t.type === 'font-family') css = (v as string[]).map(family).join(', ');
    else if (t.type === 'shadow')
      css = (v as unknown as Rec[])
        .map(
          (s) =>
            `${s['inset'] ? 'inset ' : ''}${num(Number(s['offsetX']))}px ${num(Number(s['offsetY']))}px ${num(Number(s['blur']))}px ${num(Number(s['spread']))}px ${String(s['color'])}`,
        )
        .join(', ');
  }
  return css === undefined || /[;{}]/.test(css) ? undefined : css;
}

/** Declarations of a typography (resolved token or library typography), CSS names. */
function typographyDecls(t: Rec): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const fam = Array.isArray(t['fontFamily']) ? (t['fontFamily'] as string[])[0] : t['fontFamily'];
  if (typeof fam === 'string' && fam) out.push(['font-family', family(fam)]);
  const size = Number(t['fontSize']);
  if (Number.isFinite(size) && t['fontSize'] !== undefined && t['fontSize'] !== '')
    out.push(['font-size', `${num(size)}px`]);
  const [weight, style] = String(t['fontWeight'] ?? '').split(/\s+/);
  if (weight) out.push(['font-weight', weight]);
  const italic = style === 'italic' || t['fontStyle'] === 'italic';
  if (italic) out.push(['font-style', 'italic']);
  const lh = Number(t['lineHeight']);
  if (t['lineHeight'] !== undefined && t['lineHeight'] !== '' && Number.isFinite(lh))
    out.push(['line-height', num(lh)]);
  const ls = Number(t['letterSpacing']);
  if (t['letterSpacing'] !== undefined && t['letterSpacing'] !== '' && Number.isFinite(ls) && ls)
    out.push(['letter-spacing', `${num(ls)}px`]);
  const tc = (t['textCase'] ?? t['textTransform']) as string | undefined;
  if (tc && tc !== 'none') out.push(['text-transform', tc]);
  const td = t['textDecoration'] as string | undefined;
  if (td && td !== 'none') out.push(['text-decoration', td]);
  return out;
}

/** Tokens in scope for applying (active sets, later sets win), resolved; none when unresolvable. */
function resolved(
  file: ReplicaFile,
  scope: 'active' | 'all' = 'active',
): Map<string, ResolvedToken> {
  try {
    return resolveTokens(file, { scope });
  } catch {
    return new Map();
  }
}

/**
 * `:root` for the tokens `names` (those a page applies) at their resolved
 * values; a token the active sets do not resolve falls back to an inactive
 * set's value, then to the value the layers store (`stored`), else a
 * comment. Typography tokens are listed as the class get_html uses.
 */
export function pageTokensCss(
  file: ReplicaFile,
  names: Iterable<string>,
  stored: ReadonlyMap<string, string> = new Map(),
): string {
  const active = resolved(file);
  const all = resolved(file, 'all');
  const lines: string[] = [];
  const classes: string[] = [];
  for (const name of [...new Set(names)].sort()) {
    const t = active.get(name) ?? all.get(name);
    const ident = cssVarIdent(name);
    if (t?.type === 'typography') {
      classes.push(`typo-${slug(name)}`);
      continue;
    }
    const v = t ? tokenCss(t) : undefined;
    const fb = stored.get(name);
    if (v !== undefined)
      lines.push(`  --${ident}: ${v};${active.has(name) ? '' : ' /* not in an active set */'}`);
    else if (fb !== undefined)
      lines.push(
        `  --${ident}: ${fb}; /* the value the layers store: the token does not resolve */`,
      );
    else
      lines.push(
        `  /* --${ident}: ${t ? (t.errors[0] ?? 'no CSS value') : 'not in the token library'} */`,
      );
  }
  const root = lines.length ? `:root {\n${lines.join('\n')}\n}` : '';
  return classes.length
    ? `${root}${root ? '\n' : ''}/* typography tokens: ${classes.join(', ')} (format:"css" defines them) */`
    : root;
}

interface Entry {
  /** CSS custom property name (no `--`). */
  ident: string;
  type: string;
  value: string;
}

function uniq(base: string, taken: Set<string>): string {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  taken.add(name);
  return name;
}

/** What the exports hold: tokens of the active sets, library colours and typographies. */
function collect(file: ReplicaFile) {
  const tokens: Entry[] = [];
  const typos: Array<{ cls: string; decls: Array<[string, string]>; from: string }> = [];
  const skipped: string[] = [];
  const taken = new Set<string>();
  const classes = new Set<string>();
  for (const t of resolved(file).values()) {
    if (t.type === 'typography' && t.resolved && typeof t.resolved === 'object') {
      const decls = typographyDecls(t.resolved as Rec);
      if (decls.length)
        typos.push({
          cls: uniq(`typo-${slug(t.name) || 'text'}`, classes),
          decls,
          from: `token ${t.name}`,
        });
      continue;
    }
    const v = tokenCss(t);
    if (v === undefined) {
      if (t.type !== 'boolean') skipped.push(`${t.name}${t.errors[0] ? ` (${t.errors[0]})` : ''}`);
      continue;
    }
    const ident = cssVarIdent(t.name);
    taken.add(ident);
    tokens.push({ ident, type: t.type, value: v });
  }
  const colors: Entry[] = [];
  const data = file.data as { colors?: Record<string, Rec>; typographies?: Record<string, Rec> };
  for (const id of Object.keys(data.colors ?? {}).sort()) {
    const c = data.colors![id]!;
    const s = slug(joinPath(c['path'], c['name']));
    if (!s || typeof c['color'] !== 'string') continue;
    const op = Number(c['opacity'] ?? 1);
    const hex = String(c['color']);
    const value =
      op < 1 && /^#[0-9a-f]{6}$/i.test(hex)
        ? `${hex}${Math.round(op * 255)
            .toString(16)
            .padStart(2, '0')}`
        : hex;
    colors.push({
      ident: uniq(s.startsWith('color') ? s : `color-${s}`, taken),
      type: 'color',
      value,
    });
  }
  for (const id of Object.keys(data.typographies ?? {}).sort()) {
    const t = data.typographies![id]!;
    const decls = typographyDecls(t);
    if (!decls.length) continue;
    typos.push({
      cls: uniq(`typo-${slug(joinPath(t['path'], t['name'])) || 'text'}`, classes),
      decls,
      from: `library typography ${joinPath(t['path'], t['name'])}`,
    });
  }
  return { tokens, colors, typos, skipped };
}

/** Tailwind v4 theme namespace of a token type (undefined: a plain `:root` var). */
const TAILWIND_NS: Record<string, string> = {
  color: 'color',
  spacing: 'spacing',
  sizing: 'spacing',
  dimensions: 'spacing',
  'border-radius': 'radius',
  'font-family': 'font',
  'font-size': 'text',
  'font-weight': 'font-weight',
  'letter-spacing': 'tracking',
  shadow: 'shadow',
};

/** The active theme(s) and sets, for the export's header comment. */
function activeLine(file: ReplicaFile): string {
  const lib = effectiveTokensLib(file);
  const from = tokensSourceId(file) ? `tokens from ${tokenSourceLabel(file)} · ` : '';
  if (!lib) return `${from}no token library`;
  const status = effectiveStatus(file);
  const themes = lib.themes
    .filter((t) => status.activeThemeIds.includes(t.id) && !t.name.startsWith('__PENPOT__'))
    .map((t) => (t.group ? `${t.group}/${t.name}` : t.name));
  const sets = lib.sets.filter((s) => status.activeSetIds.includes(s.id)).map((s) => s.name);
  return `${from}active theme ${themes.join(', ') || '(none)'} · sets ${sets.join(', ') || '(none)'}`;
}

export interface TokenExport {
  text: string;
  /** One line: what it holds. */
  summary: string;
}

export function exportTokens(file: ReplicaFile, format: TokenExportFormat): TokenExport {
  if (format === 'dtcg') {
    // the tokens the file uses (its tokens source's), with its own active themes / sets
    const lib = effectiveTokensLib(file);
    const doc = tokensLibToDtcg(lib, getTokensStatus(file) ?? null) ?? {};
    const n = lib?.sets.reduce((a, s) => a + s.tokens.length, 0) ?? 0;
    const from = tokensSourceId(file) ? ` (from its tokens source, ${tokenSourceLabel(file)})` : '';
    return {
      text: `${JSON.stringify(doc, null, 2)}\n`,
      summary: `DTCG: ${n} token(s)${from} in ${lib?.sets.length ?? 0} set(s) and the themes (tokens import-dtcg reads it back); library colours / typographies are not tokens: format css or tailwind has them`,
    };
  }
  const { tokens, colors, typos, skipped } = collect(file);
  const head = `/* Penpot file "${file.name.replace(/\*\//g, '')}" ${file.id} · ${activeLine(file)} · revn ${file.revn}. Generated by penpot-tools get_page_tokens. */`;
  const decl = (ident: string, v: string) => `  --${ident}: ${v};`;
  const blocks: string[] = [head];
  const skippedNote = skipped.length
    ? [
        `/* not exported (no CSS value): ${skipped.slice(0, 20).join(', ')}${skipped.length > 20 ? ' …' : ''} */`,
      ]
    : [];
  if (format === 'css') {
    const lines = [
      ...tokens.map((t) => decl(t.ident, t.value)),
      ...(colors.length
        ? ['  /* library colours */', ...colors.map((c) => decl(c.ident, c.value))]
        : []),
    ];
    if (lines.length) blocks.push(`:root {\n${lines.join('\n')}\n}`);
    for (const t of typos)
      blocks.push(
        `/* ${t.from} */\n.${t.cls} {\n${t.decls.map(([p, v]) => `  ${p}: ${v};`).join('\n')}\n}`,
      );
  } else {
    const theme: string[] = [];
    const aliases: string[] = [];
    // The names get_html's code uses come first (tokens already in their
    // namespace, library colours `color-*`, plain vars); a token that needs
    // its namespace prefix takes a free name (`-2`…), never another's: a
    // token `brand.primary` and a library colour "Brand / Primary" both
    // want `--color-brand-primary`.
    const all = [...tokens, ...colors];
    const nsOf = (t: Entry) => TAILWIND_NS[t.type];
    const own = (t: Entry) => !nsOf(t) || t.ident.startsWith(`${nsOf(t)}-`);
    const themeNames = new Set(all.filter(own).map((t) => t.ident));
    for (const t of all) {
      const ns = nsOf(t);
      if (!ns) {
        aliases.push(decl(t.ident, t.value));
        continue;
      }
      const name = own(t) ? t.ident : uniq(`${ns}-${t.ident}`, themeNames);
      theme.push(decl(name, t.value));
      // get_html's code names the token's own var: alias it to the theme's
      if (name !== t.ident) aliases.push(decl(t.ident, `var(--${name})`));
    }
    for (const t of typos) {
      const m = new Map(t.decls);
      const size = m.get('font-size');
      if (!size) continue;
      const key = t.cls.replace(/^typo-/, '');
      theme.push(decl(`text-${key}`, size));
      if (m.has('line-height')) theme.push(decl(`text-${key}--line-height`, m.get('line-height')!));
      if (m.has('letter-spacing'))
        theme.push(decl(`text-${key}--letter-spacing`, m.get('letter-spacing')!));
      if (m.has('font-weight')) theme.push(decl(`text-${key}--font-weight`, m.get('font-weight')!));
    }
    if (theme.length) blocks.push(`@theme {\n${theme.join('\n')}\n}`);
    if (aliases.length)
      blocks.push(`/* the var names get_html's code uses */\n:root {\n${aliases.join('\n')}\n}`);
    for (const t of typos)
      blocks.push(
        `/* ${t.from} */\n@utility ${t.cls} {\n${t.decls.map(([p, v]) => `  ${p}: ${v};`).join('\n')}\n}`,
      );
  }
  blocks.push(...skippedNote);
  return {
    text: `${blocks.join('\n\n')}\n`,
    summary: `${format === 'css' ? 'CSS' : 'Tailwind v4 (@theme, @utility)'}: ${tokens.length} token(s), ${colors.length} library colour(s), ${typos.length} typograph${typos.length === 1 ? 'y' : 'ies'} (typo-* classes)${skipped.length ? `; ${skipped.length} token(s) without a CSS value left out` : ''}`,
  };
}
