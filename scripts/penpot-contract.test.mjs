import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  diffContracts,
  issueAction,
  newestTag,
  readContract,
  renderReport,
  usedCommands,
} from './lib/penpot-contract.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const COMMON = 'common/src/app/common/';
const UPDATE = 'backend/src/app/rpc/commands/files_update.clj';

const penpot = (texts) =>
  readContract({
    files: new Map(Object.entries(texts).map(([file, text]) => [file, `hash of ${text}`])),
    read: (file) => texts[file] ?? '',
  });

const V1 = {
  [UPDATE]: `
    (def ^:private schema:row [:map [:id ::sm/uuid]]) ; a ( in a comment
    (def ^:private
      schema:update-file
      "Says \\"(\\" in its docstring"
      [:map [:revn ::sm/int] [:rows [:vector schema:row]]])
    (sv/defmethod ::update-file
      {::doc/added "1.17"
       ::sm/params schema:update-file}
      [_ _] (str \\( "("))
    (sv/defmethod ::get-other {::sm/params [:map]} [_ _])`,
  [`${COMMON}files/validate.cljc`]: '(def error-codes #{:root-not-found})',
  'render-wasm/src/shapes/modifiers.rs': 'fn a() {}',
};
const V2 = {
  ...V1,
  [UPDATE]:
    '(sv/defmethod ::update-file "Retired." {} [_ _]) (sv/defmethod ::update-file-v2 {} [_ _])',
  [`${COMMON}files/validate.cljc`]: '(def error-codes #{:root-not-found :duplicate-ref})',
  'render-wasm/src/shapes/modifiers.rs': 'fn b() {}',
};

const accepted = Object.fromEntries(Object.entries(penpot(V1)).map(([k, v]) => [k, [v]]));

describe('penpot contract', () => {
  it('reads parameters with the schemas they name', () => {
    expect(penpot(V1)['command update-file']).toBe(
      '[:map [:revn ::sm/int] [:rows [:vector schema:row]]] where schema:row = [:map [:id ::sm/uuid]]',
    );
  });

  it('reports a retired command, though its name is still there, and nothing we do not call', () => {
    const diff = diffContracts(accepted, penpot(V2), new Set(['update-file']));
    expect(diff.map((d) => d.key)).toEqual([
      'command update-file',
      'file (layout) render-wasm/src/shapes/modifiers.rs',
      'validation codes error-codes',
    ]);
    const report = renderReport([['develop', diff]], { since: '1.0.0' });
    expect(report).toContain('added `no parameters`');
    expect(report).toContain('added `:duplicate-ref`');
    expect(report).toContain('- (layout) render-wasm/src/shapes/modifiers.rs');
  });

  it('is silent for what the snapshot accepted from either ref', () => {
    expect(diffContracts(accepted, penpot(V1), new Set(['update-file']))).toEqual([]);
    expect(renderReport([['develop', []]], { since: '1.0.0' })).toBe('');
  });

  it('reports a command we call that is gone from every ref, known from the snapshot', () => {
    const { 'command update-file': _, ...gone } = penpot(V1);
    const used = usedCommands(REPO, [gone, accepted]);
    const diff = diffContracts(accepted, gone, used);
    expect(renderReport([['develop', diff]], { since: '1.0.0' })).toContain(
      '- **command update-file**: gone',
    );
  });

  it('refuses a ref in which it finds no commands', () => {
    expect(() => penpot({ ...V1, [UPDATE]: '' })).toThrow('no commands found');
  });

  it('accepts a value known on purpose, and only that one', () => {
    const known = { 'command update-file': { values: ['no parameters'], why: 'retired' } };
    const used = new Set(['update-file']);
    const diff = (value) => diffContracts(known, { 'command update-file': value }, used);
    expect(diff('no parameters')).toEqual([]);
    expect(diff('[:map]')).toMatchObject([{ before: 'no parameters', after: '[:map]' }]);
  });

  it('finds the commands our code calls', () => {
    const contract = { 'command update-file': '', 'command get-teams': '', 'command no-such': '' };
    expect([...usedCommands(REPO, [contract])].sort()).toEqual(['get-teams', 'update-file']);
  });

  it('keeps one issue', () => {
    const open = { state: 'OPEN', body: '- **a**: gone\r\n' };
    expect(issueAction(undefined, '- **a**: gone')).toEqual({ type: 'create' });
    expect(issueAction(open, '- **a**: gone')).toEqual({ type: 'nothing' });
    expect(issueAction({ ...open, state: 'CLOSED' }, '- **a**: gone')).toEqual({ type: 'nothing' });
    expect(issueAction({ ...open, state: 'CLOSED' }, '- **b**: gone')).toEqual({ type: 'create' });
    expect(issueAction(open, '- **a**: gone\n- **b**: gone\n- (layout) x')).toEqual({
      type: 'update',
      comment: 'New:\n\n- **b**: gone',
    });
    const closed = { ...open, state: 'CLOSED', closedByBot: true };
    expect(issueAction(closed, '- **a**: gone')).toEqual({ type: 'create' });
    expect(issueAction(open, '')).toEqual({ type: 'close' });
    expect(issueAction(undefined, '')).toEqual({ type: 'nothing' });
  });

  it('comments a further change of something already listed', () => {
    const report = (after) =>
      renderReport([['develop', [{ key: 'schema x', before: ':a', after }]]], { since: '1.0.0' });
    const last = { state: 'OPEN', body: report(':a :b').replaceAll('\n', '\r\n') };
    expect(issueAction(last, report(':a :b :c')).comment).toBe(
      'New:\n\n- **schema x**\n  - added `:b :c`',
    );
    const long = ':b '.repeat(200);
    expect(
      issueAction({ ...last, body: report(`:a ${long}:c`) }, report(`:a ${long}:d`)).comment,
    ).toContain('**schema x**');
  });

  it('takes the highest version, not the last one tagged', () => {
    const tags = ['2.19.6', '2.20.2', '2.21.0-RC1', '2.9.9', 'weekly-1'];
    const list = (l) => l.map((t) => `abc\trefs/tags/${t}`).join('\n');
    expect(newestTag(list(tags))).toBe('2.21.0-RC1');
    expect(newestTag(list([...tags, '2.21.0', '2.21.0-RC10']))).toBe('2.21.0');
  });
});
