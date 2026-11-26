import { stripPrefix, type XmlElement } from './xml.ts';

/** `style="a: b; c: d"` → { a: 'b', c: 'd' } (later wins, `!important` stripped). */
export function parseStyleAttr(style: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!style) return out;
  for (const decl of stripComments(style).split(';')) {
    const i = decl.indexOf(':');
    if (i === -1) continue;
    const k = decl.slice(0, i).trim().toLowerCase();
    const v = decl
      .slice(i + 1)
      .replace(/!important\s*$/i, '')
      .trim();
    if (k) out[k] = v;
  }
  return out;
}

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '');
}

interface SimpleSelector {
  tag?: string;
  id?: string;
  classes: string[];
}

export interface CssRule {
  selector: SimpleSelector;
  specificity: number;
  order: number;
  decls: Record<string, string>;
}

/**
 * Minimal stylesheet support for `<style>` in icons (typical of Illustrator
 * exports): compound selectors made of a tag, `#id` and `.class` parts,
 * comma lists. Anything else (combinators, pseudo-classes, attribute
 * selectors, at-rules) is reported and skipped.
 */
export function parseStylesheet(css: string, warnings?: string[]): CssRule[] {
  const rules: CssRule[] = [];
  let src = stripComments(css);
  const atRule = /@[a-z-]+[^{;]*;/gi;
  if (atRule.test(src)) {
    warnings?.push('svg: <style> at-rules ignored');
    src = src.replace(atRule, '');
  }
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  let order = 0;
  while ((m = re.exec(src))) {
    const decls = parseStyleAttr(m[2]);
    for (const raw of m[1]!.split(',')) {
      const sel = raw.trim();
      if (!sel) continue;
      if (sel.startsWith('@')) {
        warnings?.push(`svg: <style> at-rule "${sel}" ignored`);
        continue;
      }
      const parsed = /^([a-zA-Z][\w-]*|\*)?((?:[#.][\w-]+)*)$/.exec(sel);
      if (!parsed) {
        warnings?.push(`svg: unsupported CSS selector "${sel}" ignored`);
        continue;
      }
      const selector: SimpleSelector = { classes: [] };
      if (parsed[1] && parsed[1] !== '*') selector.tag = parsed[1];
      for (const part of parsed[2]!.match(/[#.][\w-]+/g) ?? []) {
        if (part[0] === '#') selector.id = part.slice(1);
        else selector.classes.push(part.slice(1));
      }
      const specificity =
        (selector.id ? 100 : 0) + selector.classes.length * 10 + (selector.tag ? 1 : 0);
      rules.push({ selector, specificity, order: order++, decls });
    }
  }
  return rules;
}

/** Declarations from `rules` that match `el`, in cascade order (specificity, then source order). */
export function matchRules(rules: readonly CssRule[], el: XmlElement): Record<string, string> {
  if (rules.length === 0) return {};
  const classes = (el.attrs.class ?? '').split(/\s+/).filter(Boolean);
  const tag = stripPrefix(el.name);
  const matched = rules.filter(({ selector: s }) => {
    if (s.tag && s.tag !== tag) return false;
    if (s.id && s.id !== el.attrs.id) return false;
    return s.classes.every((c) => classes.includes(c));
  });
  matched.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  return Object.assign({}, ...matched.map((r) => r.decls));
}
