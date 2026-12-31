/** Small designs that several cases start from. */

const F = 'font-family:Inter';

const nav = (t: string) =>
  `<span data-name="Link" style="font-size:16px;color:#1d1d1f;${F}">${t}</span>`;
const buy = (t: string) =>
  `<div data-name="Buy button" style="display:flex;justify-content:center;align-items:center;padding:14px 28px;border-radius:24px;background:#0071e3"><span data-name="Label" style="font-size:16px;font-weight:600;color:#ffffff;${F}">${t}</span></div>`;
const product = (n: string, p: string) => `
  <div data-name="Product" style="display:flex;flex-direction:column;gap:16px;width:360px;padding:24px;box-sizing:border-box;border-radius:20px;background:#ffffff">
    <div data-name="Photo" style="width:312px;height:200px;border-radius:12px;background:#d8c9a5"></div>
    <span data-name="Product name" style="font-size:22px;font-weight:700;color:#1d1d1f;${F}">${n}</span>
    <span data-name="Price" style="font-size:18px;color:#6e6e73;${F}">${p}</span>
    ${buy('Comprar')}
  </div>`;

/** A shop's landing page: top menu, hero and three products. */
export const LANDING = `
<div data-name="Landing" style="display:flex;flex-direction:column;width:1280px;background:#f5f5f7">
  <div data-name="Header" style="display:flex;align-items:center;justify-content:space-between;padding:24px 64px;background:#ffffff">
    <span data-name="Logo" style="font-size:22px;font-weight:700;color:#1d1d1f;${F}">Aurea</span>
    <div data-name="Menu" style="display:flex;gap:32px">${['Plumas', 'Tinta', 'Papel', 'Historia'].map(nav).join('')}</div>
  </div>
  <div data-name="Hero" style="display:flex;flex-direction:column;align-items:center;gap:24px;padding:96px 64px;background:#ffffff">
    <span data-name="Hero title" style="font-size:64px;font-weight:700;color:#1d1d1f;${F}">Escribe despacio</span>
    <span data-name="Hero text" style="font-size:20px;color:#6e6e73;${F}">Plumas hechas a mano, para toda la vida.</span>
    ${buy('Comprar ahora')}
  </div>
  <div data-name="Products" style="display:flex;gap:40px;justify-content:center;padding:80px 64px">
    ${product('Aurea Uno', '240 €')}${product('Aurea Dos', '320 €')}${product('Aurea Tres', '410 €')}
  </div>
</div>`;

export const F_INTER = F;

const card = (n: string, y: number) => `
  <div data-name="${n}" style="position:absolute;left:40px;top:${y}px;width:320px;height:120px;border-radius:16px;background:#ffffff">
    <span data-name="Card title" style="position:absolute;left:20px;top:20px;width:280px;font-size:18px;font-weight:700;color:#1d1d1f;${F}">${n}</span>
    <span data-name="Card text" style="position:absolute;left:20px;top:56px;width:280px;font-size:14px;color:#6e6e73;${F}">Text of ${n}</span>
  </div>`;

/** Three cards placed by hand, 24 px apart, no layout. */
export const CARDS = `
<div data-name="Dashboard" style="position:relative;width:400px;height:480px;background:#eef1f6">
  ${card('Sales', 40)}${card('Visits', 184)}${card('Orders', 328)}
</div>`;
