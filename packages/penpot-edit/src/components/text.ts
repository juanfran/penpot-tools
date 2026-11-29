/**
 * Text content helpers shared by component sync, reset and variant switch.
 * Re-expressed from Penpot `types/text.cljc` (`get-first-paragraph-text-attrs`,
 * `equal-attrs?`, `copy-text-keys`, `copy-attrs-keys`) and the
 * `text-change-value` rules of `logic/libraries.cljc`.
 */
import { textContentDiffType } from '../apply/touched.ts';
import { deepEqual } from '../apply/util.ts';
import type { Rec } from './model.ts';

/** Attrs of the first paragraph (Penpot reads `[:children 0 :children 0]`). */
export function firstParagraphAttrs(content: unknown): Rec {
  const p = ((
    ((content as Rec)?.['children'] as Rec[] | undefined)?.[0]?.['children'] as Rec[] | undefined
  )?.[0] ?? {}) as Rec;
  const { text: _t, type: _ty, key: _k, children: _c, ...rest } = p;
  return rest;
}

export function equalAttrs(item: Rec, attrs: Rec, ignore = true): boolean {
  const { text: _t, type: _ty, key: _k, children, ...own } = item;
  const ok = ignore || Object.keys(own).length === 0 || deepEqual(own, attrs);
  return ok && ((children as Rec[] | undefined) ?? []).every((c) => equalAttrs(c, attrs, false));
}

export function copyTextKeys(origin: Rec, destiny: Rec): Rec {
  const out: Rec = {};
  for (const k of Object.keys(destiny)) {
    if (k === 'key') continue;
    if (k === 'children') {
      const o = (origin['children'] as Rec[] | undefined) ?? [];
      const d = (destiny['children'] as Rec[] | undefined) ?? [];
      out[k] = d.slice(0, Math.min(o.length, d.length)).map((x, i) => copyTextKeys(o[i]!, x));
    } else if (k === 'text') out[k] = origin['text'];
    else out[k] = destiny[k];
  }
  return out;
}

export function copyAttrsKeys(content: Rec, attrs: Rec): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(content)) {
    out[k] =
      k === 'children'
        ? (v as Rec[]).map((c) => copyAttrsKeys(c, attrs))
        : k in attrs
          ? attrs[k]
          : v;
  }
  return out;
}

/**
 * Penpot `text-change-value`: the content a copy text gets when its main
 * text changed and the copy has `content-group` touched — keep what the
 * copy overrode (its letters, or its styles) and take the rest from the main.
 */
export function textChangeValue(
  touchedContent: Rec,
  untouchedContent: Rec,
  touched: readonly string[],
): Rec {
  const diffStructure = textContentDiffType(touchedContent, untouchedContent).has(
    'text-content-structure',
  );
  const tAttrs = firstParagraphAttrs(touchedContent);
  const tUnif = equalAttrs(touchedContent, tAttrs);
  const uAttrs = firstParagraphAttrs(untouchedContent);
  const uUnif = equalAttrs(untouchedContent, uAttrs);
  const has = (g: string) => touched.includes(g);
  if (has('text-content-text') && has('text-content-attribute')) return touchedContent;
  if (has('text-content-structure')) {
    return !has('text-content-attribute') && tUnif && uUnif
      ? copyAttrsKeys(touchedContent, uAttrs)
      : touchedContent;
  }
  if (has('text-content-text')) return copyTextKeys(touchedContent, untouchedContent);
  if (has('text-content-attribute')) {
    if (diffStructure)
      return tUnif && uUnif ? copyAttrsKeys(untouchedContent, tAttrs) : touchedContent;
    return copyTextKeys(untouchedContent, touchedContent);
  }
  return untouchedContent;
}

export { deepEqual };
