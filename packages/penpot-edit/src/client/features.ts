/**
 * Feature-flag negotiation.
 *
 * How the backend decides (Penpot `common/src/app/common/features.cljc`,
 * `check-client-features!`): it takes the team's enabled features, removes
 * the ones the client declared, the frontend-only ones and the backend-only
 * ones; anything left raises `feature-not-supported` (restriction, 400)
 * with `feature` = the first missing one and `hint` =
 * `client declares no support for 'a,b,c' features`. When the request
 * carries no `features` at all, the check is skipped.
 *
 * What the declared set changes besides that check:
 *   - `get-file`: declaring `fdata/pointer-map` makes the backend send
 *     unresolved pointers instead of plain data, so we never declare it.
 *     `fdata/objects-map` stopped being negotiated in Penpot 2.20: a file
 *     stored with it always comes as `penpot/objects-map/v2`, decoded by
 *     penpot-model (`client/file-data.ts` refuses anything left encoded).
 *   - `create-file`: declared no-migration, non-frontend features are
 *     persisted on the new file and the team. We send no features there.
 *   - `update-file`: only checked; the stored features come from the team.
 */

/**
 * What this client understands: Penpot's default feature set minus the two
 * storage features that change the wire format.
 */
export const KNOWN_FEATURES: readonly string[] = [
  'components/v2',
  'design-tokens/v1',
  'fdata/path-data',
  'fdata/shape-data-type',
  'layout/grid',
  'plugins/runtime',
  'styles/v2',
  'tokens/numeric-input',
  'variants/v1',
];

/** Features we never declare: they switch get-file to pointer/objects-map payloads (Penpot ≤ 2.19). */
export const NEVER_DECLARE: ReadonlySet<string> = new Set([
  'fdata/pointer-map',
  'fdata/objects-map',
]);

/**
 * Penpot's frontend-only features (`frontend-only-features` in
 * `features.cljc`) that do not change the stored data: the backend never
 * checks them and they are not persisted on files, so meeting one is not a
 * sign of data the engine does not model.
 */
const DATA_NEUTRAL_FEATURES: ReadonlySet<string> = new Set([
  'text-editor/v2',
  'text-editor/v2-html-paste',
  'text-editor-wasm/v1',
  'text-editor-wasm/v1-html-paste',
  'render-wasm/v1',
]);

/**
 * Whether penpot-tools knows what `feature` means for a file's data. An
 * unknown one (a newer Penpot) may store data the engine does not model.
 */
export function isKnownFeature(feature: string): boolean {
  return (
    KNOWN_FEATURES.includes(feature) ||
    NEVER_DECLARE.has(feature) ||
    DATA_NEUTRAL_FEATURES.has(feature)
  );
}

/** Features named by a `feature-not-supported` error body. */
export function featuresFromError(
  body: { feature?: unknown; hint?: unknown } | undefined,
): string[] {
  const out = new Set<string>();
  if (typeof body?.feature === 'string') out.add(body.feature);
  if (typeof body?.hint === 'string') {
    const m = /'([^']+)'/.exec(body.hint);
    if (m) for (const f of m[1]!.split(',')) if (f.trim()) out.add(f.trim());
  }
  return [...out];
}
