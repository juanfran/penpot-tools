/**
 * Token claims (`tokens/extract.ts`) → `appliedTokens`, against the target
 * file's tokens.
 *
 * A custom property names a token by its CSS name: the converter writes
 * `var(--<name with dots as dashes>)` (`tokenToCssVarName`), so
 * `--color-surface` is the token `color.surface` (or `color-surface`).
 * With a catalog (`BuildContext.tokens`):
 *
 * - a reference that maps to a token of a type that fits the attribute is
 *   linked under the token's real name;
 * - one that maps to no token, or to a token of another type, is reported
 *   and not linked (the value Chromium resolved stays): never a dangling link.
 *
 * Without a catalog the CSS name itself is used (legacy callers that create
 * the tokens afterwards).
 */
import { tokenToCssVarName } from '@penpot-tools/converter/tokens';
import { suggestNames } from '@penpot-tools/penpot-model';
import type { TokenClaim, TokenRef } from './extract';

/** One token of the target file. */
export interface CatalogToken {
  name: string;
  type: string;
  /** Attributes a token of this type may go on (penpot-edit `TOKEN_TYPE_INFO[type].all`). */
  attrs?: readonly string[];
  /** CSS value in the active theme: what `var()` in an inline SVG resolves to. */
  value?: string;
  /**
   * CSS declarations a composite token stands for (a typography: font-family,
   * font-size, font-weight, line-height…): what `data-tokens` forces on import.
   */
  css?: Record<string, string>;
  /** In no active set or theme: `value` is the one its own set gives (warned when an SVG paint links it). */
  inactive?: boolean;
}

/**
 * An SVG paint linked to a token that only inactive sets hold (import and
 * markup patch say the same): it draws that set's value.
 */
export function inactiveSvgPaintNote(name: string, value: string): string {
  return `token "${name}" is in no active set or theme: the svg paint uses its value ${value} and links it`;
}

export interface TokenCatalog {
  tokens: readonly CatalogToken[];
  /**
   * Of `attrs`, the ones Penpot accepts on this shape (penpot-edit
   * `appliableAttrs`: padding/gap need a flex/grid board, margins a layout
   * parent, radius a rect/board…). Absent: every attribute is accepted.
   */
  appliable?: (
    attrs: readonly string[],
    shape: { type?: string; layout?: unknown },
    parentHasLayout: boolean,
  ) => readonly string[];
}

/** Lookup key: escapes removed, dots as dashes. */
function key(css: string): string {
  return tokenToCssVarName(css.replace(/\\(.)/g, '$1'));
}

export interface LinkTarget {
  type?: string;
  layout?: unknown;
  parentHasLayout: boolean;
  /** The element has a border (stroke 0 is the border, not an outline/ring). */
  hasBorder: boolean;
}

export class TokenLinker {
  private readonly byKey = new Map<string, CatalogToken[]>();
  /** Distinct token names that were linked (or, without a catalog, referenced). */
  readonly referenced = new Set<string>();

  constructor(private readonly catalog?: TokenCatalog) {
    for (const t of catalog?.tokens ?? []) {
      const k = key(t.name);
      const list = this.byKey.get(k);
      if (list) list.push(t);
      else this.byKey.set(k, [t]);
    }
  }

  get hasCatalog(): boolean {
    return !!this.catalog;
  }

  /** The CSS value of the token a custom property names (exact name first), or undefined. */
  value(css: string): string | undefined {
    return this.find(css)?.value;
  }

  /** The catalog token a custom property names (exact name first). */
  find(css: string): CatalogToken | undefined {
    const list = this.byKey.get(key(css));
    const plain = css.replace(/\\(.)/g, '$1');
    return list?.find((t) => t.name === plain) ?? list?.[0];
  }

  /** The token a reference names, or null (with a warning). */
  private token(ref: TokenRef, warn: (w: string) => void, named = false): CatalogToken | null {
    const plain = ref.css.replace(/\\(.)/g, '$1');
    const list = this.byKey.get(key(ref.css));
    if (!list?.length && named) {
      const names = (this.catalog?.tokens ?? []).map((t) => t.name);
      const near = suggestNames(plain, names).map((n) => `"${n}"`);
      warn(
        `data-tokens: "${plain}" is not a token in this file; not linked${near.length ? `; did you mean ${near.join(', ')}?` : ''}`,
      );
      return null;
    }
    if (!list?.length) {
      const near = suggestNames(key(ref.css), this.byKey.keys()).map((k) => `var(--${k})`);
      warn(
        `--${ref.css} is not a token in this file; the value was used without a link${near.length ? `; did you mean ${near.join(', ')}?` : ''}`,
      );
      return null;
    }
    if (list.length === 1) return list[0]!;
    const exact = list.find((t) => t.name === plain) ?? list[0]!;
    warn(
      `--${ref.css} matches several tokens (${list.map((t) => t.name).join(', ')}); linked "${exact.name}"`,
    );
    return exact;
  }

  /**
   * Resolve `claims` (in declaration order) to `attribute → token name`;
   * `null` means "no token" (a later literal cleared it, or it could not be linked).
   */
  link(
    claims: readonly TokenClaim[],
    target: LinkTarget,
    warn: (w: string) => void,
  ): Map<string, string | null> {
    const out = new Map<string, string | null>();
    for (const c of claims) {
      if (!c.ref) {
        for (const a of c.attrs) out.set(a, null);
        continue;
      }
      if (!c.attrs.length) {
        for (const a of c.clears ?? []) out.set(a, null);
        warn(`--${c.ref.css} (${c.prop}) is not linked: ${c.reason}; the value was used`);
        continue;
      }
      if (c.needsNoBorder && target.hasBorder) {
        warn(
          `--${c.ref.css} (${c.prop}) is not linked: Penpot links tokens to the first stroke, which is the border here; the value was used`,
        );
        continue;
      }
      let attrs = c.attrs;
      let name: string;
      if (this.catalog) {
        const named = c.prop === 'data-tokens';
        const t = this.token(c.ref, warn, named);
        if (!t) {
          for (const a of attrs) out.set(a, null);
          continue;
        }
        if (t.attrs) {
          const fits = (list: readonly string[]) => list.every((a) => t.attrs!.includes(a));
          if (!fits(attrs)) {
            if (c.alt && fits(c.alt)) attrs = c.alt;
            else {
              warn(
                named
                  ? `data-tokens: "${t.name}" is a ${t.type} token and cannot go on ${attrs.join('/')}; not linked`
                  : `--${c.ref.css} is a ${t.type} token and cannot go on ${attrs.join('/')} (${c.prop}); the value was used without a link`,
              );
              for (const a of attrs) out.set(a, null);
              continue;
            }
          }
        }
        name = t.name;
      } else {
        name = c.ref.css.replace(/\\(.)/g, '$1');
      }
      if (this.catalog?.appliable) {
        const ok = new Set(this.catalog.appliable(attrs, target, target.parentHasLayout));
        const rejected = attrs.filter((a) => !ok.has(a));
        if (rejected.length) {
          warn(
            `token ${name} (${c.prop}) cannot go on ${rejected.join('/')} of this ${layerKind(target)}; the value was used without a link`,
          );
          for (const a of rejected) out.set(a, null);
          attrs = attrs.filter((a) => ok.has(a));
        }
      }
      for (const a of attrs) out.set(a, name);
      if (attrs.length) this.referenced.add(name);
    }
    return out;
  }
}

function layerKind(t: LinkTarget): string {
  if (t.type === 'frame') return t.layout ? 'board' : 'board without flex/grid layout';
  return `${t.type ?? 'layer'}`;
}
