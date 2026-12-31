import { composePlans } from '../components/builder.ts';
import { planCreateComponent } from '../components/create.ts';
import { planCombineAsVariants } from '../components/variants.ts';
import type { ReplicaFile, Uuid, WritePlan } from '../types.ts';

/** A set from plain shapes in one plan: a component per variant, then combined. */
export function planVariantSet(
  file: ReplicaFile,
  opts: {
    pageId: Uuid;
    name: string;
    properties: string[];
    variants: Array<{ shapeIds: Uuid[]; values: string[] }>;
  },
): WritePlan & { variantId: Uuid } {
  const { pageId, name, properties, variants } = opts;
  const mainIds: Uuid[] = [];
  let variantId!: Uuid;
  const plan = composePlans(file, [
    ...variants.map((v) => (f: ReplicaFile) => {
      const p = planCreateComponent(f, {
        pageId,
        shapeIds: v.shapeIds,
        name: [name, ...v.values].join(' / '),
      });
      mainIds.push(p.mainId);
      return p;
    }),
    (f) => {
      const p = planCombineAsVariants(f, { pageId, mainIds, properties });
      variantId = p.variantId;
      return p;
    },
  ]);
  return { ...plan, variantId };
}
