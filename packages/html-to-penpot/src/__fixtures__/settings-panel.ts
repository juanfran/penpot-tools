/** An original settings-panel design used by the integration and live conformance tests. */
export const SETTINGS_PANEL_HTML = `
<div data-name="Settings panel" style="position:relative; width:560px; padding:28px; display:flex; flex-direction:column; gap:20px; background:#ffffff; border-radius:24px; box-shadow:0 24px 48px -12px rgba(15,23,42,0.25), 0 2px 6px rgba(15,23,42,0.08); font-family:Inter; color:#0f172a;">
  <div data-name="Header" style="display:flex; align-items:center; gap:14px;">
    <svg data-name="Gear icon" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#4f46e5" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
    <div data-name="Titles" style="display:flex; flex-direction:column; gap:2px;">
      <h1 data-name="Title" style="font-size:26px; font-weight:700; letter-spacing:-0.5px;">Workspace settings</h1>
      <p data-name="Subtitle" style="font-size:12px; font-weight:600; letter-spacing:1.5px; text-transform:uppercase; color:#64748b;">Team Lighthouse</p>
    </div>
  </div>
  <div data-name="Beta badge" style="position:absolute; right:28px; top:34px; transform:rotate(12deg); padding:6px 14px; border-radius:999px; background:linear-gradient(90deg,#f59e0b,#ef4444); color:#ffffff; font-size:12px; font-weight:800; letter-spacing:2px;">BETA</div>
  <p data-name="Intro" style="font-size:15px; line-height:1.5; color:#334155;">Choose how <b>your team</b> works: <em style="font-weight:700; text-decoration:underline; color:#4f46e5;">invites, roles</em> and <span style="color:#db2777;">billing</span> live here.</p>
  <p data-name="Emphasis" style="font-size:18px; font-weight:700; font-style:italic; text-decoration:underline; color:#0f172a;">Inter 700 italic, underlined</p>
  <div data-name="Cards" style="display:grid; grid-template-columns:repeat(2, 1fr); gap:14px;">
    <div data-name="Plan card" style="grid-column:span 2; padding:18px; border-radius:16px; background:linear-gradient(135deg,#4f46e5 0%,#7c3aed 60%,#db2777 100%); color:#ffffff; box-shadow:0 12px 24px -8px rgba(79,70,229,0.55);">
      <p data-name="Plan name" style="font-size:20px; font-weight:700;">Studio plan</p>
      <p data-name="Plan detail" style="font-size:13px; opacity:0.85;">12 editors · renews on May 4</p>
    </div>
    <div data-name="Members card" style="padding:16px; border-radius:16px; background:#f1f5f9; border:1px solid #e2e8f0;">
      <p data-name="Members value" style="font-size:28px; font-weight:800; color:#0f172a;">24</p>
      <p data-name="Members label" style="font-size:13px; color:#64748b;">Members</p>
    </div>
    <div data-name="Storage card" style="padding:16px; border-radius:16px; background:radial-gradient(circle at 30% 20%, #ecfeff, #cffafe); border:1px solid #a5f3fc;">
      <p data-name="Storage value" style="font-size:28px; font-weight:800; color:#0e7490;">68%</p>
      <p data-name="Storage label" style="font-size:13px; color:#0e7490;">Storage used</p>
    </div>
  </div>
  <div data-name="Toggle row" style="display:flex; align-items:center; justify-content:space-between; padding-bottom:14px; border-bottom:2px solid #e2e8f0;">
    <span data-name="Toggle label" style="font-size:15px; font-weight:500;">Email digests</span>
    <div data-name="Toggle" style="width:44px; height:24px; border-radius:12px; background:#22c55e; position:relative;">
      <div data-name="Knob" style="position:absolute; left:22px; top:2px; width:20px; height:20px; border-radius:10px; background:#ffffff; box-shadow:0 1px 3px rgba(0,0,0,0.3);"></div>
    </div>
  </div>
  <div data-name="Actions" style="display:flex; justify-content:flex-end; gap:10px;">
    <div data-name="Cancel" style="padding:10px 18px; border-radius:10px; border:1px solid #cbd5e1; font-size:14px; font-weight:600; color:#334155;">Cancel</div>
    <div data-name="Save" style="padding:10px 18px; border-radius:10px; background:#4f46e5; font-size:14px; font-weight:600; color:#ffffff; box-shadow:0 4px 10px rgba(79,70,229,0.4);">Save changes</div>
  </div>
</div>`;
