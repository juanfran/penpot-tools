/**
 * Known differences between our planners and a given Penpot release's
 * editor, for the oracle suites (`components`, `components-sync`, `layout`). Strict both ways:
 *
 * - a diff line of a listed case that its entry's `match` covers is not a
 *   failure; it is reported as a "known diff" (console, and the conformance
 *   summary via PENPOT_KNOWN_DIFFS_OUT);
 * - any other diff line still fails the case;
 * - an entry that applies to the instance but sees no matching line fails the
 *   case: the difference is gone, so the entry must go too (the list cannot
 *   rot), unless Penpot itself gives either result (`intermittent`).
 *
 * An entry applies when the instance's frontend version is in `penpot`
 * (space-separated comparators, e.g. `<2.20` or `>=2.19 <2.20`; a non-release
 * frontend such as the devenv's `develop` is newer than every release) and,
 * if set, the oracle's renderer is `renderer`.
 */
import { appendFileSync } from 'node:fs';

export type Renderer = 'wasm' | 'svg' | 'profile';

export interface KnownDiff {
  suite: 'components' | 'components-sync' | 'layout';
  /** Test name (components, components-sync) or case name (layout). */
  case: string;
  /** Layout only: which comparison of the case (`parity` or `edit`). */
  check?: string;
  /** Penpot frontend versions it applies to, e.g. `<2.20`. */
  penpot: string;
  /** Oracle renderer it was seen with; unset = any. */
  renderer?: Renderer;
  /** Diff lines it covers. */
  match: RegExp;
  /** That release does not always differ: seeing no matching line is fine too. */
  intermittent?: true;
  /** One line: why Penpot differs there. */
  reason: string;
}

const AUTOGROW =
  "Penpot <2.20 editor doesn't regrow/rewrap auto-size text on a layout update or content edit (fixed on develop)";
const NESTED_HUG =
  "Penpot <2.20 editor's :layout/update doesn't re-lay out flex boards nested in the updated root (fixed on develop)";

export const KNOWN_DIFFS: KnownDiff[] = [
  {
    suite: 'components-sync',
    case: 'a copy text overridden with a longer text keeps its size when the main changes (nothing re-measures it)',
    penpot: '<2.20',
    match: /^(Pill|Label)\.(width|points\[[12]\]\.x|selrect\.(width|x2))(:|$)/,
    reason:
      "Penpot <2.20 syncs the main's size onto a copy text whose content is overridden and does not measure it again: the hugging copy shrinks around the main's label (2.20 with-own-text-size keeps the copy's own size, as we do)",
  },
  {
    suite: 'layout',
    case: 'hugging column: a sibling grows, a fill wrap board rewraps',
    check: 'edit',
    penpot: '>=2.19.5',
    renderer: 'svg',
    match: /^H(\/F)?\.(height|points\[\d\])(:|$)/,
    reason:
      "Penpot's CLJS layout rewraps the fill wrap board's children once its hugging parent grew but does not hug that board (nor the parent) again in the same update: both keep their old heights until the next edit (we write where that settles)",
  },
  {
    suite: 'layout',
    case: 'hugging column: a sibling grows, a fill wrap board rewraps',
    check: 'edit',
    penpot: '>=2.19.5',
    renderer: 'wasm',
    match: /^H\.(height|points\[\d\])(:|$)/,
    reason:
      "Penpot's WASM layout rewraps the fill board once its hugging parent grew but does not hug that parent again in the same update: it keeps the old height until the next edit (we write where that settles)",
  },
  ...(['parity', 'settled'] as const).map(
    (check): KnownDiff => ({
      suite: 'layout',
      case: 'grid 1fr column > fill wrap row of fill chips with a min width',
      check,
      penpot: '>=2.19.5',
      renderer: 'svg',
      match: /^G\/W(\/chip\d)?\.(x|y|width|height|points\[\d\])(:|$)/,
      reason:
        "Penpot's CLJS layout carries a fill child's shift over to the next wrap line, so a fill wrap board's content (its min in a grid column) follows its own width: the editor grows it on every update and it drifts and rewraps (tens to hundreds of px); we write the state of two updates and keep it (docs/penpot-deviations.md)",
    }),
  ),
  {
    suite: 'components-sync',
    case: 'a move inside the main (the editor syncs it on its next sync)',
    penpot: '<2.20',
    renderer: 'wasm',
    match: /^Dot\.constraints[HV]: null ≠ "(left|top)"$/,
    reason:
      'Penpot <2.20 editor writes default constraints (left/top) on the synced copy of a child moved inside a main; develop leaves them unset',
  },
  {
    // the same editor gap as the WASM entry below: under the SVG renderer
    // (CLJS layout) Penpot <2.20 does not regrow the text either, on the edit
    // check only (its parity check matches)
    suite: 'layout',
    case: 'text grows in a hug button',
    check: 'edit',
    penpot: '<2.20',
    renderer: 'svg',
    match: /^Button(\/label)?\.(width|points\[\d\])/,
    // absent in 3 of 14 runs: there the text is measured in time
    intermittent: true,
    reason: AUTOGROW,
  },
  ...[
    'variants: duplicate a variant set (edit duplicate = the editor duplicate-shapes)',
    'variants: duplicate a set with a name = the editor duplicate-shapes, then rename-variant on the new set',
  ].map(
    (name): KnownDiff => ({
      suite: 'components',
      case: name,
      penpot: '<2.20',
      renderer: 'wasm',
      match: /\.(variantName|variantProperties\[0\]\.value): "Secondary \(1\)" ≠ "Secondary"$/,
      reason:
        "the set duplicated is the one the previous case left: Penpot <2.20 doesn't suffix the variant name its property removal left duplicated (see that case); the duplicate copies it as is on both sides",
    }),
  ),
  {
    suite: 'components',
    case: 'variants: remove a property (dedupe), rename the set, create a set from one component',
    penpot: '<2.20',
    renderer: 'wasm',
    match: /\.variantName: "Secondary \(1\)" ≠ "Secondary"$/,
    reason:
      "Penpot <2.20 editor doesn't suffix a variant name left duplicated by removing a property; develop writes 'Secondary (1)'",
  },
  ...(
    [
      ['parity', 'text grows in a hug button', /^Button(\/label)?\.(width|points\[\d\])/, AUTOGROW],
      [
        'parity',
        'auto-height text in a column rewraps when the board narrows',
        /^Col\/(para|after)\.(y|height|points\[\d\])/,
        AUTOGROW,
      ],
      [
        'parity',
        'planner: instantiate into a flex parent',
        /^Case\/(Chip|Row)(\/[^./]+)?\.(x|y|width|height|points\[\d\])(:|$)/,
        NESTED_HUG,
      ],
      [
        'parity',
        'planner: main enlarged, synced copy re-hugs',
        /^Case\/Pill(\/dot)?\.(x|y|width|height|points\[\d\])(:|$)/,
        NESTED_HUG,
      ],
      [
        'parity',
        'planner: text override on a component copy re-hugs it',
        /^Case\/Tag(\/label)?\.(x|y|width|height|points\[\d\])(:|$)/,
        NESTED_HUG,
      ],
      ['edit', 'text grows in a hug button', /^Button(\/label)?\.(width|points\[\d\])/, AUTOGROW],
      [
        'edit',
        'planner: instantiate into a flex parent',
        /^Case\/Row(\/[^./]+)+\.(x|y|width|height|points\[\d\])(:|$)/,
        NESTED_HUG,
      ],
      [
        'edit',
        'planner: text override on a component copy re-hugs it',
        /^Case\/Tag(\/label)?\.(width|points\[\d\])/,
        AUTOGROW,
      ],
    ] as const
  ).map(
    ([check, name, match, reason]): KnownDiff => ({
      suite: 'layout',
      case: name,
      check,
      penpot: '<2.20',
      renderer: 'wasm',
      match,
      reason,
    }),
  ),
];

type Version = [number, number, number];

/** `2.19.5-1795510585` → [2, 19, 5]; anything else (`develop`, unknown) → null. */
export function parseVersion(v: string | undefined): Version | null {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

function cmp(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/** Whether frontend `version` is in `range` (`<2.20`, `>=2.19 <2.20`, `=2.19.5`). */
export function inRange(version: string | undefined, range: string): boolean {
  const v = parseVersion(version);
  return range
    .trim()
    .split(/\s+/)
    .every((c) => {
      const m = /^(<=|>=|<|>|=)?(\d+(?:\.\d+){0,2})$/.exec(c);
      if (!m) throw new Error(`bad version comparator "${c}" in "${range}"`);
      // A non-release frontend (develop) is newer than every release.
      const d = v ? cmp(v, parseVersion(m[2])!) : 1;
      switch (m[1] ?? '=') {
        case '<':
          return d < 0;
        case '<=':
          return d <= 0;
        case '>':
          return d > 0;
        case '>=':
          return d >= 0;
        default:
          return d === 0;
      }
    });
}

export interface KnownDiffHit {
  suite: string;
  case: string;
  check?: string;
  reason: string;
  lines: string[];
}

export interface KnownDiffTracker {
  /** Entries that apply to this run. */
  readonly active: KnownDiff[];
  /**
   * Remove from `lines` (diff lines of case `name`, comparison `check`) the
   * ones a known diff covers, record them, and return the rest.
   */
  take(name: string, lines: string[], check?: string): string[];
  /**
   * After every comparison of `name`/`check`: one line per applicable known
   * diff that covered nothing, i.e. Penpot no longer differs there.
   */
  gone(name: string, check?: string): string[];
  /**
   * After the suite: one line per applicable entry whose case/check was never
   * compared (`take` / `gone`): a renamed case, or one that lost its edit.
   */
  unchecked(): string[];
}

export function knownDiffs(opts: {
  suite: KnownDiff['suite'];
  version: string | undefined;
  renderer: Renderer;
  list?: KnownDiff[];
  /** JSON lines of every hit (the conformance runner sets PENPOT_KNOWN_DIFFS_OUT). */
  out?: string | undefined;
}): KnownDiffTracker {
  const active = (opts.list ?? KNOWN_DIFFS).filter(
    (k) =>
      k.suite === opts.suite &&
      (!k.renderer || k.renderer === opts.renderer) &&
      inRange(opts.version, k.penpot),
  );
  const seen = new Set<KnownDiff>();
  const looked = new Set<KnownDiff>();
  const of = (name: string, check?: string) => {
    const entries = active.filter((k) => k.case === name && k.check === check);
    for (const k of entries) looked.add(k);
    return entries;
  };
  return {
    active,
    take(name, lines, check) {
      const entries = of(name, check);
      if (!entries.length) return lines;
      const rest: string[] = [];
      const hits = new Map<KnownDiff, string[]>();
      for (const l of lines) {
        const k = entries.find((e) => e.match.test(l));
        if (!k) rest.push(l);
        else hits.set(k, [...(hits.get(k) ?? []), l]);
      }
      for (const [k, covered] of hits) {
        seen.add(k);
        const hit: KnownDiffHit = {
          suite: k.suite,
          case: k.case,
          ...(k.check ? { check: k.check } : {}),
          reason: k.reason,
          lines: covered,
        };
        console.warn(
          `[known diff] ${k.suite} › ${k.check ? `${k.check} ` : ''}${k.case}: ${k.reason}\n  ${covered.slice(0, 4).join('\n  ')}`,
        );
        if (opts.out) appendFileSync(opts.out, `${JSON.stringify(hit)}\n`);
      }
      return rest;
    },
    gone(name, check) {
      return of(name, check)
        .filter((k) => !seen.has(k) && !k.intermittent)
        .map(
          (k) =>
            `known diff gone on Penpot ${opts.version ?? '?'} (remove it from testing/known-diffs.ts): ${k.reason}`,
        );
    },
    unchecked() {
      return active
        .filter((k) => !looked.has(k))
        .map(
          (k) =>
            `known diff never checked (case renamed or without a ${k.check ?? 'comparison'}? fix testing/known-diffs.ts): ${k.suite} › ${k.check ? `${k.check} ` : ''}${k.case}`,
        );
    },
  };
}

/**
 * Whether a vitest suite (what `afterAll` receives) left tests out (skipped,
 * todo, filtered): then an unchecked known diff may just not have run.
 */
export function suiteLeftTestsOut(suite: unknown): boolean {
  type Task = { mode?: string; tasks?: Task[] };
  const walk = (t: Task): boolean =>
    t.mode === 'skip' || t.mode === 'todo' || (t.tasks ?? []).some(walk);
  return walk(suite as Task);
}
