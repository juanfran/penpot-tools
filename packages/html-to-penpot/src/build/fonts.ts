import {
  fontFaceRule,
  fontFileFor,
  penpotFontCatalog,
  resolveFont,
  splitFamilyList,
  GENERIC_FAMILY_MAP,
  type FontCatalog,
  type FontEntry,
} from '@penpot-tools/penpot-text';
import { DEFAULT_FAMILY } from './text';

const FAMILY_DECL_RE = /font-family\s*:\s*([^;}<>]+)/gi;
const FONT_SHORTHAND_RE = /(?:^|[;{\s"'])font\s*:\s*([^;}<>]+)/gi;

/** Every family named in `font-family` (and `font:` shorthands) anywhere in the HTML. */
export function familiesInHtml(html: string): string[] {
  const out = new Set<string>();
  const add = (list: string) => {
    for (const f of splitFamilyList(list.replace(/&quot;/g, '"'))) {
      const name = f.trim();
      if (name && !(name.toLowerCase() in GENERIC_FAMILY_MAP)) out.add(name);
    }
  };
  for (const m of html.matchAll(FAMILY_DECL_RE)) add(m[1]!.replace(/["']\s*$/, ''));
  for (const m of html.matchAll(FONT_SHORTHAND_RE)) {
    // `font: italic 700 16px/1.2 Inter, sans-serif` → the part after the size.
    const after = m[1]!.match(/\d(?:px|em|rem|pt|%)?(?:\s*\/\s*[\d.]+\w*)?\s+(.+)$/);
    if (after) add(after[1]!);
  }
  return [...out];
}

function facesFor(font: FontEntry, cssName: string, baseUrl: string): string[] {
  const rules: string[] = [];
  for (const v of font.variants) {
    const file = fontFileFor(font, v, baseUrl);
    if (!file || file.auth) continue;
    rules.push(fontFaceRule({ ...font, family: cssName }, v, file.url, file.format));
  }
  return rules;
}

/**
 * `@font-face` CSS that makes the measurement Chromium use the very font files
 * the Penpot instance serves (the TTFs its renderer loads), under the family
 * names the HTML uses. A family Penpot doesn't have is mapped to the
 * substitute Penpot will render instead, so the layout is measured with the
 * font that will actually be drawn. Unstyled text gets Penpot's default font.
 * Team fonts behind auth are skipped (the sandbox does not send the token).
 */
export function penpotFontsCss(
  html: string,
  baseUrl: string,
  catalog: FontCatalog = penpotFontCatalog(),
): string {
  const rules: string[] = [];
  const seen = new Set<string>();
  const emit = (cssName: string, font: FontEntry) => {
    const key = `${cssName}|${font.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    rules.push(...facesFor(font, cssName, baseUrl));
  };
  const def = catalog.byId.get(DEFAULT_FAMILY);
  if (def) emit(def.family, def);
  for (const family of familiesInHtml(html)) {
    const r = resolveFont({ family }, catalog);
    emit(family, r.font);
    if (r.font.family !== family) emit(r.font.family, r.font);
  }
  return `${rules.join('\n')}\nhtml { font-family: "${def?.family ?? DEFAULT_FAMILY}", sans-serif; }`;
}
