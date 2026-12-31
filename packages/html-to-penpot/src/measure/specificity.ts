/**
 * In-page helpers over a rule's selector, for the scripts that look up which
 * declaration wins (`walk.ts`, `tops.ts`, `form-controls.ts`). A string, like
 * `WALKER_SOURCE`:
 *
 * - `splitSelectors(text)`: a selector list at its top-level commas;
 * - `specificity(sel)`: ids · 10000 + classes · 100 + tags. As in CSS,
 *   `:where()` weighs nothing and `:is()` / `:not()` / `:has()` weigh their
 *   heaviest argument.
 */
export const SPECIFICITY_SOURCE = String.raw`
  function splitSelectors(text) {
    const out = []; let depth = 0; let cur = '';
    for (const ch of text) {
      if (ch === '(' || ch === '[') depth++;
      if (ch === ')' || ch === ']') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }
  function specificity(sel) {
    let s = sel; let held = 0;
    for (let m; (m = /:(where|is|not|has)\(/.exec(s)); ) {
      const from = m.index + m[0].length;
      let end = from;
      for (let depth = 1; end < s.length && depth > 0; end++)
        depth += s[end] === '(' ? 1 : s[end] === ')' ? -1 : 0;
      if (m[1] !== 'where') held += Math.max(0, ...splitSelectors(s.slice(from, end - 1)).map(specificity));
      s = s.slice(0, m.index) + s.slice(end);
    }
    // the argument of any other (:nth-child(odd)) is not a tag
    s = s.replace(/(:[\w-]+)\([^()]*\)/g, '$1');
    const ids = (s.match(/#[\w-]+/g) || []).length;
    const cls = (s.match(/(\.[\w-]+|\[[^\]]*\]|:[\w-]+)/g) || []).length;
    const tags = (s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]*\]|:[\w-]+/g, ' ').match(/[a-zA-Z][\w-]*/g) || []).length;
    return held + ids * 10000 + cls * 100 + tags;
  }`;
