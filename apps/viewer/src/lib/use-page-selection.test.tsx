// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { usePageSelection, useRecordSelection, type ViewerSelection } from './use-page-selection';

/** The workspace route's selection wiring: a layer chosen per page, recorded for the MCP. */
function Harness(props: {
  fileId: string;
  pageId: string;
  sent: ViewerSelection[];
  expose: (select: (id: string | undefined) => void) => void;
}) {
  const [selected, select] = usePageSelection(props.fileId, props.pageId);
  props.expose(select);
  useRecordSelection(
    { fileId: props.fileId, pageId: props.pageId, shapeId: selected, teamId: 't' },
    send(props.sent),
  );
  return <span data-testid="shown">{selected ?? 'none'}</span>;
}
const senders = new WeakMap<ViewerSelection[], (s: ViewerSelection) => void>();
const send = (sent: ViewerSelection[]) => {
  let f = senders.get(sent);
  if (!f) senders.set(sent, (f = (s: ViewerSelection) => void sent.push(s)));
  return f;
};

function mount(pageId: string, sent: ViewerSelection[]) {
  let select: (id: string | undefined) => void = () => {};
  const ui = (p: string) => (
    <StrictMode>
      <Harness fileId="f" pageId={p} sent={sent} expose={(s) => (select = s)} />
    </StrictMode>
  );
  const r = render(ui(pageId));
  return {
    select: (id: string | undefined) => act(() => select(id)),
    goTo: (p: string) => act(() => r.rerender(ui(p))),
    shown: () => r.getByTestId('shown').textContent,
  };
}

afterEach(cleanup);

describe('workspace selection (StrictMode: effects run twice)', () => {
  it('a (re)load records what the UI shows: no layer, never one it does not show', () => {
    const sent: ViewerSelection[] = [];
    const v = mount('p1', sent);
    expect(v.shown()).toBe('none');
    // twice in StrictMode, the same both times (the server finds the second unchanged)
    expect(sent.length).toBeGreaterThanOrEqual(1);
    for (const s of sent) expect(s).toEqual({ fileId: 'f', pageId: 'p1', teamId: 't' });
  });

  it('a chosen layer is recorded, and clearing it is too', () => {
    const sent: ViewerSelection[] = [];
    const v = mount('p1', sent);
    v.select('s1');
    expect(sent.at(-1)).toEqual({ fileId: 'f', pageId: 'p1', shapeId: 's1', teamId: 't' });
    v.select(undefined);
    expect(sent.at(-1)).toEqual({ fileId: 'f', pageId: 'p1', teamId: 't' });
  });

  it('another page (a Link: no remount) drops the layer before anything is recorded', () => {
    const sent: ViewerSelection[] = [];
    const v = mount('p1', sent);
    v.select('s1');
    const before = sent.length;
    v.goTo('p2');
    expect(v.shown()).toBe('none');
    const after = sent.slice(before);
    expect(after.length).toBeGreaterThanOrEqual(1);
    for (const s of after) expect(s).toEqual({ fileId: 'f', pageId: 'p2', teamId: 't' });
    // and back: the old layer does not come back by itself
    v.goTo('p1');
    expect(v.shown()).toBe('none');
  });
});
