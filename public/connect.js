// The page a parent lands on when an AI assistant asks to connect. It needs a parent's sign-in and password.
import { choices, watchChoices, chosen } from './choices.js';
const $ = (i) => document.getElementById(i), main = $('main');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const query = location.search, asked = Object.fromEntries(new URLSearchParams(query));
let typed = ''; // the password from signing in here, so it isn't asked for twice

async function call(path, data) {
  let r; try { r = await fetch(path, { redirect: 'error', ...(data && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) }); } catch { throw new Error("Can't reach Dimbledime. Reload this page."); }
  // The app marks everything it sends. Anything else came from something in front of it, whatever it looks like.
  const lost = () => { throw new Error("Can't reach Dimbledime. Reload this page."); }, v = r.headers.has('x-dimbledime') ? await r.json().catch(lost) : lost();
  if (!r.ok) throw new Error(v.error || 'Something went wrong.');
  return v;
}
// Another tab in this browser signed in or out, so start over as whoever that is.
const tabs = new BroadcastChannel('dimbledime');
tabs.onmessage = () => { main.innerHTML = ''; location.reload(); };
const secret = (l) => `<label for="pw">${l}</label><input id="pw" type="password" autocomplete="current-password">`;
function form(html, ok, fn, extra = '') {
  main.innerHTML = `<form class="sign" style="padding-bottom:40px" novalidate>${html}<p class="err" id="err" role="alert"></p><button class="go">${ok}</button>${extra}</form>`;
  main.querySelector('form').onsubmit = async (e) => { e.preventDefault(); const b = e.target.querySelector('.go'); b.disabled = true; $('err').textContent = ''; try { await fn(); } catch (x) { if ($('err')) $('err').textContent = x.message; } b.disabled = false; };
}
function signIn(why = '') {
  form(`<p>${why || 'Sign in to Dimbledime as a parent to go on.'}</p><label for="user">Username</label><input id="user" autocomplete="username" autocapitalize="none" spellcheck="false">${secret('Password')}`, 'Sign in', async () => { const pw = $('pw').value; await call('/api/login', { username: $('user').value.trim(), password: pw }); tabs.postMessage(0); typed = pw; await start(); });
}
async function start() {
  const s = await call('/api/state?limit=1');
  if (!s.me) return signIn();
  if (s.me.role !== 'parent') { typed = ''; return signIn(`This browser is signed in as ${esc(s.me.name)}. Only a parent can connect an assistant.`); }
  const x = await call('/api/assistants/ask' + query);
  if (!x.kids.length) throw new Error('Add a child in Dimbledime first.');
  form(`<p><b>${x.known ? esc(x.known) : x.here ? 'A program on this computer' : x.app ? 'An app on this device' : esc(x.site)}</b> wants to connect to your family's records.${x.known ? '' : ` It calls itself “${esc(x.name)}”.`}</p>
    <p class="${x.known || x.here ? 'soft' : 'note'}" style="margin-top:10px">${x.known ? `It will be connected to <b>${esc(x.site)}</b>.` : x.here ? 'This is a program on the computer you\'re using now. Only go on if you just started it.' : x.app ? 'It will be handed to the app that opens Cursor links on this device. Grok Bot and Cursor use that. Only go on if you just started this yourself in one of them.' : `Dimbledime doesn't recognize this one. What it sees will go to <b>${esc(x.site)}</b>. Only go on if you started this yourself and trust that site.`}</p>
    <p class="soft" style="margin-top:10px">The names, balances, chores and history of the children you pick will go to the company that runs it.</p>
    ${choices(x.kids, { name: x.name })}${typed ? '' : secret(`${esc(x.me)}, type your password`)}`, 'Connect', async () => { const { to } = await call('/api/assistants/approve', { ...chosen(), asked, password: typed || $('pw').value }); go(to); }, '<button type="button" id="no">Don\'t connect</button>');
  watchChoices();
  $('no').onclick = async () => { try { go((await call('/api/assistants/refuse', { asked })).to); } catch (e) { $('err').textContent = e.message; } };
}
function go(to) { main.innerHTML = '<p style="margin-top:20px">Done. Taking you back. You can close this page if nothing happens.</p>'; location.href = to; }
start().catch((e) => { main.innerHTML = `<p class="note" style="margin-top:20px">${esc(e.message)}</p><p style="margin-top:16px"><a href="/">Open Dimbledime</a></p>`; });
