import { describe, expect, it } from 'vitest';
import { unstyledUtilityClasses } from './utility-classes.ts';

describe('unstyledUtilityClasses', () => {
  it('names Tailwind utilities no <style> rule selects', () => {
    const w = unstyledUtilityClasses(
      '<div class="w-[260px] h-10 bg-red-500 flex card"><span class="md:text-lg">hi</span></div>',
    );
    expect(w).toMatch(/style nothing/);
    expect(w).toContain(': w-[260px] h-10 bg-red-500 flex md:text-lg.');
    // a plain class only names the layer
    expect(w).not.toContain('card');
  });

  it('a class a <style> rule selects (escaped or not) is fine; no class, no warning', () => {
    expect(
      unstyledUtilityClasses(
        '<div class="w-[260px] flex w260"></div><style>.w-\\[260px\\]{width:260px} .flex{display:flex} .w260{width:260px}</style>',
      ),
    ).toBeUndefined();
    expect(
      unstyledUtilityClasses('<div class="card hero" style="width:260px"></div>'),
    ).toBeUndefined();
    // `.flex-1` does not select `flex`
    expect(
      unstyledUtilityClasses('<div class="flex"></div><style>.flex-1{flex:1}</style>'),
    ).toMatch(/: flex\./);
  });
});
