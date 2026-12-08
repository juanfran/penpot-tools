/** Name casing for exported code: component names, props, style keys. */

/** A JSX component name from a layer name (`✕`, `→`, emoji: `Icon`). */
export function pascal(name: string): string {
  const p = name
    // accented letters keep their base letter (Botón → Boton, Ñandú → Nandu)
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join('');
  return /^[A-Z]/.test(p) ? p : `Icon${p}`;
}

/** A JS binding from a layer name (`pascal` with a lowercase first letter). */
export const camel = (name: string) => {
  const p = pascal(name);
  return p[0]!.toLowerCase() + p.slice(1);
};

/** `eyebrowStyle` → `eyebrow-style`. */
export const kebab = (prop: string) => prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** `eyebrow-style` (an HTML mark, a CSS property) → `eyebrowStyle`: `kebab` undone. */
export const unkebab = (mark: string) =>
  mark.replace(/-([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
