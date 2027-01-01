import { choices, watchChoices, chosen as picked } from './choices.js';
import { NEWS } from './news.js';
import { parseCsv, readTable, readEntries, suggest } from './import.js';
const $ = (i) => document.getElementById(i);
const FIRST = ['spend', 'save', 'give'], COLORS = ['orange', 'blue', 'pink', 'green', 'purple', 'teal', 'gold', 'red'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);
const nice = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); };
let S = null, tab = 'home', limit = 60, submit = null, toastT, live = null;

// Server
// While the app is stopped, a proxy or tunnel in front of it answers for it, with a page of its own.
const DOWN = 'Dimbledime is being updated or is off right now. This page will catch up by itself when it\'s back.';
const LOST = "Can't reach Dimbledime. Trying again.";
const isDown = (r) => [502, 503, 504, 530].includes(r.status) || (r.status >= 520 && r.status <= 527);
function unreachable(banner, data) {
  $('off').textContent = banner; $('off').hidden = false;
  if (!S) $('main').innerHTML = '<p style="margin-top:20px">The jars will show here as soon as it\'s back.</p>';
  // An answer can get lost after something was saved, so don't promise either way.
  throw new Error(data ? "Dimbledime can't be reached right now, so this may not have been saved. Cancel, and check when it's back." : "Dimbledime can't be reached right now.");
}
// Work that outlives the person who started it stops here, so it can't show, save or go on as the next one.
// Signing in and asking who is signed in are for whoever comes next, so they're left alone.
const still = (mine, path) => { if (mine !== people && !/^\/api\/(state|login|setup|logout)\b/.test(path)) throw new Error('Someone else is signed in now.'); };
async function call(path, data, file) {
  let r; const mine = people, me = S?.me?.id;
  // The app never redirects these. Following one could bring back a marked answer to a different question.
  try { r = await fetch(path, { redirect: 'error', headers: { ...(data && { 'Content-Type': 'application/json' }), ...(me && { 'X-Dimbledime-User': me }) }, ...(data && { method: 'POST', body: JSON.stringify(data) }) }); }
  catch {
    if (await proxySignIn()) {
      // Only a page load can show the proxy's sign-in page. Wait if a form is open, so nothing typed is lost.
      if (!$('dlg').open && !typing() && !I && mayReload()) location.reload();
      if (!$('again')) {
        $('off').innerHTML = 'Your sign-in expired. <button id="again">Sign in again</button>';
        $('again').onclick = () => location.reload();
      }
      $('off').hidden = false;
      throw new Error(`Your sign-in expired. Nothing was changed. ${$('dlg').open ? 'Copy anything you need, then tap Cancel.' : 'Tap "Sign in again" at the top.'}`);
    }
    unreachable(LOST, data);
  }
  // The app marks everything it sends. Anything else came from something in front of it, whatever it looks like.
  const name = /^attachment; filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1]; // only on a download
  if (!r.headers.has('x-dimbledime') || (r.ok && !!name !== !!file)) unreachable(isDown(r) ? DOWN : LOST, data);
  if (r.ok && file && name) { const blob = await r.blob().catch(() => { throw new Error('The download was cut off. Try again.'); }); still(mine, path); $('off').hidden = true; return { name, blob }; }
  const v = await r.json().catch(() => unreachable(LOST, data)); // cut off on the way
  still(mine, path);
  $('off').hidden = true;
  if ((r.status === 401 || r.status === 412) && S?.me) { gone(); setTimeout(load); }
  if (!r.ok || v.error) throw Object.assign(new Error(v.error || 'Something went wrong.'), { status: r.status });
  return v;
}
// A sign-in page in front of the app, such as Cloudflare Access, answers with a redirect once its own
// sign-in expires. Requests made by a page can't follow it, so it looks the same as being offline.
async function proxySignIn() {
  try { return (await fetch('/health', { redirect: 'manual', cache: 'no-store' })).type === 'opaqueredirect'; } catch { return false; }
}
// At most one automatic reload a minute, in case a proxy blocks requests but not the page. The button always works.
function mayReload() {
  try {
    if (Date.now() - sessionStorage.getItem('reloaded') < 60_000) return false;
    sessionStorage.setItem('reloaded', Date.now());
    return true;
  } catch { return false; }
}
async function copy(t) { try { await navigator.clipboard.writeText(t); say('Copied'); } catch { throw new Error('Copying is blocked here. Press and hold to copy it instead.'); } }
async function download(path, data) {
  const { name, blob } = await call(path, data, true), a = document.createElement('a'), at = URL.createObjectURL(blob);
  a.href = at; a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(at), 60_000);
  say(`Downloaded ${name}`);
}
const typing = () => [...document.querySelectorAll('#gate input')].some((i) => i.value);
// Drop everything the last person had open. Work that finishes later checks "people" to see whether it still belongs here.
let people = 0;
function forget() {
  people++; J = I = submit = null; only = 0; limit = 60; tab = 'home'; unfolded.clear();
  $('dlg').close(); $('ok').disabled = false; $('dt').textContent = $('err').textContent = $('toast').textContent = ''; $('fields').innerHTML = $('main').innerHTML = $('nav').innerHTML = ''; $('hero').innerHTML = '<h1>Dimbledime</h1>';
}
let turn = 0;
// The account is changing. Blank the page at once, and keep it blank until the server says who is signed in.
// An answer already on its way was for the last person, so a new turn makes load() ignore it.
function gone() { turn++; S = null; live?.close(); live = null; forget(); }
// Other tabs in this browser share the sign-in, so each tells the rest when it changes.
const tabs = new BroadcastChannel('dimbledime');
tabs.onmessage = () => { gone(); load(); };
async function load() {
  const mine = ++turn, same = people; // true in the end if the same person is still here
  let v; try { v = await call('/api/state?limit=' + limit); } catch { return same === people; }
  if (mine !== turn) return same === people;
  const was = S?.me?.id; S = v;
  if (S.me?.id !== was) forget();
  if (J) { try { await fetchJar(); } catch { J = null; } if (mine !== turn) return same === people; }
  if (S.me) listen(); else { live?.close(); live = null; }
  draw(); newer();
  return same === people;
}
// The server was updated while this page was open. Load the new one, unless something is half finished.
const MINE = document.querySelector('meta[name=app-version]')?.content;
function newer() {
  const now = S.version, old = !!now && !!MINE && now !== MINE;
  $('new').hidden = !old;
  if (!old || $('dlg').open || I || typing()) return;
  try { if (sessionStorage.getItem('updated') === now) return; sessionStorage.setItem('updated', now); } catch { return; } // once for each version; the button always works
  location.reload();
}
$('fresh').onclick = () => location.reload();
function listen() {
  if (live && live.readyState !== 2) return;
  live = new EventSource('/api/events');
  live.onmessage = load; // also fires on every reconnect, so missed changes are picked up
  const mine = live; live.onerror = () => setTimeout(() => { if (live === mine && mine.readyState !== 1) load(); }, 1500); // says so if it's down, rather than waiting for a tap
}
// A chore's turn as it is on the screen now.
const chosen = (i) => { const c = S.chores.find((x) => x.id === +i); return { id: +i, seen: c?.seen }; };
const act = async (action, args, msg) => { let v; try { v = await call('/api/act', { action, args }); } catch (e) { if (e.status === 409 || e.status === 404) await load(); throw e; } if (await load() && msg) say(typeof msg === 'function' ? msg(v) : msg); };
function say(m) { $('toast').textContent = m; clearTimeout(toastT); toastT = setTimeout(() => { $('toast').textContent = ''; }, 3500); }

// In an open form, says when a payment would take Spend below zero.
function watch(k, fixed, from) {
  $('fields').insertAdjacentHTML('beforeend', '<p class="note" id="owe" role="status" hidden></p>');
  const P = S.me.role === 'parent', show = () => {
    const raw = fixed ?? Math.round(Number($('f-amt').value.trim().replace(/[$,\s]/g, '')) * 100), have = k.bal.spend, after = have - raw, n = $('owe'), low = raw > 0 && (from ?? $('f-jar').value) === 'spend' && after < 0;
    n.hidden = !low; if (!low) return;
    const who = P ? k.name : 'You', name = k.jars.find((j) => j.key === 'spend').name;
    n.textContent = after < -k.debt ? (k.debt ? `That's too much. ${name} can't go below ${usd(-k.debt)}.` : have < 0 ? `${name} is already below zero.` : `${name} only has ${usd(have)}.`)
      : `This takes ${name} to ${usd(after)}. ${who} would owe ${usd(-after)}${k.debtRate ? `, and ${k.debtRate}% is added to what ${P ? 'they' : 'you'} owe on the 1st of each month` : ''}.`;
  };
  $('fields').oninput = show; show();
}
// Pieces
const kid = (i) => S.kids.find((k) => k.id === Number(i));
const btn = (a, id, t, go) => `<button type="button" data-a="${a}" data-id="${esc(id)}"${go ? ' class="go"' : ''}>${t}</button>`;
const PIC = {
  home: '<path d="M8 4h8M7 7h10M7 7c-2 1.500-3 3-3 5v6a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-6c0-2-1-3.500-3-5M8 15h8"/>', chores: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="m8.500 12 2.500 2.500 4.500-5"/>', log: '<path d="M4 7h10m-3-3 3 3-3 3M20 17H10m3-3-3 3 3 3"/>', set: '<path d="M4 7h9m5 0h2M4 17h2m5 0h9"/><circle cx="15.500" cy="7" r="2.500"/><circle cx="8.500" cy="17" r="2.500"/>',
  ask: '<path d="M6 8h12l1 12H5zM9 8a3 3 0 0 1 6 0"/>', send: '<path d="M4 12h15m-6-6 6 6-6 6"/>', move: '<path d="M5 9h13m-4-4 4 4-4 4M19 16H6m3 3-3-3 3-3"/>', dots: '<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.500"/>',
};
const pic = (i) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${PIC[i]}</svg>`;
// A small "..." button that opens a menu of the things people need less often.
const dots = (a, id, l) => `<button type="button" class="dots" data-a="${a}" data-id="${esc(id)}" aria-label="${esc(l)}">${pic('dots')}</button>`;
const list = (h, none) => (h.length ? `<div>${h.join('')}</div>` : `<p class="soft">${none}</p>`);
const gap = '<div style="height:14px"></div>';
function jar(k, j, tap = true) {
  const b = k.bal[j.key], n = Math.min(40, Math.ceil(40 * Math.sqrt(Math.max(0, b) / 50000))), col = `var(--${esc(j.color)})`; let c = '';
  for (let i = 0; i < n; i++) { const r = Math.floor(i / 5), x = 22 + (i % 5) * 14 + (r % 2 ? 2 : -2), y = 121 - r * 11.5; c += `<circle cx="${x}" cy="${y}" r="7.6" fill="${col}" stroke="#fff" stroke-opacity=".75" stroke-width="1.6"/><path d="M${x - 3} ${y - 3}q3-3 6 0" fill="none" stroke="#fff" stroke-opacity=".8" stroke-width="1.4"/>`; }
  const pic = `<svg viewBox="0 0 100 138" aria-hidden="true"><path d="M22 20h56q14 8 14 24v76q0 13-13 13H21q-13 0-13-13V44q0-16 14-24z" fill="#fff" fill-opacity=".42" stroke="var(--ink)" stroke-width="3"/>${c}<path d="M14 52v40" stroke="#fff" stroke-opacity=".8" stroke-width="3" stroke-linecap="round"/><rect x="17" y="5" width="66" height="16" rx="5" fill="${col}" stroke="var(--ink)" stroke-width="3"/></svg><span class="big${b < 0 ? ' neg' : ''}">${usd(b)}</span><span class="nm">${esc(j.name)}</span>`;
  return tap ? `<button type="button" class="jar" data-a="jar" data-id="${k.id}:${esc(j.key)}">${pic}</button>` : `<div class="jar">${pic}</div>`;
}
const jars = (k, mini) => `<div class="jars${mini ? ' mini' : ''}">${k.jars.map((j) => jar(k, j)).join('')}</div>`;
const total = (k) => Object.values(k.bal).reduce((a, b) => a + b, 0);
const jname = (k, key) => esc(k.jars.find((j) => j.key === key)?.name);
const who = (i) => (i === S.me.id ? 'you' : esc(S.family.find((x) => x.id === i)?.name ?? 'someone'));
const hustles = (k) => k.jars.filter((j) => j.kind === 'hustle' && (j.came || j.went)).map((j) => `<div class="row"><div class="grow"><b>${esc(j.name)}</b><small>${usd(j.came)} in, ${usd(j.went)} out</small></div><span class="amt">${j.came < j.went ? 'Down' : 'Made'} ${usd(Math.abs(j.came - j.went))}</span></div>`);
// What a waiting request is asking for, in words.
const wants = (a, P) => {
  const k = kid(a.child), n = P ? esc(k.name) : 'You', v = P ? 's' : '';
  if (a.assistant) return `${esc(a.assistant)} wants to ${a.kind === 'spend' ? `record ${usd(a.amount)} of spending from` : `add ${usd(a.amount)} to`} ${P ? `${esc(k.name)}'s` : 'your'} ${jname(k, a.jar)}`;
  return { spend: `${n} ask${v} to spend ${usd(a.amount)} from ${jname(k, a.jar)}`, send: `${n} want${v} to send ${usd(a.amount)} to ${who(a.to)} from ${jname(k, a.jar)}`, back: `${n} paid ${usd(a.amount)} and want${v} it back in ${jname(k, a.jar)}`, earned: `${n} earned ${usd(a.amount)} for ${jname(k, a.jar)}.${P ? ' Approve once you have the money.' : ''}` }[a.kind];
};
// Before a parent approves: does this take Spend below zero?
const dips = (a) => {
  const k = kid(a.child), after = k.bal.spend - a.amount; if (a.jar !== 'spend' || !['spend', 'send'].includes(a.kind) || after >= 0) return '';
  return `<small class="neg">${after < -k.debt ? `${jname(k, 'spend')} doesn't have enough now. It has ${usd(k.bal.spend)}.` : `This takes ${jname(k, 'spend')} to ${usd(after)}.`}</small>`;
};
const goals = (k) => S.goals.filter((g) => g.child === k.id).map((g) => {
  const have = Math.max(0, k.bal[g.jar]), p = Math.min(100, Math.floor(have / g.target * 100)), j = k.jars.find((x) => x.key === g.jar), met = have >= g.target;
  return `<div class="row"><div class="grow"><div class="top"><h3>${esc(g.name)}</h3><span class="amt${met ? ' met' : ''}">${met ? 'You did it!' : p + '%'}</span></div><div class="bar"><i style="width:${p}%;background:var(--${esc(j.color)})"></i></div><small>${met ? `Enough saved for ${usd(g.target)}` : `${usd(have)} of ${usd(g.target)}`} in ${esc(j.name)}</small>${g.assistant ? `<small>Added by ${esc(g.assistant)}</small>` : ''}</div>${dots('goalmenu', g.id, `More for ${g.name}`)}</div>`;
});
// One jar's own page: what went in, what went out, and the balance after each.
let J = null;
const fetchJar = async () => { const mine = J, v = await call(`/api/jar?child=${J.c}&jar=${encodeURIComponent(J.key)}&show=${J.show}&limit=${J.limit}`); if (J === mine) J.v = v; };
function leaveJar() { if (!J) return; const y = J.y; J = null; draw(); scrollTo(0, y); }
addEventListener('popstate', leaveJar); // the phone's own back button
function jarPage(P) {
  const k = kid(J.c), v = J.v, j = k?.jars.find((x) => x.key === J.key); if (!j) return null;
  const month = (d) => MONTHS[+d.slice(5, 7) - 1] + ' ' + d.slice(0, 4), t = J.show === 'all' ? '' : J.show === 'in' ? 'Nothing has come in yet.' : 'Nothing has gone out yet.'; let at = '', rows = '';
  for (const e of v.rows) {
    if (month(e.day) !== at) rows += `${at ? '</div>' : ''}<h2>${at = month(e.day)}</h2><div>`;
    rows += `<div class="row"><div class="grow"><b>${esc(e.note)}</b><small>${nice(e.day)}${e.undone ? ' (reversed)' : ''}</small></div><div class="sum"><span class="amt">${e.amount > 0 ? '+' : ''}${usd(e.amount)}</span><small>Balance ${usd(e.after)}</small></div></div>`;
  }
  const id = `${k.id}:${J.key}`, tabs = [['all', 'All'], ['in', 'Money in'], ['out', 'Money out']].map(([i, n]) => `<button type="button" data-a="jarshow" data-id="${i}" aria-pressed="${i === J.show}">${n}</button>`).join('');
  return { title: esc(j.name), sub: `<p>${P ? esc(k.name) + "'s balance" : 'Your balance'}: <b>${usd(v.balance)}</b></p>`,
    main: `<p style="margin-top:14px">${btn('jarback', '', '← Back')}</p><div class="one">${jar(k, j, false)}</div><p class="mid">This month: <b>${usd(v.month.came)}</b> in, <b>${usd(v.month.went)}</b> out</p>${j.rate ? `<p class="mid soft">Earns ${j.rate}% interest on the 1st of each month.</p>` : ''}${J.key === 'spend' ? owes(k, P) : ''}`
      + `<div class="btns" style="margin-top:14px">${P ? btn('add', id, 'Add money', 1) + btn('spent', id, 'Record spending') : ''}${P || !FIRST.includes(J.key) ? btn('editjar', id, 'Rename or change') : ''}</div>`
      + `<div class="pick" role="group" aria-label="Show">${tabs}</div>${rows ? rows + '</div>' : `<p class="soft" style="margin-top:16px">${t || 'Nothing yet.'}</p>`}${v.more ? `<p style="margin-top:14px">${btn('jarmore', '', 'Show older')}</p>` : ''}` };
}
// What a jar's form started from, so it can't undo a change someone else made meanwhile.
const seenJar = (j) => ({ name: j.name, color: j.color, rate: j.rate });
// Which jars earn interest, such as "Save 2%, Camp 1%".
const earning = (k) => k.jars.filter((j) => j.rate).map((j) => `${esc(j.name)} ${j.rate}%`).join(', ');
// What going below zero means for this child right now.
const owes = (k, P) => {
  const b = k.bal.spend, rate = k.debtRate ? ` ${k.debtRate}% is added to what ${P ? 'they' : 'you'} owe on the 1st of each month.` : '';
  if (b < 0) return `<p class="note">${P ? esc(k.name) + ' owes' : 'You owe'} <b>${usd(-b)}</b>.${rate} Money that goes into ${jname(k, 'spend')} pays it back.</p>`;
  return k.debt ? `<p class="soft" style="margin-top:10px">${jname(k, 'spend')} can go down to ${usd(-k.debt)}.${rate}</p>` : '';
};
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const upto = (d) => { if (!d) return ''; const [y, m, n] = d.split('-').map(Number), x = new Date(y, m - 1, n - 1); return x.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }); };
const money = (c) => (c.pay ? usd(c.pay) : 'No pay');
// One turn at a chore. P is true for a parent.
function chore(c, P, who) {
  const by = { once: '', need: 'when it\'s needed', days: 'today', week: 'by ' + upto(c.ends), month: 'by ' + upto(c.ends) }[c.more && c.every !== 'once' ? 'week' : c.every];
  const st = { todo: by || (P ? 'to do' : 'ready to do'), waiting: 'waiting for approval' + (c.assistant ? `, marked done by ${esc(c.assistant)}` : ''), late: 'not done ' + (c.every === 'days' ? 'on ' + nice(c.day) : c.every === 'month' ? 'in ' + MONTHS[+c.day.slice(5, 7) - 1] : 'the week of ' + nice(c.day)), done: (c.missed ? 'missed' : 'done') + (c.next && c.mine ? ', back ' + nice(c.next) : '') }[c.status];
  const x = c.status === 'waiting' && P ? btn('approve', c.id, 'Approve', 1) + btn('redo', c.id, 'Not yet') : c.status === 'todo' && !P ? btn('finish', c.id, 'Done', 1) : c.status === 'todo' ? dots('choremenu', c.id, `More for ${c.title}`) : c.status === 'late' && P ? btn('miss', c.id, 'Decide', 1) + btn('forgive', c.id, 'Let it go') : '';
  return `<div class="row"><div class="grow"><b>${esc(c.title)}</b><small>${P && who ? esc(kid(c.child).name) + ', ' : ''}${P && who ? money(c).replace('No', 'no') : money(c)}${P && who && st === 'waiting for approval' ? '' : ', ' + st}</small>${c.cost && c.status !== 'done' ? `<small>Costs ${usd(c.cost)} if missed</small>` : ''}${P && c.added ? `<small>Chore added by ${esc(c.added)}</small>` : ''}</div>${x ? `<div class="btns">${x}</div>` : ''}</div>`;
}
const dayList = (n) => (n === 127 ? 'Every day' : n === 62 ? 'Monday to Friday' : n === 65 ? 'Weekends' : DAYS.filter((d, i) => n & (1 << i)).map((d) => d + 's').join(', '));
// A whole chore plan, for parents.
function planRow(c) {
  const when = { once: 'Once', days: dayList(c.days), week: 'Every week', month: 'Every month', need: 'Whenever it\'s needed' }[c.every], names = c.kids.map((i) => esc(kid(i).name));
  return `<div class="row"><div class="grow"><b>${esc(c.title)}</b><small>${when}${c.from ? `, ${MONTHS[c.from - 1]} to ${MONTHS[c.to - 1]}` : ''}, ${money(c).toLowerCase()}${c.on ? '' : ' (out of season)'}</small><small>${names.length > 1 ? `Turns: ${names.join(', then ')}` : names[0] ?? 'Nobody yet'}${c.on ? (c.turns ? '. Changes ' + nice(c.turns) : '') : '. Starts ' + nice(c.turns)}</small>${c.assistant ? `<small>Added by ${esc(c.assistant)}</small>` : ''}</div>${btn('editchore', c.id, 'Edit')}</div>`;
}
// Quick answers a child can give to recent money: thanks for what came in, or pay the same again.
const recent = (d) => new Date(S.today) - new Date(d) < 14 * 864e5;
const replies = (g, sum) => (!recent(g.day) ? '' : sum > 0 && ['send', 'add'].includes(g.kind) && !g.thanks.some((t) => t.id === S.me.id) ? btn('thank', g.grp, 'Say thanks') : sum < 0 && g.kind === 'send' && S.family.some((x) => x.id === g.other) ? btn('again', g.grp, 'Pay again') : '');
// Money people have asked each other for.
function asked(part) {
  const me = S.me.id, on = (q) => ['waiting', 'checking'].includes(q.status), row = (q, t, b) => `<div class="row stack"><div class="grow"><b>${esc(q.note)}</b><small>${t}</small></div>${b ? `<div class="btns">${b}</div>` : ''}</div>`;
  const mine = S.asks.filter((q) => q.payer === me && on(q)).map((q) => row(q, `${who(q.asker)} asked you for ${usd(q.amount)}${q.status === 'checking' ? '. Waiting for a parent to OK it' : q.nudged ? '. They sent a reminder' : ''}`, q.status === 'waiting' ? btn('payask', q.id, 'Pay', 1) + btn('noask', q.id, 'No thanks') : ''));
  const sent = S.asks.filter((q) => q.asker === me).map((q) => row(q, { waiting: `Waiting for ${who(q.payer)} to pay ${usd(q.amount)}`, checking: `${who(q.payer)} said yes to ${usd(q.amount)}. A parent has to OK it`, paid: `${who(q.payer)} paid ${usd(q.amount)}`, declined: `${who(q.payer)} said no to ${usd(q.amount)}` }[q.status], q.status === 'waiting' ? (q.day !== S.today && q.nudged !== S.today ? btn('nudge', q.id, 'Remind') : '') + btn('dropask', q.id, 'Cancel') : ''));
  const kids = S.asks.filter((q) => q.asker !== me && q.payer !== me && on(q)).map((q) => row(q, `${who(q.asker)} asked ${who(q.payer)} for ${usd(q.amount)}`, q.status === 'waiting' ? btn('dropask', q.id, 'Remove') : ''));
  return part === 'mine' ? (mine.length ? `<h2>Asked you for money</h2><div>${mine.join('')}</div>` : '') : (sent.length ? `<h2>You asked for</h2><div>${sent.join('')}</div>` : '') + (kids.length ? `<h2>Between the kids</h2><div>${kids.join('')}</div>` : '');
}
const sumOf = (g) => g.parts.reduce((a, x) => a + x.amount, 0), plus = (c) => (c > 0 ? '+' : '') + usd(c);
// Entries under a heading for each month. Tap one for the details and, for parents, Undo.
function activity(P) {
  const rows = S.log.filter((g) => !only || g.child === only); let at = '', h = ''; const month = (d) => (d === S.today ? 'Today' : MONTHS[+d.slice(5, 7) - 1] + ' ' + d.slice(0, 4));
  for (const g of rows) {
    const sum = sumOf(g), jar = g.parts.length === 1 ? esc(g.parts[0].jar) : `${g.parts.length} jars`;
    if (month(g.day) !== at) h += `${at ? '</div>' : ''}<h2>${at = month(g.day)}</h2><div>`;
    h += `<div class="row"><button type="button" class="ln" data-a="entry" data-id="${esc(g.grp)}:${g.child}"><span class="grow"><b>${esc(g.note)}</b><small>${P && !only ? esc(kid(g.child).name) + ', ' : ''}${jar}${g.day === S.today ? '' : ', ' + nice(g.day)}${g.undone ? ' (reversed)' : ''}</small>${g.thanks.length ? `<small class="ty">${g.thanks.map((t) => (t.id === S.me.id ? 'You' : esc(t.name))).join(' and ')} said thanks</small>` : ''}</span><span class="amt${sum > 0 ? ' in' : ''}">${plus(sum)}</span></button>${!P && !g.undone && !g.reverses ? replies(g, sum) : ''}</div>`;
  }
  return h ? h + '</div>' : '<p class="soft" style="margin-top:20px">Nothing yet.</p>';
}

// Which child Activity shows, or 0 for everyone. Which parts of Settings are open.
let only = 0; const unfolded = new Set();
const fold = (id, t, body, on) => `<details class="fold" data-fold="${id}"${on || unfolded.has(id) ? ' open' : ''}><summary>${t}</summary>${body}</details>`;
document.addEventListener('toggle', (e) => { const f = e.target.dataset?.fold; if (f) unfolded[e.target.open ? 'add' : 'delete'](f); }, true);
// What changed in each version, newest first. Children see only what is for them.
const news = (P) => NEWS.map((n) => ({ ...n, is: [...(n.all ?? []), ...(P && n.parents ? n.parents : [])] })).filter((n) => n.is.length)
  .map((n) => fold('v' + n.v, `<span>${esc(n.title)}<small>Version ${n.v}, ${nice(n.day).replace(/^\w+, /, '')}, ${n.day.slice(0, 4)}${n.v === MINE ? '. You have this one.' : ''}</small></span>`, `<ul>${n.is.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`)).join('')
  + (P ? '<p class="soft" style="margin-top:12px"><a href="https://github.com/jaggster74/dimbledime/blob/main/CHANGELOG.md" target="_blank" rel="noopener">Every change, in detail</a></p>' : '');
// Screens
function draw() {
  if (!S) return;
  if (!S.me) { I = null; return S.setup === undefined ? null : signIn(); }
  if (I) return; // don't wipe a half-finished import
  const P = S.me.role === 'parent', k = P ? null : S.kids[0];
const mine = S.asks.filter((q) => q.payer === S.me.id && q.status === 'waiting').length, todo = { home: (P ? S.requests.length + S.chores.filter((c) => c.status === 'waiting').length : 0) + mine, chores: P ? 0 : S.chores.filter((c) => c.status === 'todo' && c.every !== 'need').length };
  $('nav').innerHTML = [['home', 'Home'], ['chores', 'Chores'], ['log', 'Activity'], ['set', 'Settings']].map(([i, n]) => `<button data-a="tab" data-id="${i}"${i === tab ? ' aria-current="page"' : ''}>${pic(i)}<span>${n}</span>${todo[i] ? `<i class="count">${todo[i]}<span class="sr"> waiting</span></i>` : ''}</button>`).join('');
  const title = { home: P ? 'Dimbledime' : esc(k.name) + "'s jars", chores: 'Chores', log: 'Activity', set: 'Settings' }[tab];
  let sub = '', m = '';
  const page = J?.v && jarPage(P);
  if (page) { $('hero').innerHTML = `<h1>${page.title}</h1>${page.sub}`; $('main').innerHTML = page.main; return; }
  J = null;
  if (tab === 'home' && P) {
    const waiting = S.chores.filter((c) => c.status === 'waiting'), w = waiting.length + S.requests.length, all = S.kids.reduce((a, x) => a + total(x), 0);
    sub = `<p>${S.kids.length ? `${all < 0 ? `The kids owe you <b>${usd(-all)}</b>` : `You owe the kids <b>${usd(all)}</b>`} in total. ${w ? w + ' waiting for you.' : 'Nothing is waiting for you.'}` : 'Add a child to open their jars.'}</p>`;
    if (S.copies.late) m += `<p class="note" style="margin-top:20px"><b>The daily copy of your records isn't working.</b> ${S.copies.last ? `The last one was made ${nice(S.copies.last)}.` : 'Dimbledime can\'t find one.'} The computer Dimbledime runs on may be out of space. Download a full backup in <b>Settings</b>, then see "Look after it" in the guides.</p>`;
    if (w) m += '<h2>Needs your OK</h2><div>' + S.requests.map((a) => `<div class="row stack"><div class="grow"><b>${esc(a.note)}</b><small>${wants(a, 1)}</small>${dips(a)}</div><div class="btns">${btn('yes', a.id, 'Approve', 1)}${btn('part', a.id, 'Change')}${btn('no', a.id, 'Decline')}</div></div>`).join('') + waiting.map((c) => chore(c, 1, 1)).join('') + '</div>' + (waiting.length > 1 ? `<p style="margin-top:10px">${btn('okall', '', `Approve all ${waiting.length} chores`)}</p>` : '');
    m += asked('mine') + (S.kids.length ? '<h2>Kids</h2>' : '') + S.kids.map((k) => `<section class="kid"><div class="top"><h3>${esc(k.name)}</h3><span class="amt">${usd(total(k))}</span></div><small>Next allowance: ${usd(k.allowance)} on ${nice(k.next)}</small>${jars(k, 1)}${k.bal.spend < 0 ? `<div style="margin-bottom:14px">${owes(k, 1)}</div>` : ''}<div class="btns">${btn('add', k.id, 'Add money', 1)}${btn('spent', k.id, 'Record spending')}${dots('kidmenu', k.id, `More for ${k.name}`)}</div>${hustles(k).length ? '<div class="hus">' + hustles(k).join('') + '</div>' : ''}</section>`).join('') + (S.kids.length ? '<small>Tap a jar to see what went in and out. The more coins, the more money. A full jar holds $500 or more.</small>' : `<p style="margin-top:20px">${btn('newkid', '', 'Add a child', 1)}</p>`) + asked();
  } else if (tab === 'home') {
    sub = `<p>${usd(total(k))} altogether. Next allowance: ${usd(k.allowance)} on ${nice(k.next)}.</p>`;
    const tile = (a, i, t, go) => `<button type="button" data-a="${a}" data-id="${k.id}"${go ? ' class="go"' : ''}>${pic(i)}<span>${t}</span></button>`;
    m = `<section class="kid own">${jars(k)}</section>${asked('mine')}<div class="tiles">${tile('ask', 'ask', 'Ask to spend', 1)}${S.family.length ? tile('send', 'send', 'Send money') : ''}${tile('move', 'move', 'Move money')}${tile('mymenu', 'dots', 'More')}</div><div class="top"><h2>Saving for</h2>${btn('goal', k.id, 'Add a goal')}</div>${list(goals(k), 'Pick something to save for, and watch it fill up.')}${hustles(k).length ? '<h2>Side hustles</h2><div>' + hustles(k).join('') + '</div>' : ''}${asked()}`;
    if (S.requests.length) m += '<h2>Waiting for a parent</h2><div>' + S.requests.map((a) => `<div class="row"><div class="grow"><b>${esc(a.note)}</b><small>${wants(a)}</small></div>${a.assistant ? '' : btn('cancelreq', a.id, 'Cancel')}</div>`).join('') + '</div>';
    if (S.answers.length) m += '<h2>What your parents said</h2><div>' + S.answers.map((a) => `<div class="row"><div class="grow"><b>${esc(a.note)}</b><small>${a.status === 'declined' ? 'Declined' : a.paid < a.amount ? `Approved ${usd(a.paid)} of ${usd(a.amount)}` : 'Approved ' + usd(a.paid)}, ${nice(a.answered)}</small>${a.reply ? `<small>“${esc(a.reply)}”</small>` : ''}</div></div>`).join('') + '</div>';
    if (k.bal.spend < 0) m = owes(k) + m;
    if (earning(k)) m += `<p class="soft" style="margin-top:24px">Interest you get on the 1st of each month: ${earning(k)}.</p>`;
  } else if (tab === 'chores') {
    sub = `<p>${P ? "Approved chores are paid using each child's jar split." : 'Tap Done. A parent approves it, then you get paid.'}</p>`;
    const late = S.chores.filter((c) => c.status === 'late'), now = S.chores.filter((c) => c.status !== 'late');
    if (P) {
      if (late.length) m += `<h2>Not done in time</h2><p class="soft">Nothing is charged unless you say so.</p><div>${late.map((c) => chore(c, 1, 1)).join('')}</div>`;
      const ok = now.filter((c) => c.status === 'waiting');
      if (ok.length) m = `<h2>Needs your OK</h2><div>${ok.map((c) => chore(c, 1, 1)).join('')}</div>${ok.length > 1 ? `<p style="margin-top:10px">${btn('okall', '', `Approve all ${ok.length} chores`)}</p>` : ''}` + m;
      for (const x of S.kids) { const l = now.filter((c) => c.child === x.id && c.status !== 'waiting'); if (l.length) m += `<h2>${esc(x.name)}</h2><div>${l.map((c) => chore(c, 1)).join('')}</div>`; }
      if (!S.plans.length) m += '<p class="soft" style="margin-top:20px">No chores yet.</p>';
      if (S.kids.length) m += `<p style="margin-top:20px">${btn('newchore', '', 'Add a chore', 1)}</p>`;
      if (S.plans.length) m += fold('plans', `All chores (${S.plans.length})`, `<div>${S.plans.map(planRow).join('')}</div>`);
    } else {
      m = gap + list(now.map((c) => chore(c)), 'No chores right now.');
      if (late.length) m += `<h2>Not done in time</h2><div>${late.map((c) => chore(c)).join('')}</div>`;
      if (S.coming.length) m += `<h2>Your next turns</h2><div>${S.coming.map((c) => `<div class="row"><div class="grow"><b>${esc(c.title)}</b><small>Starts ${nice(c.day)}</small></div></div>`).join('')}</div>`;
    }
  } else if (tab === 'log') {
    if (only && !kid(only)) only = 0;
    sub = `<p>${P ? 'Tap an entry for the details, or to undo it.' : 'Everything in and out of your jars.'}</p>`;
    m = (P && S.kids.length > 1 ? `<div class="chips" role="group" aria-label="Show">${[{ id: 0, name: 'Everyone' }, ...S.kids].map((x) => `<button type="button" data-a="only" data-id="${x.id}" aria-pressed="${x.id === only}">${esc(x.name)}</button>`).join('')}</div>` : '') + activity(P) + (S.more ? `<p style="margin-top:14px">${btn('older', '', 'Show older')}</p>` : '');
  } else {
    sub = `<p>Signed in as ${esc(S.me.name)}.</p>`;
    if (P) {
      m = '<h2>Children</h2>' + list(S.kids.map((k) => `<div class="row"><div class="grow"><b>${esc(k.name)}</b><small>${usd(k.allowance)} ${k.monthly ? 'on the 1st of each month' : 'every ' + DAYS[k.weekday]}</small><small>${earning(k) ? 'Monthly interest: ' + earning(k) : 'No interest'}</small><small>Signs in as ${esc(k.username)}</small></div><div class="btns">${btn('editkid', k.id, 'Edit')}${dots('kidset', k.id, `More for ${k.name}`)}</div></div>`), 'No children yet.') + `<p style="margin-top:14px">${btn('newkid', '', 'Add a child', 1)}</p>`;
      m += '<h2>Parents</h2><div>' + S.parents.map((p) => `<div class="row"><div class="grow"><b>${esc(p.name)}</b><small>Signs in as ${esc(p.username)}</small></div>${p.id === S.me.id ? '' : dots('parentmenu', p.id, `More for ${p.name}`)}</div>`).join('') + `</div><p style="margin-top:14px">${btn('newparent', '', 'Add a parent')}</p>`;
      m += `<h2>Family rules</h2><div class="row"><div class="grow"><b>Children paying each other or you</b><small>${S.freeSend ? `Up to ${usd(S.freeSend)} a day each without asking. More needs your OK.` : 'Every payment needs your OK.'}</small></div>${btn('free', '', 'Change')}</div><div class="row"><div class="grow"><b>Chore turns</b><small>The next child takes over every ${DAYS[S.weekDay]}.</small></div>${btn('weekday', '', 'Change')}</div>`;
      m += `<h2>Note to the family</h2><div class="row"><div class="grow">${S.notice ? `<b>${esc(S.notice.text)}</b><small>From ${esc(S.notice.by)}. Goes away by itself after a day.</small>` : '<small>Shows at the top of everyone\'s app for a day, such as “Updating at 8 PM.”</small>'}</div>${S.notice ? btn('nonote', '', 'Remove') : btn('newnote', '', 'Write one')}</div>`;
      m += fold('import', 'Import history', (S.kids.length ? `<p>Bring in balances and history from FamZoo, or any spreadsheet saved as CSV.</p><p class="btns" style="margin-top:12px">${btn('import', '', 'Import a file')}</p>` : '<p class="soft">Add your children first.</p>') + (S.imports.length ? '<div style="margin-top:10px">' + S.imports.map((x) => `<div class="row"><div class="grow"><b>${esc(x.file)}</b><small>${x.entries} ${x.entries === 1 ? 'entry' : 'entries'}, ${nice(x.day)}${x.undone ? ' (undone)' : ''}</small></div>${x.undone ? '' : btn('unimport', x.id, 'Undo')}</div>`).join('') + '</div>' : ''));
      m += fold('records', 'Downloads and backup', `<div><div class="row"><div class="grow"><b>Spreadsheet</b><small>Every entry for every child, for Excel or Google Sheets.</small></div>${btn('history', '', 'Download')}</div><div class="row"><div class="grow"><b>Full backup</b><small>Everything in the app, ready to restore. Keep it on another device.</small><small>Last downloaded: ${S.copies.saved ? nice(S.copies.saved) + ', ' + S.copies.saved.slice(0, 4) : 'never'}</small></div>${btn('backup', '', 'Download')}</div></div>`);
      const h = S.assistants;
      m += fold('ai', `AI assistants${h.list.length ? ` (${h.list.length})` : ''}`, '<p>Connect Claude, Grok, Gemini, ChatGPT or another assistant, and ask it about the jars.</p>'
        + (h.open ? `<div class="note"><p><b>Ready to connect for ${h.open} more ${h.open === 1 ? 'minute' : 'minutes'}.</b> In the assistant's settings, add a custom connector and paste this address:</p><p style="margin:8px 0"><code>${esc(h.address)}</code></p>${h.address.startsWith('https:') ? '' : "<p>Assistants on the web can't reach this address. They need one that starts with https and works away from home.</p>"}<p class="btns" style="margin-top:8px">${btn('copyaddress', '', 'Copy address', 1)}${btn('closebots', '', 'Stop')}</p></div>` : `<div class="row"><div class="grow"><b>Address for assistants</b><small><code>${esc(h.address)}</code></small><small>A new one can use it only after you choose Connect an assistant, or make it a key.</small></div>${btn('copyaddress', '', 'Copy')}</div><p class="soft" style="margin-top:10px"><a href="https://github.com/jaggster74/dimbledime/blob/main/docs/assistants.md" target="_blank" rel="noopener">How to connect one</a></p>`)
        + (h.list.length ? '<div style="margin-top:10px">' + h.list.map((b) => `<div class="row stack"><div class="grow"><b>${esc(b.name)}</b><small>${b.level === 'read' ? 'Read only' : b.free ? `Read and write, up to ${usd(b.free)} a day without your OK` : 'Read and write, with your OK'}</small><small>${b.kids.map((i) => kid(i)?.name).filter(Boolean).map(esc).join(', ') || 'No children'}</small><small>${b.site === 'this computer' ? 'A program on a computer' : b.site ? 'Connected to ' + esc(b.site) : 'Uses a key'}. Added by ${esc(b.by)} ${nice(b.day)}. ${b.used ? 'Last used ' + nice(b.used) : 'Not used yet'}.</small></div><div class="btns">${btn('editbot', b.id, 'Change')}${btn('endbot', b.id, 'Disconnect')}</div></div>`).join('') + '</div>' : '')
        + (S.kids.length ? `<p class="btns" style="margin-top:14px">${h.open ? '' : btn('openbots', '', 'Connect an assistant')}${btn('newkey', '', 'Make a key')}</p>` : '<p class="soft" style="margin-top:10px">Add your children first.</p>'), h.open);
      if (S.archived.length) m += fold('archived', `Archived (${S.archived.length})`, '<div>' + S.archived.map((u) => `<div class="row"><div class="grow"><b>${esc(u.name)}</b><small>${u.role === 'child' ? 'Child' : 'Parent'}, username: ${esc(u.username)}</small></div>${btn('restore', u.id, 'Restore')}</div>`).join('') + '</div>');
    }
    else m = `<h2>Your history</h2><p>A spreadsheet of everything in and out of your jars.</p><p class="btns" style="margin-top:12px">${btn('history', '', 'Download')}</p>`;
    m += fold('news', "What's new", `<div class="news">${news(P)}</div>`) + `<h2>Your account</h2><p class="btns">${btn('password', '', 'Change password')}${btn('logout', '', 'Sign out')}</p>${MINE ? `<p class="soft" style="margin-top:28px">Dimbledime version ${esc(MINE)}</p>` : ''}`;
  }
  if (S.notice && tab !== 'set') m = `<p class="note" style="margin-top:20px"><b>${esc(S.notice.by)}:</b> ${esc(S.notice.text)}</p>` + m;
  $('hero').innerHTML = `<h1>${title}</h1>${sub}`; $('main').innerHTML = m;
}
function signIn() {
  const first = S.setup; $('nav').innerHTML = '';
  if ($('gate')?.dataset.first === String(first)) return; // don't wipe a half-typed form
  $('hero').innerHTML = `<h1>Dimbledime</h1><p>${first ? 'Set up the first parent account.' : 'Sign in to see the jars.'}</p>`;
  $('main').innerHTML = `<form id="gate" class="sign" data-first="${first}" novalidate>${first ? inp('code', "Setup code from the server's log", '', 'autocomplete="off" autocapitalize="none"') + inp('name', 'Your first name', '', 'autocomplete="given-name"') : ''}${inp('username', 'Username', '', 'autocomplete="username" autocapitalize="none" spellcheck="false"')}${inp('password', first ? 'Password, at least 10 characters' : 'Password or PIN', '', `type="password" autocomplete="${first ? 'new' : 'current'}-password"`)}<p class="err" id="gateerr" role="alert"></p><button class="go">${first ? 'Create account' : 'Sign in'}</button></form>`;
  $('gate').onsubmit = async (e) => {
    e.preventDefault(); const b = e.target.querySelector('button'); b.disabled = true;
    try { await call(first ? '/api/setup' : '/api/login', { ...(first && { code: val('code'), name: val('name') }), username: val('username'), password: $('f-password').value }); tabs.postMessage(0); await load(); }
    catch (x) { if ($('gateerr')) $('gateerr').textContent = x.message; }
    b.disabled = false;
  };
}

// Forms
const inp = (i, l, v = '', x = '') => `<label for="f-${i}">${l}</label><input id="f-${i}" value="${esc(v)}" ${x}>`;
const num = 'type="number" inputmode="decimal" step="0.01" min="0"';
const sel = (i, l, o, v) => `<label for="f-${i}">${l}</label><select id="f-${i}">${o.map(([a, t]) => `<option value="${esc(a)}"${a == v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
const val = (i) => $('f-' + i).value.trim(), jopt = (k, bal) => k.jars.map((j) => [j.key, j.name + (bal ? ', ' + usd(k.bal[j.key]) : '')]);
const colors = (v) => `<fieldset class="hues"><legend>Color</legend>${COLORS.map((c) => `<label style="--c:var(--${c})"><input type="radio" name="hue" value="${c}" aria-label="${c}"${c === v ? ' checked' : ''}></label>`).join('')}</fieldset>`;
const hue = () => document.querySelector('[name=hue]:checked')?.value;
const cents = (i) => { const n = Math.round(parseFloat(val(i)) * 100); return Number.isFinite(n) ? n : -1; };
function open(title, fields, ok, fn) { $('dt').textContent = title; $('fields').innerHTML = fields; $('ok').textContent = ok; $('err').textContent = ''; $('fields').onchange = $('fields').oninput = null; submit = fn; $('ok').hidden = !fn; $('cancel').textContent = fn ? 'Cancel' : 'Close'; $('dlg').close(); $('dlg').showModal(); $('dlg').scrollTop = 0; }
// A list of things to do. Picking one closes it. Each is [action, id, name, what it does].
const menu = (title, items, top = '') => open(title, top + `<div class="menu">${items.filter(Boolean).map(([a, id, t, d]) => `<button type="button" class="mi" data-a="${a}" data-id="${esc(id)}"><b>${t}</b>${d ? `<small>${d}</small>` : ''}</button>`).join('')}</div>`, '', null);
// A percentage. Blank means none, and anything that isn't a number is refused rather than read as none.
const pc = (i) => ($('f-' + i).validity.badInput ? -1 : Number(val(i)) || 0);
const cell = (i, l, v, x) => `<input id="f-${esc(i)}" aria-label="${esc(l)}" value="${v}" type="number" step="0.01" min="0" max="100" ${x}>`;
const secret = (i, l, auto) => inp(i, l, '', `type="password" autocomplete="${auto}"`);

const A = {
  tab(i) { I = null; if (J?.pushed) history.back(); J = null; tab = i; draw(); scrollTo(0, 0); },
  only(i) { only = +i; draw(); },
  kidmenu(i) { const k = kid(i); menu(k.name, [['move', i, 'Move money', 'Between their own jars'], S.kids.length > 1 && ['transfer', i, 'Send to a brother or sister', 'From their jars to another child'], ['askfor', i, 'Ask them for money', 'They choose whether to pay you'], ['newjar', i, 'Add a jar', 'For saving, spending or a side hustle'], ['editkid', i, 'Allowance, interest and sign-in', 'How much, how often and how it is split']]); },
  mymenu(i) { menu('More', [S.family.length && ['askfor', '', 'Ask someone for money', 'Your family can pay you or say no'], ['claim', i, 'Tell a parent about money', 'You earned some, or need to be paid back'], ['newjar', i, 'Add a jar', 'For saving, spending or a side hustle']]); },
  goalmenu(i) { menu(S.goals.find((g) => g.id === +i).name, [['delgoal', i, 'Remove this goal', 'The money stays in the jar']]); },
  choremenu(i) { const c = S.chores.find((x) => x.id === +i); menu(c.title, [['miss', i, 'Mark as missed', 'You choose whether it costs anything'], S.plans.some((p) => p.id === c.chore) && ['editchore', c.chore, 'Edit this chore', 'Pay, days and whose turn it is']]); },
  kidset(i) { const k = kid(i); menu(k.name, [['archive', i, 'Archive', 'Stops their allowance and signs them out. You can undo it.']]); },
  parentmenu(i) { menu(S.parents.find((p) => p.id === +i).name, [['archparent', i, 'Archive', 'Signs them out. You can undo it.']]); },
  entry(i) {
    // A payment between two children is one group with an entry for each, so look for this child's.
    const [g, c] = i.split(':'), e = S.log.find((x) => x.grp === g && x.child === +c), P = S.me.role === 'parent', sum = sumOf(e);
    menu(e.note, [P && !e.reverses && !e.undone && e.kind !== 'import move' && ['undo', g, 'Undo this', 'Adds a matching opposite entry. Nothing is erased.']], `<p class="sumup amt">${plus(sum)}</p><p class="mid soft">${P ? esc(kid(e.child).name) + ', ' : ''}${nice(e.day)}, ${e.day.slice(0, 4)}${e.undone ? ' (reversed)' : ''}</p>${e.parts.map((x) => `<div class="row"><span class="grow">${esc(x.jar)}</span><span class="amt">${plus(x.amount)}</span></div>`).join('')}${e.assistant ? `<p class="soft" style="margin-top:8px">Through ${esc(e.assistant)}</p>` : ''}`);
  },
  okall() {
    const l = S.chores.filter((c) => c.status === 'waiting').map((c) => ({ id: c.id, seen: c.seen, c }));
    open('Approve all these?', `<div>${l.map(({ c }) => `<div class="row"><div class="grow"><b>${esc(c.title)}</b><small>${esc(kid(c.child).name)}</small></div><span class="amt">${money(c)}</span></div>`).join('')}</div><p class="soft" style="margin-top:10px">${usd(l.reduce((a, { c }) => a + c.pay, 0))} in all.</p>`, 'Approve all', async () => {
      let n = 0; try { for (const { id, seen } of l) { await call('/api/act', { action: 'approveChore', args: { id, seen } }); n++; } } catch (x) { await load(); throw new Error(`${n} of ${l.length} approved. ${x.message}`); }
      if (await load()) say(`${n} chores paid`);
    });
  },
  async older() { limit += 200; await load(); },
  add(id) { const [i, key] = String(id).split(':'), k = kid(i); open('Add money for ' + k.name, inp('amt', 'Amount', '', num) + sel('jar', 'Put it in', [['split', 'All jars, using the split'], ...jopt(k)], key) + inp('note', 'What is it for?', 'Gift'), 'Add money', () => act('add', { child: +i, amount: cents('amt'), jar: val('jar'), note: val('note') }, 'Money added')); },
  spent(id) { const [i, key] = String(id).split(':'), k = kid(i); open('Record spending for ' + k.name, inp('amt', 'Amount', '', num) + sel('jar', 'Take it from', jopt(k, 1), key) + inp('note', 'What was it?'), 'Record', () => act('spend', { child: +i, amount: cents('amt'), jar: val('jar'), note: val('note') }, 'Spending recorded')); watch(k); },
  move(i) { const k = kid(i); open('Move money', inp('amt', 'Amount', '', num) + sel('from', 'From', jopt(k, 1)) + sel('to', 'To', jopt(k), 'save'), 'Move', () => act('move', { child: +i, amount: cents('amt'), from: val('from'), to: val('to') }, 'Money moved')); },
  transfer(i) { const k = kid(i); open(`Send ${k.name}'s money`, inp('amt', 'Amount', '', num) + sel('jar', 'From', jopt(k, 1)) + sel('to', 'To', S.kids.filter((x) => x !== k).map((x) => [x.id, x.name])) + inp('note', 'What is it for?') + '<p class="soft" style="margin-top:10px">It goes into their Spend jar.</p>', 'Send', () => act('transfer', { child: +i, amount: cents('amt'), jar: val('jar'), to: +val('to'), note: val('note') }, 'Money sent')); watch(k); },
  send(i, p = {}) { const k = kid(i); open('Send money', inp('amt', 'How much?', p.amt ?? '', num) + sel('to', 'To', S.family.map((x) => [x.id, x.name]), p.to) + sel('jar', 'From', jopt(k, 1)) + inp('note', 'What is it for?', p.note) + `<p class="soft" style="margin-top:10px">${S.freeSend ? `Up to ${usd(S.freeSend)} a day goes right away. A parent has to OK more.` : 'A parent has to OK it first.'}</p>`, 'Send', () => act('send', { amount: cents('amt'), to: +val('to'), jar: val('jar'), note: val('note') }, (v) => (v.waiting ? 'Waiting for a parent to OK it' : 'Money sent'))); watch(k); },
  again(g) { const x = S.log.find((y) => y.grp === g), to = S.family.find((y) => y.id === x.other); A.send(S.me.id, { amt: (-x.parts[0].amount / 100).toFixed(2), to: to.id, note: x.note.slice(`To ${to.name}: `.length) }); },
  thank: (g) => act('thank', { grp: g }, 'Thanks sent'),
  askfor(one) {
    const P = S.me.role === 'parent', who = S.family.filter((x) => !P || x.role === 'child');
    open('Ask for money', `<fieldset><legend>Who are you asking?</legend>${who.map((x) => `<label class="tick"><input type="checkbox" name="who" value="${x.id}"${who.length === 1 || x.id === +one ? ' checked' : ''}> ${esc(x.name)}</label>`).join('')}</fieldset>` + inp('amt', 'How much?', '', num) + sel('how', 'If you pick more than one', [['', 'Each person pays this much'], ['in', 'Split it between them and me'], ['out', 'Split it between them']]) + inp('note', 'What is it for?'), 'Ask', () => act('askFor', { people: [...document.querySelectorAll('[name=who]:checked')].map((x) => +x.value), amount: cents('amt'), split: !!val('how'), includeMe: val('how') === 'in', note: val('note') }, 'Asked'));
  },
  payask(i) {
    const q = S.asks.find((x) => x.id === +i), P = S.me.role === 'parent';
    open(`Pay ${usd(q.amount)}?`, `<p>${who(q.asker)} asked for ${usd(q.amount)}: ${esc(q.note)}</p>` + (P ? '<p class="soft" style="margin-top:10px">It goes into their Spend jar.</p>' : sel('jar', 'From', jopt(S.kids[0], 1))), 'Pay', () => act('payAsk', { id: +i, ...(P ? {} : { jar: val('jar') }) }, (v) => (v.waiting ? 'Waiting for a parent to OK it' : 'Paid')));
    if (!P) watch(S.kids[0], q.amount);
  },
  noask: (i) => act('declineAsk', { id: +i }, 'Declined'),
  dropask: (i) => act('cancelAsk', { id: +i }, 'Cancelled'),
  nudge: (i) => act('nudge', { id: +i }, 'Reminder sent'),
  import() { I = { step: 'pick' }; importer(); scrollTo(0, 0); },
  stopimport() { I = null; draw(); scrollTo(0, 0); },
  backimport() { I.step = 'match'; importer(); scrollTo(0, 0); },
  checkimport: () => runImport(true),
  doimport: () => runImport(false),
  unimport(i) { const x = S.imports.find((y) => y.id === +i); open('Undo this import?', `<p>This takes back all ${x.entries} entries from ${esc(x.file)}. Jars made during the import stay, and you can import the file again.</p>`, 'Undo import', () => act('undoImport', { id: +i }, 'Import undone')); },
  ask(i) { const k = kid(i); open('Ask to spend', inp('amt', 'How much?', '', num) + sel('jar', 'From', jopt(k, 1)) + inp('note', 'What is it?'), 'Send to parent', () => act('request', { amount: cents('amt'), jar: val('jar'), note: val('note') }, 'Sent to a parent')); watch(k); },
  claim(i) { const k = kid(i); open('Tell a parent about money', sel('kind', 'What happened?', [['earned', 'I earned money and gave it to a parent'], ['back', 'I paid for something, please pay me back']]) + inp('amt', 'How much?', '', num) + sel('jar', 'Put it in', jopt(k), k.jars.find((j) => j.kind === 'hustle')?.key) + inp('note', 'What was it for?'), 'Send to parent', () => act('request', { kind: val('kind'), amount: cents('amt'), jar: val('jar'), note: val('note') }, 'Sent to a parent')); },
  yes: (i) => act('approveRequest', { id: +i }, 'Approved'),
  part(i) { const a = S.requests.find((x) => x.id === +i); open('Approve a different amount', `<p>${wants(a, 1)}</p>` + inp('amt', `Approve how much? Up to ${usd(a.amount)}`, (a.amount / 100).toFixed(2), num) + inp('reply', 'Message (optional)', '', 'maxlength="80"'), 'Approve', () => act('approveRequest', { id: +i, amount: cents('amt'), reply: val('reply') }, 'Approved')); if (['spend', 'send'].includes(a.kind)) watch(kid(a.child), undefined, a.jar); },
  no(i) { const a = S.requests.find((x) => x.id === +i); open('Decline this?', `<p>${wants(a, 1)}</p>` + inp('reply', 'Tell them why (optional)', '', 'maxlength="80"'), 'Decline', () => act('declineRequest', { id: +i, reply: val('reply') }, 'Declined')); },
  cancelreq: (i) => act('cancelRequest', { id: +i }, 'Request cancelled'),
  newnote() { open('Note to the family', inp('note', 'Note', '', 'maxlength="140"'), 'Post', () => act('setNotice', { text: $('f-note').value }, 'Posted')); },
  nonote: () => act('clearNotice', {}, 'Removed'),
  free() { open('Paying without asking', '<p>How much can each child send in a day, to a brother, sister or parent, without your OK? Use 0 to approve every payment.</p>' + inp('amt', 'Amount a day', (S.freeSend / 100).toFixed(2), num), 'Save', () => act('setFreeSend', { amount: cents('amt') }, 'Saved')); },
  newjar(i) { open('Add a jar', inp('name', 'Name', '', 'maxlength="24" autocomplete="off"') + sel('kind', 'What is it for?', [['save', 'Saving for something'], ['spend', 'Spending on something'], ['hustle', 'A side hustle']]) + colors(COLORS.find((c) => !kid(i).jars.some((j) => j.color === c)) ?? 'green') + `<p class="soft" style="margin-top:10px">${S.me.role === 'parent' ? `A savings jar starts with the same interest as ${jname(kid(i), 'save')}, and the others with none. To change it, open the jar and choose Rename or change.` : 'Savings jars earn interest if you get any.'} Side-hustle jars show what came in, what went out and what was made.</p>`, 'Add jar', () => act('addJar', { child: +i, name: val('name'), kind: val('kind'), color: hue() }, 'Jar added')); },
  async jar(i) {
    const [c, key] = i.split(':'), v = J = { c: +c, key, show: 'all', limit: 60, y: scrollY };
    try { await fetchJar(); } catch (e) { J = null; throw e; }
    if (J !== v) return;
    try { history.pushState({ jar: 1 }, ''); v.pushed = true; } catch { /* a page inside another one may not be allowed to */ }
    draw(); scrollTo(0, 0);
  },
  jarback() { if (J?.pushed) history.back(); else leaveJar(); },
  async jarshow(i) { J.show = i; J.limit = 60; await fetchJar(); draw(); },
  async jarmore() { J.limit += 200; await fetchJar(); draw(); },
  editjar(i) {
    const [c, key] = i.split(':'), k = kid(c), j = k.jars.find((x) => x.key === key);
    const P = S.me.role === 'parent';
    open(`Change ${j.name}`, inp('name', 'Name', j.name, 'maxlength="24" autocomplete="off"') + colors(j.color) + (P ? inp('rate', 'Monthly interest, % (0 for none)', j.rate, num) : '') + (FIRST.includes(key) ? '' : `<p style="margin-top:14px">${btn('closejar', i, 'Close this jar')}</p>`), 'Save', () => act('editJar', { child: +c, jar: key, seen: seenJar(j), name: val('name'), color: hue(), ...(P && pc('rate') !== j.rate && { rate: pc('rate') }) }, 'Saved'));
  },
  closejar(i) { const [c, key] = i.split(':'), j = kid(c).jars.find((x) => x.key === key); $('dlg').close(); open(`Close ${j.name}?`, '<p>Its history is kept. The jar has to be empty first, so move any money out and remove its goals.</p>', 'Close jar', () => act('closeJar', { child: +c, jar: key, seen: seenJar(j) }, 'Jar closed')); },
  finish: (i) => act('finishChore', chosen(i), 'Nice work. Waiting for a parent.'),
  redo: (i) => act('redoChore', chosen(i), 'Sent back'),
  approve: (i) => act('approveChore', chosen(i), 'Chore paid'),
  miss(i) {
    const c = S.chores.find((x) => x.id === +i), k = kid(c.child);
    open('Missed: ' + c.title, sel('to', 'Who did it instead?', [['', 'A parent, or nobody'], ...S.kids.filter((x) => x !== k).map((x) => [x.id, x.name])]) + inp('amt', `${esc(k.name)} pays them`, ((c.cost || c.pay) / 100).toFixed(2), num) + sel('jar', 'From', jopt(k, 1)) + '<p class="soft" style="margin-top:10px">A brother or sister gets it in their Spend jar. Otherwise it comes back to you. Use 0 to mark it missed for free.</p>', 'Mark as missed', () => act('missChore', { id: c.id, seen: c.seen, to: +val('to') || null, amount: cents('amt'), jar: val('jar') }, 'Marked as missed'));
    watch(k);
  },
  forgive: (i) => act('missChore', { ...chosen(i), amount: 0 }, 'Let go'),
  delchore(i) { const c = S.plans.find((x) => x.id === +i); $('dlg').close(); open(`Remove ${c.title}?`, '<p>It stops for everyone. Anything already waiting for your OK stays, and so does the history.</p>', 'Remove', () => act('removeChore', { id: c.id, seen: c.seen }, 'Chore removed')); },
  editchore(i) { A.newchore(i); },
  weekday() { open('When do chore turns change?', sel('wd', 'Turns change every', DAYS.map((d, n) => [n, d]), S.weekDay) + '<p class="soft" style="margin-top:10px">Weekly chores start again on this day too. The turns going on now end when they were going to. The next ones may run a few days longer, to land on the new day.</p>', 'Save', () => act('setWeekDay', { day: +val('wd') }, 'Saved')); },
  newchore(i) {
    const c = i ? S.plans.find((x) => x.id === +i) : { title: '', pay: null, cost: 0, every: 'week', days: 127, kids: S.kids.length === 1 ? [S.kids[0].id] : [], from: null, to: null };
    const tick = (n, v, t, on) => `<label class="tick"><input type="checkbox" name="${n}" value="${v}"${on ? ' checked' : ''}> ${esc(t)}</label>`, months = (n, l, v) => sel(n, l, MONTHS.map((x, k) => [k + 1, x]), v);
    open(i ? 'Edit ' + c.title : 'Add a chore', inp('title', 'Chore', c.title, 'maxlength="80"')
      + `<fieldset style="margin-top:12px"><legend>Who does it?</legend>${S.kids.map((k) => tick('ck', k.id, k.name, c.kids.includes(k.id))).join('')}</fieldset>`
      + `<div id="turnbox">${sel('now', 'Taking turns. Who has it now?', S.kids.map((k) => [k.id, k.name]), c.kids[0])}<p class="soft" id="turnnote" style="margin-top:6px"></p></div>`
      + sel('every', 'How often?', [['days', 'Every day, or certain days'], ['week', 'Every week'], ['month', 'Every month'], ['need', "Whenever it's needed"], ['once', 'Just once']], c.every)
      + `<fieldset id="daybox" style="margin-top:12px"><legend>Which days?</legend><div class="days">${[1, 2, 3, 4, 5, 6, 0].map((d) => tick('cd', d, DAYS[d], c.days & (1 << d))).join('')}</div></fieldset>`
      + sel('season', 'Which part of the year?', [['', 'All year'], ['1', 'Only some months']], c.from ? '1' : '') + `<div id="monthbox" class="two"><div>${months('from', 'From', c.from ?? 4)}</div><div>${months('to', 'Through', c.to ?? 10)}</div></div>`
      + inp('amt', 'Pays (0 for no pay)', c.pay === null ? '' : (c.pay / 100).toFixed(2), num) + inp('cost', 'Costs them if missed (optional)', (c.cost / 100).toFixed(2), num)
      + (i ? `<p style="margin-top:14px">${btn('delchore', i, 'Remove this chore')}</p>` : ''), i ? 'Save' : 'Add chore', () => {
      const every = val('every'), ticked = [...document.querySelectorAll('[name=ck]:checked')].map((x) => +x.value), on = [...c.kids.filter((k) => ticked.includes(k)), ...ticked.filter((k) => !c.kids.includes(k))], at = Math.max(0, on.indexOf(+val('now'))), kids = [...on.slice(at), ...on.slice(0, at)], some = val('season') === '1';
      return act(i ? 'editChore' : 'addChore', { ...(i ? { id: +i, seen: c.seen } : {}), title: val('title'), kids, every, days: [...document.querySelectorAll('[name=cd]:checked')].reduce((a, x) => a | (1 << x.value), 0), from: some ? +val('from') : null, to: some ? +val('to') : null, pay: val('amt') === '' ? 0 : cents('amt'), cost: val('cost') === '' ? 0 : cents('cost') }, i ? 'Saved' : 'Chore added');
    });
    // Show only the questions that matter for what is picked.
    const show = () => {
      const on = [...document.querySelectorAll('[name=ck]:checked')].map((x) => x.value), every = val('every');
      $('turnbox').hidden = on.length < 2 || every === 'once'; $('daybox').hidden = every !== 'days'; $('monthbox').hidden = val('season') !== '1';
      for (const o of $('f-now').options) o.hidden = o.disabled = !on.includes(o.value);
      if (!on.includes($('f-now').value) && on.length) $('f-now').value = on[0];
      const m = new Date().getMonth() + 1, a = +val('from'), z = +val('to'), off = val('season') === '1' && !(a <= z ? m >= a && m <= z : m >= a || m <= z);
      document.querySelector('label[for=f-now]').textContent = off ? `Taking turns. Who goes first in ${MONTHS[a - 1]}?` : every === 'days' ? 'Taking turns. Who does it next?' : 'Taking turns. Who has it now?';
      $('turnnote').textContent = every === 'month' ? 'The next child takes over on the 1st of each month.' : `The next child takes over every ${DAYS[S.weekDay]}. Change the day in Settings.`;
    };
    $('fields').onchange = show; show();
  },
  goal(i) { open('Add a goal', inp('title', 'What are you saving for?') + inp('amt', 'How much does it cost?', '', num) + sel('jar', 'Save for it in', jopt(kid(i)), 'save'), 'Add goal', () => act('addGoal', { child: +i, jar: val('jar'), name: val('title'), target: cents('amt') }, 'Goal added')); },
  delgoal: (i) => act('removeGoal', { id: +i }, 'Goal removed'),
  undo: (g) => act('undo', { grp: g }, 'Opposite entry added'),
  newkid() { A.editkid(); },
  editkid(i) {
    const k = i ? kid(i) : { name: '', allowance: 500, weekday: 6, debt: 0, debtRate: 0, jars: [['spend', 'Spend', 50, 0], ['save', 'Save', 40, 1], ['give', 'Give', 10, 0]].map(([key, name, pct, rate]) => ({ key, name, pct, rate })) }, js = k.jars.filter((j) => j.kind !== 'hustle');
    open(i ? 'Edit ' + k.name : 'Add a child', inp('name', 'First name or nickname', k.name, 'autocomplete="off"') + (i ? '' : inp('username', 'Username they sign in with', '', 'autocomplete="off" autocapitalize="none"')) + secret('pw', i ? 'New PIN or password (blank keeps the old one)' : 'PIN or password, at least 6 characters', 'new-password') + inp('amt', 'Allowance', (k.allowance / 100).toFixed(2), num) + sel('wday', 'Paid', [...DAYS.map((d, n) => [n, `Every ${d}`]), ['month', 'On the 1st of every month']], k.monthly ? 'month' : k.weekday) + `<div class="rates" role="group" aria-label="Jars"><b>Jar</b><b>Share of allowance, %</b><b>Monthly interest, %</b>${k.jars.map((j) => `<span>${esc(j.name)}</span>${j.kind === 'hustle' ? '<span class="soft">None</span>' : cell('pct-' + j.key, `${j.name}, share of allowance, percent`, j.pct, 'inputmode="numeric"')}${cell('rate-' + j.key, `${j.name}, monthly interest, percent`, j.rate, 'inputmode="decimal"')}`).join('')}</div>` + `<h3 style="margin-top:20px">Going below zero</h3>` + inp('debt', 'How far their Spend jar can go below zero (0 for never)', (k.debt / 100).toFixed(2), num) + inp('drate', 'Monthly interest on what they owe, %', k.debtRate, num) + '<p class="soft" style="margin-top:10px">Interest is added on the 1st, before a monthly allowance is paid. Other jars never go below zero.</p>', 'Save', () => act(i ? 'editChild' : 'addChild', {
      ...(i ? { child: +i, seen: k.seen } : { username: val('username') }), debt: val('debt') === '' ? 0 : cents('debt'), debtRate: Number(val('drate')) || 0, name: val('name'), password: $('f-pw').value, allowance: cents('amt'), monthly: val('wday') === 'month', weekday: val('wday') === 'month' ? k.weekday : +val('wday'), rates: Object.fromEntries(k.jars.map((j) => [j.key, pc('rate-' + j.key)])), split: Object.fromEntries(js.map((j) => [j.key, Number(val('pct-' + j.key))])),
    }, 'Saved'));
  },
  archive(i) { open(`Archive ${kid(i).name}?`, '<p>Their allowance stops, they are signed out, and they disappear from the app. Their history is kept, and you can restore them later in Settings.</p>', 'Archive', () => act('archiveChild', { child: +i }, 'Archived')); },
  archparent(i) { open(`Archive ${S.parents.find((p) => p.id === +i).name}?`, '<p>They are signed out everywhere and can no longer sign in. You can restore them later.</p>', 'Archive', () => act('archiveParent', { id: +i }, 'Archived')); },
  restore: (i) => act('restore', { id: +i }, 'Restored'),
  newparent() { open('Add a parent', inp('name', 'First name', '', 'autocomplete="off"') + inp('username', 'Username', '', 'autocomplete="off" autocapitalize="none"') + secret('pw', 'Password, at least 10 characters', 'new-password'), 'Add parent', () => act('addParent', { name: val('name'), username: val('username'), password: $('f-pw').value }, 'Parent added')); },
  async openbots() { await call('/api/assistants/open', {}); await load(); },
  async closebots() { await call('/api/assistants/close', {}); await load(); },
  async copyaddress() { await copy(S.assistants.address); },
  editbot(i) { const b = S.assistants.list.find((x) => x.id === +i); open(`Change ${b.name}`, choices(S.kids, b) + secret('cur', 'Your password', 'current-password'), 'Save', async () => { await call('/api/assistants/change', { id: +i, ...picked(), password: $('f-cur').value }); if (await load()) say('Saved'); }); watchChoices(); },
  endbot(i) { const b = S.assistants.list.find((x) => x.id === +i); open(`Disconnect ${b.name}?`, '<p>It stops working right away, and anything it asked for that is still waiting is dropped. Chores it marked done still wait for you. What it already did stays in the history, and what it saw may stay in that company\'s chat history.</p>', 'Disconnect', async () => { await call('/api/assistants/end', { id: +i }); if (await load()) say('Disconnected'); }); },
  newkey() {
    open('Make a key', '<p>For tools that ask for a key, such as Claude Code, Grok Build or Antigravity. Anyone who has the key can use it, so treat it like a password.</p>' + choices(S.kids) + secret('cur', 'Your password', 'current-password'), 'Make key', async () => {
      const me = S.me.id, { key } = await call('/api/assistants/key', { ...picked(), password: $('f-cur').value }); await load();
      setTimeout(() => { if (S?.me?.id === me) open('Copy this key now', `<p>It won't be shown again. Send it as <b>Authorization: Bearer</b>, a space, then the key, to this address:</p><p style="margin-top:8px"><code>${esc(S.assistants.address)}</code></p>${inp('key', 'Key', key, 'readonly')}`, 'Copy key', () => copy(key)); });
    }); watchChoices();
  },
  history: () => download('/api/history'),
  backup() { open('Download a full backup', `<p>It holds your family's names, history and settings, and everyone's passwords in scrambled form. Anyone with the file can read your records, so keep it private.</p>${secret('cur', 'Your password', 'current-password')}`, 'Download', async () => { await download('/api/backup', { password: $('f-cur').value }); await call('/api/backup/received', {}).catch(() => {}); }); },
  password() { open('Change password', secret('cur', 'Current password or PIN', 'current-password') + secret('pw', 'New password or PIN', 'new-password') + (S.assistants?.list.some((b) => b.mine) ? '<p class="soft" style="margin-top:10px">This also disconnects the AI assistants you connected.</p>' : ''), 'Change', async () => { await call('/api/password', { current: $('f-cur').value, password: $('f-pw').value }); say('Changed. Other devices were signed out.'); }); },
  async logout() { await call('/api/logout', {}); gone(); tabs.postMessage(0); await load(); },
};
// Importing: pick a file, match accounts to children and jars, check the result, then save.
let I = null;
const LABEL = { date: 'Date', note: 'Description', amount: 'Amount', credit: 'Money in', debit: 'Money out', balance: 'Balance', account: 'Account', person: 'Child or member', type: 'Type (credit or debit)', status: 'Status' };
const plural = (n, w = 'entry', p = 'entries') => `${n} ${n === 1 ? w : p}`;
// Reading a file or checking it can take a while. By then this import may be closed, or someone else signed in.
async function readFiles(files) {
  const tables = [], mine = I;
  for (const f of files) {
    if (f.size > 8e6) throw new Error(`${f.name} is too big.`);
    const t = await f.text(); if (I !== mine) return false;
    if (/^(PK|%PDF|\s*<(!doctype|html|table))/i.test(t)) throw new Error(`${f.name} isn't a CSV file. Download it again and choose CSV.`);
    tables.push({ name: f.name, ...readTable(parseCsv(t)) });
  }
  if (tables.some((t) => t.head.join() !== tables[0].head.join())) throw new Error('Those files have different columns. Import them one at a time.');
  I = { step: 'match', file: files.length > 1 ? `${files.length} files` : files[0].name, head: tables[0].head, map: tables[0].map, body: tables.flatMap((t) => t.body), files: tables.flatMap((t) => t.body.map(() => t.name.replace(/\.\w+$/, ''))), pick: new Map() };
  sortImport(); return true;
}
function sortImport() {
  Object.assign(I, readEntries(I));
  for (const a of I.accounts) if (!I.pick.has(a.id)) {
    const g = suggest(a.label, S.kids), was = a.unnamed ? [] : S.linked.filter((l) => l.name === a.id), last = new Set(was.map((l) => l.child)).size === 1 ? was.at(-1) : null;
    if (last) { I.pick.set(a.id, { child: last.child, jar: last.jar, name: g.name, sure: true, chosen: true, why: '', end: a.end === null ? '' : (a.end / 100).toFixed(2) }); continue; }
    I.pick.set(a.id, { ...jarFor(a, g), child: a.card || g.points ? '' : g.child ?? '', sure: g.sure, chosen: false, end: a.end === null ? '' : (a.end / 100).toFixed(2), why: a.card ? 'This looks like a FamZoo card. Its money is really on the card, not held by you, so it is skipped unless you pick a child.' : g.points ? 'This looks like points, not money, so it is skipped unless you pick a child.' : '' });
  }
}
const jarFor = (a, g) => ({ jar: g.jar ?? (g.hustle ? 'new-hustle' : a.interest || g.saving ? 'new-save' : 'new-spend'), name: g.name });
function importer() {
  const P = '<div class="btns" style="margin-top:20px">', stop = btn('stopimport', '', 'Cancel'); let m = '', sub = '';
  if (I.step === 'pick') {
    sub = '<p>Nothing is saved until you have seen the result.</p>';
    m = `<h2>From FamZoo</h2><ol><li>On a computer, open <b>Bank</b>, then <b>Accounts</b>, then <b>Download</b>.</li><li>Choose <b>CSV</b>, and the longest dates it offers.</li><li>Pick the file below. You can pick several at once.</li></ol><label for="f-file">CSV file</label><input id="f-file" type="file" accept=".csv,.tsv,.txt,text/csv" multiple><p class="err" id="ierr" role="alert"></p>${P}${stop}</div>`;
  } else if (I.step === 'match') {
    const n = I.accounts.reduce((s, a) => s + a.rows.length, 0), need = I.map.date < 0 || (I.map.amount < 0 && I.map.credit < 0) || !n;
    sub = `<p>${esc(I.file)}: ${plural(n)} in ${plural(I.accounts.length, 'account', 'accounts')}.</p>`;
    m = `<details${need ? ' open' : ''}><summary>Which column is which?</summary><p class="soft">Change these if something below looks wrong.</p><div class="cols">${Object.keys(LABEL).map((f) => sel('col-' + f, LABEL[f], [[-1, 'None'], ...I.head.map((h, i) => [i, h || `Column ${i + 1}`])], I.map[f])).join('')}</div></details>`;
    if (need) m += '<p class="err">Pick the date and amount columns above.</p>';
    if (I.bad.length) m += `<p class="note"><b>${plural(I.bad.length, 'line', 'lines')} couldn't be read and will be left out.</b> First one: ${esc(I.bad[0])}</p>`;
    if (I.still) m += `<p class="soft" style="margin-top:12px">${plural(I.still, 'line', 'lines')} moved no money, such as declined purchases, so ${I.still === 1 ? 'it is' : 'they are'} left out.</p>`;
    if (n) m += '<h2>Who does each account belong to?</h2><p class="soft">Names don\'t have to match. Check each one, and skip any you don\'t want.</p>' + I.accounts.map((a, i) => {
      const p = I.pick.get(a.id), k = p.child && kid(p.child), last = a.rows.at(-1), from = a.start?.day ?? a.rows[0].day, to = last?.day ?? from;
      return `<section class="kid"><h3>${esc(a.label)}</h3><small>${plural(a.rows.length)}, ${nice(from)} ${from.slice(0, 4)} to ${nice(to)} ${to.slice(0, 4)}.${last ? ` Latest: ${esc(last.note || 'no description')}, ${usd(last.c)}` : ''}</small><small><b>Ends at ${usd(a.end ?? a.sum)}</b></small>${p.why && !p.child ? `<p class="note">${p.why}</p>` : ''}${p.child && !p.sure ? '<p class="note">This is a guess. Please check it.</p>' : ''}${sel(`who-${i}`, 'Child', [['', 'Skip this account'], ...S.kids.map((x) => [x.id, x.name])], p.child)}${k ? sel(`jar-${i}`, 'Jar', [...jopt(k), ['new-save', 'New savings jar'], ['new-spend', 'New spending jar'], ['new-hustle', 'New side-hustle jar']], p.jar) + (p.jar.startsWith('new-') ? inp(`name-${i}`, "New jar's name", p.name, 'maxlength="24"') : '') + (a.start ? '' : inp(`end-${i}`, 'Balance in this account at the end of the file', p.end, 'inputmode="decimal" placeholder="Leave blank if you don\'t know"')) : ''}</section>`;
    }).join('');
    m += `<p class="err" id="ierr" role="alert"></p>${P}${need ? '' : btn('checkimport', '', 'See the result', 1)}${stop}</div>`;
  } else {
    const v = I.result, skipped = v.accounts.reduce((s, a) => s + a.skipped, 0);
    sub = '<p>This is what each jar will look like. Nothing is saved yet.</p>';
    m = `<h2>${v.added ? `${plural(v.added)} to add` : 'Nothing new to add'}</h2>${skipped ? `<p class="soft">${plural(skipped)} already imported, so skipped.</p>` : ''}<div>${v.jars.map((j) => `<div class="row"><div class="grow"><b>${esc(kid(j.child).name)}, ${esc(j.name)}</b><small>${j.isNew ? 'New jar' : `Has ${usd(j.before)} now`}</small>${j.file !== null && j.file !== j.after ? `<small class="off">The file says ${usd(j.file)}</small>` : ''}</div><span class="amt">${usd(j.after)}</span></div>`).join('')}</div>`;
    const off = v.accounts.map((a, i) => ({ ...a, label: I.sent[i].show })).filter((a) => a.opening);
    if (off.length) m += `<h2>Added to match the balance</h2><p class="soft">One entry covers what the file doesn't show, such as money from before it starts.</p><div>${off.map((a) => `<div class="row"><div class="grow">${esc(a.label)}</div><span class="amt">${usd(a.opening)}</span></div>`).join('')}</div>`;
    if (v.jars.some((j) => j.file !== null && j.file !== j.after)) m += '<p class="note">A jar marked “The file says” won\'t match the file. That is fine if you have added or spent money here, or imported newer entries, since the file was made. If not, go back and check.</p>';
    if (v.jars.some((j) => !j.isNew && j.before && j.file !== j.after)) m += '<p class="note">Some of these jars already have money in them. The import adds to it. If that money was typed in to match FamZoo, undo it first in <b>Activity</b>, or it will be counted twice.</p>';
    const low = v.jars.filter((j) => j.low);
    // What to do about each jar that would end too low.
    const fix = (j) => {
      const at = `<b>${esc(kid(j.child).name)}'s ${esc(j.name)}</b> would end at ${usd(j.after)}.`, spend = j.key === 'spend', give = usd(-j.after);
      if (spend && j.moved) return `${at} Money moved out of ${esc(j.name)} can't be borrowed. If the file is right, add ${give} to ${esc(j.name)} first, import, then record ${give} as spending.${kid(j.child).debt < -j.after ? ` That last step needs a limit of at least ${give} below zero, so set it first in <b>Settings > Edit</b>.` : ''}`;
      return `${at} It can't go below ${j.floor ? usd(j.floor) : 'zero'}. If the file is right, ${j.isNew ? `add that jar on Home, put ${give} in it, then pick it here` : `add ${give} to that jar first`}${spend ? ', or raise how far Spend can go below zero in <b>Settings > Edit</b>' : ''}.`;
    };
    if (low.length) m += `<div class="note">${low.map((j) => `<p>${fix(j)}</p>`).join('')}<p>Check the balances and columns first.</p></div>`;
    m += `<p class="err" id="ierr" role="alert"></p>${P}${v.added && !low.length ? btn('doimport', '', `Import ${plural(v.added)}`, 1) : ''}${btn('backimport', '', 'Go back')}${stop}</div>`;
  }
  $('hero').innerHTML = `<h1>Import history</h1>${sub}`; $('main').innerHTML = `<div class="imp">${m}</div>`;
}
document.addEventListener('change', async (e) => {
  const [, f, i] = /^f-(file|col|who|jar|name|end)-?(\w+)?$/.exec(e.target.id) ?? []; if (!I || !f || $('dlg').open) return;
  if (f === 'file') { const mine = I; try { if (!await readFiles([...e.target.files])) return; } catch (x) { if (I === mine) $('ierr').textContent = x.message; return; } }
  else if (f === 'col') { I.map[i] = +e.target.value; I.pick.clear(); sortImport(); }
  else {
    const p = I.pick.get(I.accounts[i].id);
    if (f === 'who') {
      const a = I.accounts[i], set = (x, q) => { q.child = +e.target.value || ''; q.sure = true; const was = S.linked.findLast((l) => l.name === x.id && l.child === q.child); if (was) q.jar = was.jar; else if (q.child) Object.assign(q, jarFor(x, suggest(x.label.replace(x.person, kid(q.child).name), [kid(q.child)]))); };
      set(a, p); p.chosen = true;
      // The same name in the file is the same child, so fill in their other accounts too.
      if (a.person) for (const x of I.accounts) { const q = I.pick.get(x.id); if (x !== a && x.person === a.person && !q.chosen && !q.why && !(q.child && q.sure)) set(x, q); }
    }
    else p[f] = e.target.value;
    if (f === 'name' || f === 'end') return;
  }
  importer(); $(e.target.id)?.focus();
});
async function runImport(dry) {
  const mine = I;
  try {
    if (dry) {
      const accounts = [], rows = [];
      for (const a of I.accounts) {
        const p = I.pick.get(a.id); if (!p.child) continue;
        const end = String(p.end).replace(/[$,\s]/g, ''), bal = end === '' ? null : Math.round(Number(end) * 100);
        if (Number.isNaN(bal)) throw new Error(`Check the balance for ${a.label}.`);
        for (const x of a.rows) rows.push([accounts.length, x.day, x.c, x.note, x.own]);
        accounts.push({ label: a.id, show: a.label, unnamed: a.unnamed, child: p.child, end: bal, from: a.start?.day ?? null, ...(p.jar.startsWith('new-') ? { newJar: { name: p.name, kind: p.jar.slice(4) } } : { jar: p.jar }) });
      }
      if (!accounts.length) throw new Error('Pick a child for at least one account.');
      I.sent = accounts; I.rows = rows;
    }
    const v = await call('/api/import', { file: I.file, accounts: I.sent, rows: I.rows, dry }); if (I !== mine) return;
    if (dry) { I.result = v; I.step = 'check'; importer(); } else { I = null; tab = 'home'; if (await load()) say(`${plural(v.added)} imported`); }
    scrollTo(0, 0);
  } catch (x) { if (I !== mine) return; if ($('ierr')) $('ierr').textContent = x.message; else say(x.message); }
}
document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-a]'); if (!t) return;
  if (t.classList.contains('mi')) $('dlg').close();
  t.disabled = true; const mine = people;
  try { await A[t.dataset.a](t.dataset.id); } catch (x) { if (mine === people) { say(x.message); load(); } }
  t.disabled = false;
});
$('cancel').onclick = () => $('dlg').close();
$('form').onsubmit = async (e) => {
  e.preventDefault(); if ($('ok').disabled) return;
  $('ok').disabled = true; $('err').textContent = ''; const mine = people;
  try { await submit(); if (mine === people) $('dlg').close(); } catch (x) { if (mine === people) $('err').textContent = x.message; }
  if (mine === people) $('ok').disabled = false;
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
setInterval(() => { if (!document.hidden && (!$('off').hidden || !S || (S.me && live?.readyState === 2))) load(); }, 5000);
if (window.isSecureContext) navigator.serviceWorker?.register('/sw.js');
load();
