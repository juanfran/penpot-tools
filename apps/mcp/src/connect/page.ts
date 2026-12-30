/**
 * The connect page: one HTML document with everything in it (nothing loads
 * from elsewhere, so it works behind a company network and tells no one it
 * was opened). For people who have never seen a config file: plain words, one
 * thing to do per step.
 */
import { DEFAULT_PENPOT_URL } from '@penpot-tools/local-state';

export interface PageState {
  /** Where the form is sent. */
  action: string;
  /** Fills the script and style tags the page's own policy lets run. */
  nonce: string;
  /** The instance in use, or the default one. */
  baseUrl: string;
  /** The client's settings name the instance: it cannot be changed here. */
  baseUrlFixed: boolean;
  /** A token for `baseUrl` is saved: the field may stay empty. */
  hasToken: boolean;
  editing: boolean;
  /** The client's settings decide `editing`: it cannot be changed here. */
  editingFixed: boolean;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `
:root{color-scheme:light dark;--bg:#e7e8ec;--board:#fff;--ink:#18161f;--soft:#55525f;--line:#b9bac4;--accent:#00866c;--on-accent:#fff;--tint:#dcf5ee;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#1b1a21;--board:#25242c;--ink:#f1f0f5;--soft:#aaa7b6;--line:#5a5766;--accent:#3fe0b8;--on-accent:#10231e;--tint:#163a32;--bad:#ff9b93}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;padding:clamp(1rem,6vh,4rem) 1rem;background:var(--bg);color:var(--ink);font:1.0625rem/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:36rem;margin:0 auto;padding:clamp(1.25rem,5vw,2.5rem);background:var(--board);border-radius:.75rem}
h1{margin:0;font-size:1.75rem;line-height:1.15;letter-spacing:-.02em}
h1:focus{outline:none}
p{margin:.5rem 0 0}
.soft{color:var(--soft)}
fieldset{margin:1.75rem 0 0;padding:0;border:0;min-width:0}
legend{padding:0;font-weight:700;font-size:1.125rem}
label.row{display:flex;gap:.625rem;align-items:flex-start;margin-top:.625rem;cursor:pointer}
label.row input{flex:none;width:1.125rem;height:1.125rem;margin:.2rem 0 0;accent-color:var(--accent)}
.field{display:block;width:100%;margin-top:.625rem;padding:.625rem .75rem;border:1px solid var(--line);border-radius:.5rem;background:var(--board);color:inherit;font:inherit}
.field[aria-invalid=true]{border-color:var(--bad)}
:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
a{color:var(--accent);font-weight:600}
button{margin-top:1.75rem;padding:.75rem 1.5rem;border:0;border-radius:.5rem;background:var(--accent);color:var(--on-accent);font:inherit;font-weight:700;cursor:pointer}
button[disabled]{opacity:.6;cursor:progress}
details{margin-top:.625rem}
.error{color:var(--bad);font-weight:600}
.done{margin-top:1.25rem;padding:1rem 1.25rem;border-radius:.5rem;background:var(--tint)}
[hidden]{display:none!important}
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id);
const form = $('form'), address = $('address'), token = $('token'), error = $('error'), send = $('send');
const own = () => form.elements.where ? form.elements.where.value === 'own' : false;
const fixed = form.dataset.fixed;
const typed = () => fixed || (own() ? address.value.trim() : form.dataset.cloud);
function show() {
  if (address) address.hidden = !own();
  let base = typed();
  try {
    if (base && !/^https?:\\/\\//i.test(base)) base = (/^(localhost|127\\.)/i.test(base) ? 'http://' : 'https://') + base;
    const u = new URL(base);
    base = /^https?:$/.test(u.protocol) ? u.origin + u.pathname.replace(/\\/+$/, '') : '';
  } catch { base = ''; }
  $('open').hidden = !base;
  $('open-later').hidden = !!base;
  if (base) $('open').href = base + '/#/settings/integrations';
  $('kept').hidden = base !== form.dataset.saved;
}
function fail(message, field) {
  error.textContent = message;
  error.hidden = false;
  for (const f of [address, token]) f && f.setAttribute('aria-invalid', String(f.id === field));
  const target = field && $(field);
  if (target && !target.hidden) target.focus();
}
form.addEventListener('input', show);
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  error.hidden = true;
  send.disabled = true;
  send.textContent = 'Checking…';
  try {
    const res = await fetch(form.dataset.action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: typed(), token: token.value, editing: $('editing').checked }),
    });
    const answer = await res.json();
    if (!answer.ok) return fail(answer.message, answer.field);
    token.value = '';
    $('who').textContent = answer.name ? 'Signed in to ' + answer.baseUrl + ' as ' + answer.name + '.' : 'Signed in to ' + answer.baseUrl + '.';
    $('can').textContent = answer.editing ? 'Your assistant can read and edit your designs.' : 'Your assistant can read your designs, not edit them.';
    form.hidden = true;
    $('done').hidden = false;
    $('title').textContent = 'Penpot is connected';
    $('title').focus();
  } catch {
    fail('This page is no longer active. Ask your assistant to connect Penpot again, and it will open a new one.');
  } finally {
    send.disabled = false;
    send.textContent = 'Connect';
  }
});
show();
`;

export function connectPage(s: PageState): string {
  const cloud = s.baseUrl === DEFAULT_PENPOT_URL;
  const e = escapeHtml;
  const where = s.baseUrlFixed
    ? `<p>${e(s.baseUrl)}</p><p class="soft">Set in your app’s settings.</p>`
    : `<label class="row"><input type="radio" name="where" value="cloud"${cloud ? ' checked' : ''}><span>design.penpot.app <span class="soft">(the usual one)</span></span></label>
<label class="row"><input type="radio" name="where" value="own"${cloud ? '' : ' checked'}><span>My company’s own Penpot</span></label>
<input class="field" id="address" type="text" inputmode="url" autocomplete="off" spellcheck="false" aria-label="Address of your Penpot" placeholder="https://penpot.mycompany.com" value="${cloud ? '' : e(s.baseUrl)}"${cloud ? ' hidden' : ''}>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Penpot</title>
<link rel="icon" href="data:,">
<style nonce="${s.nonce}">${STYLE}</style>
</head>
<body>
<main>
<h1 id="title" tabindex="-1">Connect Penpot</h1>
<form id="form" autocomplete="off" data-action="${e(s.action)}" data-cloud="${DEFAULT_PENPOT_URL}" data-fixed="${s.baseUrlFixed ? e(s.baseUrl) : ''}" data-saved="${s.hasToken ? e(s.baseUrl) : ''}">
<p class="soft">So your AI assistant can work with your designs. This page runs on your computer: what you enter is saved here and only sent to your Penpot.</p>

<fieldset>
<legend>1. Which Penpot do you use?</legend>
${where}
</fieldset>

<fieldset>
<legend>2. Paste an access token</legend>
<p>It’s like a password made for your assistant. <a id="open" target="_blank" rel="noopener noreferrer" href="#">Open the tokens page in Penpot</a><span id="open-later" class="soft" hidden>Enter your Penpot’s address first.</span></p>
<p>There, press <strong>Create new access token</strong>, give it any name, create it and copy it. Not the “MCP key”.</p>
<input class="field" id="token" type="password" autocomplete="off" spellcheck="false" aria-label="Access token" placeholder="Paste the token here">
<p id="kept" class="soft" hidden>You already have one saved. Leave this empty to keep it.</p>
<details><summary class="soft">I can’t find that page</summary>
<p class="soft">In Penpot, open your profile menu, then “Your account”, then “Integrations” (“Access tokens” in older versions). If your company’s Penpot has neither, ask its administrator to add enable-access-tokens to PENPOT_FLAGS.</p></details>
</fieldset>

<fieldset>
<legend>3. What may your assistant do?</legend>
<label class="row"><input type="checkbox" id="editing"${s.editing ? ' checked' : ''}${s.editingFixed ? ' disabled' : ''}><span>Let it edit my designs<br><span class="soft">${
    s.editingFixed
      ? 'Set in your app’s settings.'
      : 'Without this it can only look at them. You can change it whenever you want by asking it to connect Penpot again.'
  }</span></span></label>
</fieldset>

<p id="error" class="error" role="alert" hidden></p>
<button id="send">Connect</button>
</form>
<div id="done" hidden>
<p class="done"><span id="who"></span> <span id="can"></span></p>
<p>You can close this page and go back to your assistant.</p>
</div>
</main>
<script nonce="${s.nonce}">${SCRIPT}</script>
</body>
</html>
`;
}
