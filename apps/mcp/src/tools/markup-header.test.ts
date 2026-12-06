import { describe, expect, it } from 'vitest';
import { keepRootPlace } from './markup-header.ts';

describe('keepRootPlace (header-less patch, target = the root data-id)', () => {
  it('drops the page placement of a top-level board cut out of page markup', () => {
    const r = keepRootPlace(
      `<!-- Editable markup of page "Page 1" -->\n<div data-id="a" data-name="Solo" style="position:absolute;top:0px;left:0px;width:200px;height:100px;background-color:#aabbcc;transform:translate(300px, 150px);font-family:sourcesanspro">\n <div data-id="b" style="width:fit-content"></div>\n</div>`,
    );
    expect(r.dropped).toEqual([
      'position:absolute',
      'top:0px',
      'left:0px',
      'transform:translate(300px, 150px)',
    ]);
    expect(r.markup).toContain(
      'style="position:relative;width:200px;height:100px;background-color:#aabbcc;font-family:sourcesanspro"',
    );
    // children untouched
    expect(r.markup).toContain('<div data-id="b" style="width:fit-content"></div>');
  });

  it('drops the parent offsets of a nested layer, keeps its children and other transforms', () => {
    const r = keepRootPlace(
      `<div data-id="i" data-name="Inner" style="position:absolute;left:30px;top:40px;width:120px;height:80px;transform:translate(5px, 0) rotate(10deg);background-image:url('data:image/png;base64,AAA=')">\n  <div data-id="d" style="position:absolute;left:10px;top:10px"></div>\n </div>`,
    );
    expect(r.dropped).toEqual([
      'position:absolute',
      'left:30px',
      'top:40px',
      'transform:translate(5px, 0)',
    ]);
    expect(r.markup).toContain(
      `style="position:relative;width:120px;height:80px;transform:rotate(10deg);background-image:url('data:image/png;base64,AAA=')"`,
    );
    expect(r.markup).toContain('<div data-id="d" style="position:absolute;left:10px;top:10px">');
  });

  it('leaves target markup (position:relative, no offsets) as it is', () => {
    const m = `<div data-id="a" style="position:relative;width:10px">x</div>`;
    expect(keepRootPlace(m)).toEqual({ markup: m, dropped: [] });
  });
});
