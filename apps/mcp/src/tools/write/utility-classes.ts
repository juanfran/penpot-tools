/**
 * `write_markup` reads inline `style` and the markup's own `<style>` rules,
 * nothing else: a Tailwind utility (`w-[260px]`, `bg-red-500`, `flex`)
 * styles nothing, though `get_html` writes them (`styling:'tailwind'`) and
 * agents send them back. Plain class names stay quiet: they also name layers.
 */

/** Tailwind-looking class names (arbitrary values, variants, utility prefixes). */
const UTILITY =
  /^-?(?:(?:[mp][trblxyse]?|w|h|size|min-w|max-w|min-h|max-h|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|z|order|basis|grow|shrink|flex|grid-cols|grid-rows|col(?:-span|-start|-end)?|row(?:-span|-start|-end)?|items|justify|content|self|place-(?:items|content|self)|text|font|leading|tracking|bg|from|via|to|border(?:-[trblxyse])?|rounded(?:-[trblse]{1,2})?|shadow|opacity|ring|outline|divide-[xy]|fill|stroke|object|overflow(?:-[xy])?|aspect|line-clamp|decoration|underline-offset|indent|translate-[xy]|rotate|scale(?:-[xy])?|skew-[xy]|blur|drop-shadow|backdrop-blur|tw)-.+)$/;
const KEYWORDS = new Set([
  'flex',
  'inline-flex',
  'grid',
  'inline-grid',
  'block',
  'inline-block',
  'inline',
  'hidden',
  'contents',
  'relative',
  'absolute',
  'fixed',
  'sticky',
  'static',
  'grow',
  'shrink',
  'shrink-0',
  'grow-0',
  'uppercase',
  'lowercase',
  'capitalize',
  'italic',
  'underline',
  'line-through',
  'truncate',
  'rounded',
  'border',
  'shadow',
  'container',
  'mx-auto',
]);

const looksLikeUtility = (c: string) =>
  c.includes('[') || c.includes(':') || KEYWORDS.has(c) || UTILITY.test(c);

/** `.class` as a selector spells it (`w-[260px]` → `w-\[260px\]`). */
function cssEscape(c: string): string {
  return c.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

/**
 * One warning naming the Tailwind-looking class names no `<style>` rule of
 * the markup selects, or undefined.
 */
export function unstyledUtilityClasses(markup: string): string | undefined {
  const css = [...markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((m) => m[1]!)
    .join('\n');
  const noStyle = markup.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  const used = new Set<string>();
  for (const m of noStyle.matchAll(/\bclass(?:Name)?\s*=\s*("([^"]*)"|'([^']*)')/g))
    for (const c of (m[2] ?? m[3] ?? '').split(/\s+/)) if (c) used.add(c);
  const selected = (c: string) =>
    [`.${cssEscape(c)}`, `.${c}`].some((sel) => {
      for (let i = css.indexOf(sel); i >= 0; i = css.indexOf(sel, i + 1)) {
        const next = css[i + sel.length];
        if (next === undefined || !/[a-zA-Z0-9_\\-]/.test(next)) return true;
      }
      return false;
    });
  const lost = [...used].filter((c) => looksLikeUtility(c) && !selected(c));
  if (!lost.length) return undefined;
  const shown = lost.slice(0, 12).join(' ');
  return (
    `class names no <style> rule of the markup selects, so they style nothing (Tailwind utilities are not applied: only inline style and <style> rules are read): ${shown}` +
    `${lost.length > 12 ? ` and ${lost.length - 12} more` : ''}. Write them as style="…" (e.g. w-[260px] → width:260px) or add a <style> rule for each class`
  );
}
