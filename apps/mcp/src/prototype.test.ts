import { describe, expect, it } from 'vitest';
import { prototypeSection } from './prototype.ts';

const ROOT = '00000000-0000-0000-0000-000000000000';
const board = (id: string, name: string, parentId = ROOT) => ({
  id,
  name,
  type: 'frame',
  parentId,
  frameId: parentId,
  shapes: [] as string[],
});

function page() {
  const home = board('home', 'Home');
  const checkout = board('checkout', 'Checkout');
  const buy = { ...board('buy', 'Buy', 'home'), type: 'rect' };
  const site = { ...board('site', 'Site', 'home'), type: 'rect' };
  home.shapes = ['buy', 'site'];
  (buy as Record<string, unknown>)['interactions'] = [
    { eventType: 'click', actionType: 'navigate', destination: 'checkout', preserveScroll: false },
  ];
  // an open-url keeps a stale destination after an action change in Penpot
  (site as Record<string, unknown>)['interactions'] = [
    { eventType: 'click', actionType: 'open-url', url: 'http://a.b', destination: 'checkout' },
  ];
  const root = { ...board(ROOT, 'Root'), shapes: ['home', 'checkout'] };
  return { objects: { [ROOT]: root, home, checkout, buy, site } };
}

describe('prototypeSection (get_html ## Prototype)', () => {
  it('numbers every interaction, a single one too (#0 = index for update/remove)', () => {
    const out = prototypeSection(page());
    expect(out).toMatch(/Interactions \(`#k` = index/);
    expect(out).toMatch(/"Buy" buy #0: click → navigate "Checkout"/);
    expect(out).toMatch(/"Site" site #0: click → open-url http:\/\/a\.b/);
  });

  it('a stale destination (open-url) is not a link into the board', () => {
    const out = prototypeSection(page(), { scopeId: 'checkout' });
    expect(out).toMatch(/Links into it from elsewhere:\n- "Buy" buy: click → navigate/);
    expect(out).not.toMatch(/"Site"/);
  });
});
