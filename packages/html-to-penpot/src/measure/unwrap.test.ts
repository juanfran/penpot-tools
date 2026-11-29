import { describe, expect, it } from 'vitest';
import { headWarnings, unwrapDocument } from './headless';

describe('unwrapDocument', () => {
  it('returns a fragment unchanged', () => {
    const html = '<div data-name="Card" style="width:100px;height:100px;">x</div>';
    expect(unwrapDocument(html)).toBe(html);
  });

  it('strips DOCTYPE / html / body wrappers and returns the body inner', () => {
    const html = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;">
<div data-name="Card">x</div>
</body>
</html>`;
    expect(unwrapDocument(html)).toBe('<div data-name="Card">x</div>');
  });

  it('strips <html> when there is no <body>', () => {
    const html = '<html><div>x</div></html>';
    expect(unwrapDocument(html)).toBe('<div>x</div>');
  });

  it('handles uppercase tags', () => {
    const html = '<!DOCTYPE HTML><HTML><BODY><div>x</div></BODY></HTML>';
    expect(unwrapDocument(html)).toBe('<div>x</div>');
  });

  it('preserves nested body-like text inside attributes', () => {
    // Defensive: a fragment that *mentions* "body" in a data attribute should
    // not be misinterpreted.
    const html = '<div data-tag="body">x</div>';
    expect(unwrapDocument(html)).toBe(html);
  });

  it('keeps <head> <style> blocks in front of the body content', () => {
    const html = `<!doctype html><html><head><title>t</title><style>.a{color:red}</style>
<style media="screen">.b{width:1px}</style></head><body><div class="a">x</div></body></html>`;
    expect(unwrapDocument(html)).toBe(
      '<style>.a{color:red}</style>\n<style media="screen">.b{width:1px}</style>\n<div class="a">x</div>',
    );
  });

  it('keeps <head> styles and drops the rest of <head> when there is no <body>', () => {
    const html = '<html><head><title>t</title><style>.a{}</style></head><div>x</div></html>';
    expect(unwrapDocument(html)).toBe('<style>.a{}</style>\n<div>x</div>');
  });
});

describe('headWarnings', () => {
  it('reports external stylesheets in <head>, nothing else', () => {
    expect(headWarnings('<div>x</div>')).toEqual([]);
    expect(
      headWarnings('<html><head><link rel="icon" href="f.ico"><style>.a{}</style></head></html>'),
    ).toEqual([]);
    expect(
      headWarnings(
        '<html><head><link rel="stylesheet" href="a.css"><link href=\'b.css\' rel=\'preload stylesheet\'></head></html>',
      ),
    ).toEqual([
      'Ignored 2 external stylesheet(s) in <head> (a.css, b.css): the importer loads no external CSS. Put the rules in a <style> block or inline styles.',
    ]);
  });
});
