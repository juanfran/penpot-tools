/**
 * Token math: `{spacing.base} * 2`, `(16px - 4px) / 2`, `max(4px, 1rem)`.
 *
 * Evaluated after references are replaced by their resolved values. Units
 * follow what Penpot's default resolver (Style Dictionary + Tokens Studio's
 * `resolveMath`) does: a unitless operand takes the other operand's unit,
 * `px` combines with `px`, and anything else that mixes two units is an
 * error. On top of that `rem` mixes with `px` (converted with the file's
 * base font size), as Penpot's newer tokenscript resolver does.
 *
 * Supported: `+ - * /`, `^`, unary minus, parentheses and the functions
 * `min max round floor ceil abs sqrt pow roundTo`.
 */

export interface Quantity {
  n: number;
  /** `''` (unitless), `px`, `rem`, `%`, `deg`, `em`… (lowercase). */
  unit: string;
}

export class MathError extends Error {}

export interface MathOptions {
  /** px per rem. Default 16. */
  remPx?: number;
}

type Tok =
  | { k: 'num'; n: number; unit: string }
  | { k: 'op'; v: string }
  | { k: 'id'; v: string }
  | { k: 'lp' }
  | { k: 'rp' }
  | { k: 'comma' };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?([a-z]+|%)?/i.exec(src.slice(i));
    if (num) {
      out.push({
        k: 'num',
        n: Number(num[0].slice(0, num[0].length - (num[2]?.length ?? 0))),
        unit: (num[2] ?? '').toLowerCase(),
      });
      i += num[0].length;
      continue;
    }
    const id = /^[a-z_][a-z0-9_]*/i.exec(src.slice(i));
    if (id) {
      out.push({ k: 'id', v: id[0] });
      i += id[0].length;
      continue;
    }
    if ('+-*/^'.includes(c)) out.push({ k: 'op', v: c });
    else if (c === '(') out.push({ k: 'lp' });
    else if (c === ')') out.push({ k: 'rp' });
    else if (c === ',') out.push({ k: 'comma' });
    else throw new MathError(`unexpected character "${c}"`);
    i++;
  }
  return out;
}

/** True when `s` looks like something to evaluate (numbers, operators, parentheses, functions). */
export function looksLikeMath(s: string): boolean {
  try {
    const t = tokenize(s);
    return t.length > 0 && t.every((x) => x.k !== 'id' || FUNCS.has(x.v.toLowerCase()));
  } catch {
    return false;
  }
}

const FUNCS = new Set(['min', 'max', 'round', 'floor', 'ceil', 'abs', 'sqrt', 'pow', 'roundto']);

class Parser {
  private i = 0;
  constructor(
    private readonly toks: Tok[],
    private readonly opts: Required<MathOptions>,
  ) {}

  parse(): Quantity {
    if (this.toks.length === 0) throw new MathError('empty expression');
    const v = this.expr();
    if (this.i < this.toks.length) {
      throw new MathError(
        'expected a single value (several space-separated values are not supported)',
      );
    }
    return v;
  }

  private peek(): Tok | undefined {
    return this.toks[this.i];
  }

  private expr(): Quantity {
    let a = this.term();
    for (;;) {
      const t = this.peek();
      if (t?.k !== 'op' || (t.v !== '+' && t.v !== '-')) return a;
      this.i++;
      const b = this.term();
      const [x, y, unit] = this.align(a, b, t.v);
      a = { n: t.v === '+' ? x + y : x - y, unit };
    }
  }

  private term(): Quantity {
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      if (t?.k !== 'op' || (t.v !== '*' && t.v !== '/')) return a;
      this.i++;
      const b = this.unary();
      if (t.v === '*') {
        const [x, y, unit] = this.product(a, b);
        a = { n: x * y, unit };
      } else {
        if (b.n === 0) throw new MathError('division by zero');
        const [x, y, unit] = this.product(a, b);
        a = { n: x / y, unit };
      }
    }
  }

  private unary(): Quantity {
    const t = this.peek();
    if (t?.k === 'op' && (t.v === '-' || t.v === '+')) {
      this.i++;
      const v = this.unary();
      return t.v === '-' ? { n: -v.n, unit: v.unit } : v;
    }
    return this.power();
  }

  private power(): Quantity {
    const base = this.primary();
    const t = this.peek();
    if (t?.k === 'op' && t.v === '^') {
      this.i++;
      const e = this.unary();
      if (e.unit) throw new MathError('an exponent cannot have a unit');
      return { n: Math.pow(base.n, e.n), unit: base.unit };
    }
    return base;
  }

  private primary(): Quantity {
    const t = this.peek();
    if (!t) throw new MathError('unexpected end of expression');
    this.i++;
    if (t.k === 'num') return { n: t.n, unit: t.unit };
    if (t.k === 'lp') {
      const v = this.expr();
      if (this.peek()?.k !== 'rp') throw new MathError('missing ")"');
      this.i++;
      return v;
    }
    if (t.k === 'id') {
      const name = t.v.toLowerCase();
      if (!FUNCS.has(name)) throw new MathError(`unknown function or word "${t.v}"`);
      if (this.peek()?.k !== 'lp') throw new MathError(`"${t.v}" needs parentheses`);
      this.i++;
      const args: Quantity[] = [];
      if (this.peek()?.k !== 'rp') {
        for (;;) {
          args.push(this.expr());
          if (this.peek()?.k === 'comma') {
            this.i++;
            continue;
          }
          break;
        }
      }
      if (this.peek()?.k !== 'rp') throw new MathError('missing ")"');
      this.i++;
      return this.call(name, args);
    }
    throw new MathError('unexpected token');
  }

  private call(name: string, args: Quantity[]): Quantity {
    const need = (n: number) => {
      if (args.length !== n) throw new MathError(`${name}() takes ${n} argument(s)`);
    };
    const one = (f: (x: number) => number) => {
      need(1);
      return { n: f(args[0]!.n), unit: args[0]!.unit };
    };
    switch (name) {
      case 'round':
        return one(Math.round);
      case 'floor':
        return one(Math.floor);
      case 'ceil':
        return one(Math.ceil);
      case 'abs':
        return one(Math.abs);
      case 'sqrt':
        return one(Math.sqrt);
      case 'pow':
        need(2);
        if (args[1]!.unit) throw new MathError('an exponent cannot have a unit');
        return { n: Math.pow(args[0]!.n, args[1]!.n), unit: args[0]!.unit };
      case 'roundto': {
        need(2);
        const f = Math.pow(10, args[1]!.n);
        return { n: Math.round(args[0]!.n * f) / f, unit: args[0]!.unit };
      }
      case 'min':
      case 'max': {
        if (args.length === 0) throw new MathError(`${name}() needs arguments`);
        let acc = args[0]!;
        for (const b of args.slice(1)) {
          const [x, y, unit] = this.align(acc, b, name);
          acc = { n: name === 'min' ? Math.min(x, y) : Math.max(x, y), unit };
        }
        return acc;
      }
    }
    throw new MathError(`unknown function "${name}"`);
  }

  /** Operands of `+ - min max`: same unit, or unitless with anything, or px with rem. */
  private align(a: Quantity, b: Quantity, op: string): [number, number, string] {
    if (a.unit === b.unit) return [a.n, b.n, a.unit];
    if (!a.unit) return [a.n, b.n, b.unit];
    if (!b.unit) return [a.n, b.n, a.unit];
    const px = this.toPx(a, b);
    if (px) return px;
    throw new MathError(`cannot mix units "${a.unit}" and "${b.unit}" in "${op}"`);
  }

  /** Operands of `* /`: at most one unit (or the same one, as Style Dictionary does for px). */
  private product(a: Quantity, b: Quantity): [number, number, string] {
    if (!a.unit || !b.unit || a.unit === b.unit) return [a.n, b.n, a.unit || b.unit];
    const px = this.toPx(a, b);
    if (px) return px;
    throw new MathError(`cannot multiply or divide "${a.unit}" by "${b.unit}"`);
  }

  private toPx(a: Quantity, b: Quantity): [number, number, string] | null {
    const conv = (q: Quantity) => (q.unit === 'rem' ? q.n * this.opts.remPx : q.n);
    const units = new Set([a.unit, b.unit]);
    if (units.has('px') && units.has('rem')) return [conv(a), conv(b), 'px'];
    return null;
  }
}

/** Evaluate `src` to a number with a unit. Throws {@link MathError}. */
export function evaluate(src: string, opts: MathOptions = {}): Quantity {
  const q = new Parser(tokenize(src), { remPx: opts.remPx ?? 16 }).parse();
  if (!Number.isFinite(q.n)) throw new MathError('the result is not a finite number');
  // Same rounding as Tokens Studio (`toFixed(4)` then drop trailing zeros).
  return { n: Number(q.n.toFixed(4)), unit: q.unit };
}

/** `{n, unit}` back to text (`16px`, `0.5`, `45deg`). */
export function formatQuantity(q: Quantity): string {
  return `${Number(q.n.toFixed(4))}${q.unit}`;
}
