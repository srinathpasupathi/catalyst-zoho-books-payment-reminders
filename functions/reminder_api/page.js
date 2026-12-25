'use strict';

// The list of reminders. It calls the same API as everybody else.
const { createHash } = require('crypto');

const css = `
:root { color-scheme: light dark; --bg: #fff; --fg: #1c1f23; --soft: #5a626b; --line: #8a929b; --accent: #1558b0; --on: #fff; --track: #dfe3e8; }
@media (prefers-color-scheme: dark) { :root { --bg: #15181c; --fg: #eceff2; --soft: #a9b1ba; --line: #707a85; --accent: #8ab8f5; --on: #10151b; --track: #333a42; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 44rem; margin: 0 auto; padding: 1.5rem 1rem 3rem; }
h1 { font-size: 1.4rem; margin: 0 0 .25rem; }
p { margin: .25rem 0 1rem; color: var(--soft); }
label { display: block; font-weight: 600; margin: 1rem 0 .25rem; }
input { width: 100%; font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: .55rem .65rem; }
button { font: inherit; font-weight: 600; min-height: 44px; padding: 0 1.1rem; border-radius: 6px; border: 1px solid var(--accent); background: var(--accent); color: var(--on); margin: 1rem .5rem 0 0; }
button.second { background: transparent; color: var(--accent); }
button:disabled { opacity: .5; }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
section { margin-top: 1.75rem; border-top: 1px solid var(--track); padding-top: 1rem; }
li b { font-weight: 600; }
ul { list-style: none; padding: 0; margin: .5rem 0; }
ul li { border-top: 1px solid var(--track); overflow-wrap: anywhere; padding: .8rem 0; }
li p { margin: 0; }
li button { margin-top: .5rem; }
h2 { font-size: 1.1rem; margin: 1.25rem 0 0; }
.badge { display: inline-block; margin-left: .4rem; padding: 0 .5rem; border: 1px solid var(--line); border-radius: 999px; font-size: .85rem; }
[hidden] { display: none !important; }
`;

const js = `
const $ = (id) => document.getElementById(id);
const base = location.pathname.replace(/\\/*$/, '/');
const words = (text) => String(text).replace(/_/g, ' ');
const make = (tag, text, cls) => { const e = document.createElement(tag); e.textContent = text; if (cls) e.className = cls; return e; };
const MODES = {
  dry_run: 'Dry run: this is what would be sent. Nothing is sent.',
  approve: 'Nothing is sent until you press Send.',
  auto: 'The daily job sends these by itself.'
};
async function call(method, path, body) {
  const res = await fetch(base + path, { method, body: body && JSON.stringify(body), headers: { 'x-api-key': $('key').value.trim(), 'content-type': 'application/json' } });
  let data = {};
  try { data = await res.json(); } catch {}
  return { ok: res.status === 200, refused: res.status < 500 || /^books_/.test(data.error), data, problem: words(data.error || 'error ' + res.status) };
}
function button(text, cls, say, work) {
  const b = make('button', text, cls);
  b.type = 'button';
  b.addEventListener('click', async () => {
    const all = [...b.parentNode.querySelectorAll('button')];
    for (const other of all) other.disabled = true;
    say.textContent = 'One moment.';
    // After a lost connection the same click is safe: a reminder that went out does not go out again.
    try { await work(); } catch { say.textContent = 'No connection. Load the list again to see how it ended.'; }
    for (const other of all) other.disabled = false;
  });
  return b;
}
function show(row, mode) {
  const li = make('li', '');
  const head = make('div', '');
  head.append(make('b', row.customer), make('span', words(row.status) + (row.note ? ': ' + words(row.note) : ''), 'badge'));
  li.append(head, make('p', row.number + ', ' + row.amount + ', due ' + row.due + ', step ' + words(row.step)));
  if (!['proposed', 'failed'].includes(row.status)) return li;
  const say = make('p', '');
  say.setAttribute('role', 'status');
  if (mode !== 'dry_run') li.append(button('Send', '', say, async () => {
    const { ok, refused, data, problem } = await call('POST', 'reminders/send', { key: row.key, shown: { amount: row.amount, due: row.due } });
    // Any other error can also come after Books has sent it.
    if (!ok) { say.textContent = refused ? 'Not sent: ' + problem : 'It is not clear if this was sent (' + problem + '). Load the list again.'; return; }
    if (data.status === 'changed') { say.textContent = 'Not sent. The invoice changed: ' + data.amount + ', due ' + data.due + '. Load the list again.'; return; }
    if (data.status === 'check') { say.textContent = 'Books gave no clear answer. Look there if the reminder went out.'; return; }
    say.textContent = data.status === 'sent' ? 'Sent.' : 'Not sent: ' + words(data.status) + (data.note ? ', ' + words(data.note) : '');
  }));
  li.append(button('Do not send', 'second', say, async () => {
    const { ok, problem } = await call('POST', 'reminders/decline', { key: row.key });
    say.textContent = ok ? 'This one will not be sent.' : 'Not saved: ' + problem;
  }), button('Never remind this customer', 'second', say, async () => {
    const { ok, problem } = await call('POST', 'no-reminders', { customer_id: row.customer_id, blocked: true });
    say.textContent = ok ? 'This customer gets no more reminders.' : 'Not saved: ' + problem;
  }), say);
  return li;
}
$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('status').textContent = 'Loading.';
  try {
    const { ok, data, problem } = await call('GET', 'reminders');
    if (!ok) { $('status').textContent = 'Not loaded: ' + problem; return; }
    $('status').textContent = MODES[data.mode];
    const lists = { open: data.reminders.filter((r) => ['proposed', 'failed'].includes(r.status)), other: data.reminders.filter((r) => !['proposed', 'failed'].includes(r.status)) };
    for (const [name, rows] of Object.entries(lists)) {
      $(name).replaceChildren(...(rows.length ? rows.map((row) => show(row, data.mode)) : [make('li', 'None.')]));
    }
    $('blocked').replaceChildren(...(data.no_reminders.length ? data.no_reminders.map((id) => {
      const li = make('li', 'Customer ' + id + ' ');
      const say = make('p', '');
      say.setAttribute('role', 'status');
      li.append(button('Allow again', 'second', say, async () => {
        const answer = await call('POST', 'no-reminders', { customer_id: id, blocked: false });
        say.textContent = answer.ok ? 'Allowed. The next daily run looks at this customer again.' : 'Not saved: ' + answer.problem;
      }), say);
      return li;
    }) : [make('li', 'None.')]));
    $('lists').hidden = false;
  } catch { $('status').textContent = 'No connection.'; }
});`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Payment reminders</title><link rel="icon" href="data:,"><style>${css}</style></head>
<body><main>
<h1>Payment reminders</h1>
<p>Open invoices from Zoho Books, and what happens to them.</p>
<form id="form"><label for="key">Key</label><input id="key" type="password" autocomplete="off" required><button>Load the list</button></form>
<p role="status" id="status"></p>
<div id="lists" hidden>
<section><h2>Waiting</h2><ul id="open"></ul></section>
<section><h2>Done or left out</h2><ul id="other"></ul></section>
<section><h2>Customers without reminders</h2><ul id="blocked"></ul></section>
</div>
</main><script>${js}</script></body></html>`;

const hash = (text) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': `default-src 'none'; style-src ${hash(css)}; script-src ${hash(js)}; connect-src 'self'; img-src data:; ` +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
};

module.exports = { html, headers };
