/**
 * Obvious names agents give to arguments that have another one here, put
 * right before the call is validated: the one place for them (the tool
 * listing and `penpot://ops/<tool>` name only the real ones). An alias is
 * read only where it is not an argument itself, the one it stands for is,
 * and that one was not given.
 */
import { argsOf } from './penpot-url.ts';
import { OP_SPECS, type OpsTool } from './tools/write/op-specs.ts';

type Rec = Record<string, unknown>;

const ALIASES: Record<string, string> = {
  html: 'markup',
  page: 'pageId',
  parentId: 'parent',
  content: 'text',
};

const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** `$N`, a whole id or a short one (`short-ids.ts`, expanded after this). */
const LAYER_REF = /^(\$\d+(\.\d+)?|[0-9a-f]{8}((-[0-9a-f]{4}){3}-[0-9a-f]{12})?)$/;

/** A selector given as a string is a layer name (an id or `$N`: that layer), at any depth. */
function toSelector(v: unknown): unknown {
  if (typeof v === 'string') return LAYER_REF.test(v) ? { ids: [v] } : { name: v };
  if (!isRec(v)) return v;
  const out = { ...v };
  for (const k of ['within', 'childOf', 'has'])
    // an id alone is what within / childOf take
    if (isRec(v[k]) || (typeof v[k] === 'string' && !LAYER_REF.test(v[k])))
      out[k] = toSelector(v[k]);
  if (Array.isArray(v['any'])) out['any'] = v['any'].map(toSelector);
  return out;
}

function rename(args: Rec, takes: (name: string) => boolean): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(args)) {
    const real = ALIASES[k];
    const name = real && !takes(k) && takes(real) && args[real] === undefined ? real : k;
    out[name] = name === 'selector' && takes(name) ? toSelector(v) : v;
  }
  return out;
}

/** The arguments of a call to `tool`, under the names it takes. */
export function normalizeArgs(tool: string, args: unknown): unknown {
  if (!isRec(args)) return args;
  const keys = argsOf(tool);
  const out = rename(args, (k) => keys.has(k));
  const specs = OP_SPECS[tool as OpsTool];
  if (specs && Array.isArray(out['ops']))
    out['ops'] = out['ops'].map((op: unknown) => {
      const fields =
        isRec(op) && typeof op['op'] === 'string' ? specs[op['op']]?.fields : undefined;
      return fields ? rename(op as Rec, (k) => k in fields) : op;
    });
  return out;
}
