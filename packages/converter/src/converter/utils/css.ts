/**
 * Formats a numeric pixel value as a CSS pixel string.
 *
 * Rounds to 2 decimal places and omits the decimal portion when it is zero.
 * Example: `px(120)` → `'120px'`, `px(12.5)` → `'12.5px'`
 */
export function px(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const formatted =
    rounded % 1 === 0 ? String(rounded | 0) : rounded.toFixed(2).replace(/\.?0+$/, '');
  return `${formatted}px`;
}

/**
 * A unitless number without float noise: Penpot stores opacities and line
 * heights as doubles widened from float32 (`0.20000000298023224`,
 * `1.4285714285714286`). Four decimals stay below what any length or alpha
 * resolves to (a 1/64 px layout unit up to a 300px font size, 1/255 alpha),
 * so the rounded value draws the same.
 */
export function num(value: number, decimals = 4): string {
  const f = 10 ** decimals;
  const r = Math.round(value * f) / f;
  return String(Object.is(r, -0) ? 0 : r);
}

/**
 * Every decimal in `text` with more than `decimals` fraction digits,
 * rounded ({@link num}): `rgba(0, 0, 0, 0.20000000298023224)` →
 * `rgba(0, 0, 0, 0.2)`. For values only (CSS, token values), never for
 * free text a designer typed.
 */
export function trimFloatNoise(text: string, decimals = 4): string {
  const re = new RegExp(`-?\\d*\\.\\d{${decimals + 1},}(?:e-?\\d+)?`, 'gi');
  return text.replace(re, (m) => num(Number(m), decimals));
}

/** {@link num} for a value that may arrive as a numeric string; anything else is kept. */
export function numText(value: number | string, decimals = 4): string {
  if (typeof value === 'number') return num(value, decimals);
  const n = Number(value);
  return value.trim() === '' || !Number.isFinite(n) ? value : num(n, decimals);
}
