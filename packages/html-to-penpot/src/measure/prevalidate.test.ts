import { describe, expect, it } from 'vitest';
import { prevalidateHtml } from './prevalidate';

describe('prevalidateHtml', () => {
  it('errors on empty fragment', () => {
    const errors = prevalidateHtml('');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]!).toContain('Empty HTML');
  });

  it('errors on whitespace-only fragment', () => {
    const errors = prevalidateHtml('   \n\n  \t  ');
    expect(errors.length).toBeGreaterThan(0);
  });

  it('errors on a comment-only fragment', () => {
    const errors = prevalidateHtml('<!-- empty -->');
    expect(errors.length).toBeGreaterThan(0);
  });

  it('errors on text-only fragment (no element wrapper)', () => {
    const errors = prevalidateHtml('Just some text');
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]!).toContain('no element');
  });

  it('passes a fragment with at least one element', () => {
    const errors = prevalidateHtml('<div style="width:200px">x</div>');
    expect(errors).toEqual([]);
  });

  it('strips the document wrapper before checking', () => {
    const errors = prevalidateHtml(
      '<!DOCTYPE html><html><body><div data-name="Card">x</div></body></html>',
    );
    expect(errors).toEqual([]);
  });
});
