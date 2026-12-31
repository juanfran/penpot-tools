// Reads what penpot-tools depends on from Penpot's Clojure source, and
// compares two of those readings. Used by scripts/penpot-contract.mjs.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const COMMON = 'common/src/app/common/';
const COMMANDS = 'backend/src/app/rpc/commands/';

/** Definitions read whole: label → file and names. */
const DEFINITIONS = {
  feature: [
    'features.cljc',
    [
      'supported-features',
      'default-features',
      'frontend-only-features',
      'backend-only-features',
      'no-migration-features',
      'no-team-inheritable-features',
    ],
  ],
  flags: ['flags.cljc', ['default']],
  migrations: ['files/migrations.cljc', ['available-migrations']],
  'touched groups': ['types/component.cljc', ['sync-attrs']],
  'validation codes': ['files/validate.cljc', ['error-codes']],
};

/**
 * Behaviour we re-implement or load that no schema describes: all the check
 * can say is that these changed.
 */
const WATCHED = {
  'render page': [
    'frontend/resources/templates/render.mustache',
    'frontend/shadow-cljs.edn',
    'frontend/src/app/render.cljs',
  ],
  layout: [
    `${COMMON}geom/modifiers.cljc`,
    `${COMMON}geom/shapes/constraints.cljc`,
    `${COMMON}geom/shapes/flex_layout`,
    `${COMMON}geom/shapes/grid_layout`,
    `${COMMON}geom/shapes/min_size_layout.cljc`,
    `${COMMON}types/shape/layout.cljc`,
    'render-wasm/src/shapes/modifiers',
  ],
  'text measuring': [
    'frontend/src/app/main/ui/shapes/text',
    'frontend/src/app/util/text_svg_position.cljs',
    'render-wasm/src/render/text.rs',
    'render-wasm/src/shapes/fonts.rs',
    'render-wasm/src/shapes/text.rs',
  ],
};

/** Clojure source without comments, whitespace runs as one space. */
function normalize(source) {
  // a string, a character literal, a comment, or whitespace
  return source
    .replace(/"(?:\\.|[^"\\])*"|\\(?:[a-z]+|.)|;[^\n]*|\s+/gs, (m) =>
      m.startsWith('"') || m.startsWith('\\') ? m : ' ',
    )
    .replace(/ {2,}/g, ' ');
}

/** The balanced form that starts at `start` of a normalized source. */
function formAt(text, start) {
  let depth = 0;
  const token = /"(?:\\.|[^"\\])*"|\\(?:[a-z]+|.)|[([{]|[)\]}]/gs;
  token.lastIndex = start;
  for (let m; (m = token.exec(text)); ) {
    if ('([{'.includes(m[0])) depth++;
    else if (')]}'.includes(m[0]) && --depth === 0) return text.slice(start, token.lastIndex);
  }
  return text.slice(start);
}

/** Every `(def name …)` of a source: name → value, without metadata nor docstring. */
function definitions(source) {
  const text = normalize(source);
  const out = new Map();
  for (const m of text.matchAll(/\(def (?:\^\S+ )*([^\s()]+) (?:"(?:\\.|[^"\\])*" (?!\)))?/g)) {
    const form = formAt(text, m.index);
    out.set(m[1], form.slice(m[0].length, -1).trim());
  }
  return out;
}

/** Schemas of the hosted service's organizations, which nothing of ours touches. */
const IGNORED = /^types\/(?:organization|nitrate)/;

/** A schema with the ones it names in the same file, so a change in any of them shows. */
function expand(name, defs, seen = new Set()) {
  if (!defs.has(name) || seen.has(name)) return '';
  seen.add(name);
  const value = defs.get(name);
  const nested = [...value.matchAll(/(?<![\w/:-])schema:[\w-]+/g)]
    .map(([inner]) => [inner, expand(inner, defs, seen)])
    .filter(([, text]) => text)
    .map(([inner, text]) => ` where ${inner} = ${text}`);
  return value + nested.join('');
}

/** command → its parameters' schema. */
function commandParams(source) {
  const text = normalize(source);
  const defs = definitions(source);
  const out = {};
  for (const m of text.matchAll(/\(sv\/defmethod ::([\w-]+)/g)) {
    const form = formAt(text, m.index);
    const at = /::sm\/params /.exec(form);
    const rest = at && form.slice(at.index + at[0].length);
    if (!rest) out[m[1]] = 'no parameters';
    else if (/^[[({]/.test(rest)) out[m[1]] = formAt(rest, 0);
    else {
      const name = /^[^\s})]+/.exec(rest)[0];
      out[m[1]] = expand(name, defs) || name;
    }
  }
  return out;
}

/**
 * What we depend on at one version of Penpot: name → text. `files` maps each
 * path of the tree to its hash, `read` gives a file's text.
 */
export function readContract({ files, read }) {
  const out = {};
  for (const [label, [file, names]] of Object.entries(DEFINITIONS)) {
    const defs = definitions(read(COMMON + file));
    for (const name of names) if (defs.has(name)) out[`${label} ${name}`] = defs.get(name);
  }
  const paths = [...files.keys()];
  for (const file of paths) {
    if (file.startsWith(COMMANDS))
      for (const [name, params] of Object.entries(commandParams(read(file))))
        out[`command ${name}`] = params;
    const common = file.startsWith(COMMON) && file.slice(COMMON.length);
    if (
      common &&
      (common === 'files/changes.cljc' || common.startsWith('types/')) &&
      !IGNORED.test(common)
    )
      for (const [name, value] of definitions(read(file)))
        if (name.startsWith('schema:')) out[`schema ${common} ${name.slice(7)}`] = value;
  }
  for (const [topic, watched] of Object.entries(WATCHED))
    for (const file of paths)
      if (watched.some((w) => file === w || file.startsWith(`${w}/`) || file === `${w}.rs`))
        out[`file (${topic}) ${file}`] = files.get(file);
  if (!Object.keys(out).some((key) => key.startsWith('command ')))
    throw new Error(`no commands found in ${COMMANDS}: did Penpot move them?`);
  return out;
}

/**
 * The Penpot commands our code names: every literal that is the name of one in
 * any of `contracts`. Give the snapshot's too, or one gone from Penpot is missed.
 */
export function usedCommands(repo, contracts) {
  const known = new Set(
    contracts
      .flatMap(Object.keys)
      .filter((k) => k.startsWith('command '))
      .map((k) => k.slice(8)),
  );
  const used = new Set();
  for (const root of ['packages', 'apps'])
    for (const pkg of fs.readdirSync(path.join(repo, root))) {
      const src = path.join(repo, root, pkg, 'src');
      if (!fs.existsSync(src)) continue;
      for (const file of fs.readdirSync(src, { recursive: true })) {
        if (!/\.tsx?$/.test(file) || /\.test\.|conformance|testing\//.test(file)) continue;
        const text = fs.readFileSync(path.join(src, file), 'utf8');
        for (const [, name] of text.matchAll(/['"`/]([a-z]+(?:-[a-z0-9]+)+)(?=['"`?])/g))
          if (known.has(name)) used.add(name);
      }
    }
  return used;
}

/** Words added and removed from `before` to `after`, in order (longest common subsequence). */
export function wordDiff(before, after) {
  // without brackets: one more level of nesting would show as a change of every word around it
  const words = (text) => text.split(/[\s()[\]{}]+/).filter(Boolean);
  const a = words(before);
  const b = words(after);
  const len = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const removed = [];
  const added = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) [i, j] = [i + 1, j + 1];
    else if (j === b.length || (i < a.length && len[i + 1][j] >= len[i][j + 1]))
      removed.push(a[i++]);
    else added.push(b[j++]);
  }
  return { removed: removed.join(' '), added: added.join(' ') };
}

/** The texts of a snapshot entry: a list, or `{values, why}` when it is known on purpose. */
export const acceptedValues = (entry) => (Array.isArray(entry) ? entry : (entry?.values ?? [null]));

/** What a contract has that is not `accepted` (name → snapshot entry, null = absent). */
export function diffContracts(accepted, contract, used) {
  const out = [];
  for (const key of [...new Set([...Object.keys(accepted), ...Object.keys(contract)])].sort()) {
    if (key.startsWith('command ') && !used.has(key.slice(8))) continue;
    const before = acceptedValues(accepted[key]);
    const after = contract[key] ?? null;
    if (!before.includes(after)) out.push({ key, before: before[0], after });
  }
  return out;
}

const MAX_WORDS = 400;

function describe({ key, before, after }) {
  const code = (text) => {
    const shown = `\`${text.replaceAll('`', "'").slice(0, MAX_WORDS)}\``;
    if (text.length <= MAX_WORDS) return shown;
    // the hash makes a further change of the part left out show
    const hash = createHash('sha1').update(text).digest('hex').slice(0, 8);
    return `${shown}… (${text.length} characters, ${hash})`;
  };
  if (after === null) return `- **${key}**: gone`;
  if (before === null) return `- **${key}**: new`;
  if (key.startsWith('file ')) return `- ${key.slice(5)}`;
  const { removed, added } = wordDiff(before, after);
  return `- **${key}**${removed ? `\n  - removed ${code(removed)}` : ''}${added ? `\n  - added ${code(added)}` : ''}`;
}

/** Markdown for the differences of each ref; empty when there are none. */
export function renderReport(diffs, { since }) {
  const sections = diffs
    .filter(([, diff]) => diff.length)
    .map(([ref, diff]) => {
      const files = diff.filter((d) => d.key.startsWith('file '));
      const rest = diff.filter((d) => !d.key.startsWith('file '));
      return [
        `## Penpot ${ref}`,
        '',
        `[What changed](https://github.com/penpot/penpot/compare/${since}...${ref}) since ${since.slice(0, 12)}.`,
        '',
        ...rest.map(describe),
        ...(files.length
          ? [
              '',
              'Files we re-implement or load that changed (read them):',
              '',
              ...files.map(describe),
            ]
          : []),
      ].join('\n');
    });
  if (!sections.length) return '';
  return [
    ...sections,
    'When each one is handled, or does not matter: `node scripts/penpot-contract.mjs --update` and commit the snapshot (docs/development.md).',
  ]
    .join('\n\n')
    .slice(0, 60_000);
}

/** Each `- **name**` line of a report with the lines under it. */
const entries = (body) => body.match(/^- \*\*.*(?:\n {2}- .*)*/gm) ?? [];

/**
 * One issue at a time: what to do with the `last` one given today's report.
 * `closedByBot`: this check closed it, so the same differences are back; a
 * person who closes it has seen them.
 */
export function issueAction(last, body) {
  const open = last?.state === 'OPEN';
  if (!body) return { type: open ? 'close' : 'nothing' };
  const before = last?.body.replaceAll('\r\n', '\n').trim();
  if (before === body.trim() && !last.closedByBot) return { type: 'nothing' };
  if (!open) return { type: 'create' };
  // Editing an issue notifies nobody: say what is new, except files that change every week.
  const known = new Set(entries(before));
  const news = entries(body).filter((entry) => !known.has(entry));
  return { type: 'update', comment: news.length ? `New:\n\n${news.join('\n')}` : undefined };
}

/** The highest version of a `git ls-remote --tags`; a release beats its candidates. */
export function newestTag(lsRemote) {
  const versions = [...lsRemote.matchAll(/refs\/tags\/((\d+)\.(\d+)\.(\d+)(?:-RC(\d+))?)$/gm)].map(
    ([, tag, ...n]) => ({ tag, n: n.map((x) => (x === undefined ? Infinity : Number(x))) }),
  );
  versions.sort((a, b) => {
    const i = a.n.findIndex((x, k) => x !== b.n[k]);
    return i < 0 ? 0 : b.n[i] - a.n[i];
  });
  if (!versions.length) throw new Error('no version tags');
  return versions[0].tag;
}
