/**
 * Form controls draw content no DOM node holds (a placeholder, the selected
 * option and its arrow, a checkbox's box and tick): imported as they are, an
 * input was an empty box and a checkbox an invisible 13×13 rect. Before the
 * walk each control is replaced by a `div` drawn the same way, at the size
 * and place Chromium gave the control:
 *
 * - text inputs / textarea: the box (padding, border, background, radius,
 *   shadow) holding a text: the value, else the placeholder in the
 *   placeholder's colour;
 * - select: the selected option's text and a `▾` arrow at the end;
 * - checkbox / radio: a bordered box (round for a radio), filled with the
 *   accent colour and a white tick / dot when checked;
 * - submit / reset / button inputs: their value as the label.
 *
 * `hidden`, `file`, `range`, `color` and `image` inputs are left alone.
 * Returns how many controls were replaced. A string, like `WALKER_SOURCE`.
 */
export const FORM_CONTROLS_SOURCE = String.raw`(() => {
  const BOX = ['margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
    'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
    'background-color', 'background-image', 'box-shadow', 'opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'letter-spacing', 'color',
    'text-align', 'vertical-align', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-self', 'justify-self', 'order', 'position', 'top', 'right', 'bottom', 'left', 'z-index', 'visibility',
    'grid-row-start', 'grid-row-end', 'grid-column-start', 'grid-column-end'];
  const SKIP = ['hidden', 'file', 'range', 'color', 'image'];
  let n = 0;
  for (const el of Array.from(document.querySelectorAll('input, textarea, select'))) {
    const tag = el.tagName.toLowerCase();
    const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : tag;
    if (SKIP.includes(type)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') continue;
    const r = el.getBoundingClientRect();
    const box = document.createElement('div');
    for (const p of BOX) box.style.setProperty(p, cs.getPropertyValue(p));
    box.style.setProperty('box-sizing', 'border-box');
    box.style.setProperty('width', r.width + 'px');
    box.style.setProperty('height', r.height + 'px');
    box.style.setProperty('flex-shrink', '0');
    box.style.setProperty('overflow', 'hidden');
    box.style.setProperty('display', cs.display.indexOf('inline') === 0 ? 'inline-flex' : 'flex');
    box.style.setProperty('align-items', tag === 'textarea' ? 'flex-start' : 'center');
    for (const a of Array.from(el.attributes))
      if (a.name.indexOf('data-') === 0 || a.name === 'id' || a.name === 'class') box.setAttribute(a.name, a.value);
    if (!box.hasAttribute('data-name')) {
      const label = el.getAttribute('name') || el.getAttribute('aria-label') || el.getAttribute('placeholder');
      box.setAttribute('data-name', type === 'checkbox' || type === 'radio' ? (type === 'radio' ? 'Radio' : 'Checkbox') : (label ? label.slice(0, 40) : tag === 'input' ? 'Input' : tag[0].toUpperCase() + tag.slice(1)));
    }
    const text = (s, color, extra) => {
      const t = document.createElement('span');
      t.textContent = s;
      t.style.setProperty('white-space', tag === 'textarea' ? 'pre-wrap' : 'nowrap');
      t.style.setProperty('color', color);
      t.style.setProperty('line-height', cs.lineHeight === 'normal' ? 'normal' : cs.lineHeight);
      if (extra) for (const k of Object.keys(extra)) t.style.setProperty(k, extra[k]);
      box.appendChild(t);
      return t;
    };
    if (type === 'checkbox' || type === 'radio') {
      const checked = el.checked;
      const accent = cs.accentColor && cs.accentColor !== 'auto' ? cs.accentColor : '#0075ff';
      const visible = (k) => parseFloat(cs.getPropertyValue('border-' + k + '-width')) > 0 && cs.getPropertyValue('border-' + k + '-style') !== 'none';
      if (!['top', 'right', 'bottom', 'left'].some(visible))
        box.style.setProperty('border', '1px solid ' + (checked ? accent : '#767676'));
      if (cs.backgroundColor === 'rgba(0, 0, 0, 0)') box.style.setProperty('background-color', checked ? accent : '#ffffff');
      box.style.setProperty('border-radius', type === 'radio' ? '50%' : cs.borderTopLeftRadius !== '0px' ? cs.borderTopLeftRadius : '2px');
      box.style.setProperty('justify-content', 'center');
      box.style.setProperty('padding', '0');
      if (checked) {
        if (type === 'radio') {
          const dot = document.createElement('div');
          dot.setAttribute('data-name', 'Dot');
          dot.style.cssText = 'width:40%;height:40%;border-radius:50%;background:#ffffff;flex-shrink:0';
          box.style.setProperty('background-color', '#ffffff');
          box.style.setProperty('border', '1px solid ' + accent);
          dot.style.setProperty('background', accent);
          box.appendChild(dot);
        } else text('✓', '#ffffff', { 'font-size': Math.max(8, Math.round(r.height * 0.8)) + 'px', 'font-weight': '700', 'line-height': '1' });
      }
    } else if (tag === 'select') {
      const opt = el.selectedOptions && el.selectedOptions[0];
      text(opt ? opt.textContent.trim() : '', cs.color, { flex: '1', overflow: 'hidden' });
      text('▾', cs.color, { 'margin-left': '8px' });
    } else if (['submit', 'reset', 'button'].includes(type)) {
      box.style.setProperty('justify-content', 'center');
      text(el.value || (type === 'reset' ? 'Reset' : 'Submit'), cs.color);
    } else {
      const value = el.value;
      let ph = '#757575';
      try { ph = getComputedStyle(el, '::placeholder').color || ph; } catch (e) {}
      const s = value || el.getAttribute('placeholder') || '';
      if (s) text(type === 'password' && value ? '•'.repeat(value.length) : s, value ? cs.color : ph, tag === 'textarea' ? { width: '100%' } : null);
    }
    el.replaceWith(box);
    n++;
  }
  return n;
})()`;
