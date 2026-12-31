// @vitest-environment jsdom
import type { PenpotSelection } from '@penpot-tools/local-state';
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useWorkspaceSelection } from './use-page-selection';

/** The workspace route's hook, as the route uses it, under StrictMode (effects run twice on mount). */
function mount(pageId: string) {
  const sent: PenpotSelection[] = [];
  const send = (s: PenpotSelection) => void sent.push(s);
  let select: (id: string | undefined) => void = () => {};
  function Workspace({ pageId: p }: { pageId: string }) {
    const [selected, set] = useWorkspaceSelection({ fileId: 'f', pageId: p, teamId: 't' }, send);
    select = set;
    return <span data-testid="shown">{selected ?? 'none'}</span>;
  }
  const ui = (p: string) => (
    <StrictMode>
      <Workspace pageId={p} />
    </StrictMode>
  );
  const r = render(ui(pageId));
  return {
    sent,
    select: (id: string | undefined) => act(() => select(id)),
    goTo: (p: string) => act(() => r.rerender(ui(p))),
    shown: () => r.getByTestId('shown').textContent,
  };
}

afterEach(cleanup);

describe('workspace selection (StrictMode: effects run twice)', () => {
  it('a (re)load records what the UI shows, no layer: twice, the same (the server finds the second unchanged)', () => {
    const v = mount('p1');
    expect(v.shown()).toBe('none');
    expect(v.sent).toEqual([
      { fileId: 'f', pageId: 'p1', teamId: 't' },
      { fileId: 'f', pageId: 'p1', teamId: 't' },
    ]);
  });

  it('a chosen layer is recorded once, and clearing it is too', () => {
    const v = mount('p1');
    v.sent.length = 0;
    v.select('s1');
    expect(v.sent).toEqual([{ fileId: 'f', pageId: 'p1', shapeId: 's1', teamId: 't' }]);
    v.select(undefined);
    expect(v.sent.at(-1)).toEqual({ fileId: 'f', pageId: 'p1', teamId: 't' });
    expect(v.sent).toHaveLength(2);
  });

  it('another page (a Link: no remount) drops the layer before anything is recorded', () => {
    const v = mount('p1');
    v.select('s1');
    v.sent.length = 0;
    v.goTo('p2');
    expect(v.shown()).toBe('none');
    expect(v.sent).toEqual([{ fileId: 'f', pageId: 'p2', teamId: 't' }]);
    // and back: the old layer does not come back by itself
    v.goTo('p1');
    expect(v.shown()).toBe('none');
    expect(v.sent.at(-1)).toEqual({ fileId: 'f', pageId: 'p1', teamId: 't' });
  });
});
