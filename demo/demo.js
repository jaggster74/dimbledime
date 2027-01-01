// The real app with a made-up family, running only in the visitor's browser. build.mjs puts it together.
// The money rules are the app's own src/bank.js. Only the server and the database file are stand-ins.
import { useSql } from './node.js';
import { Problem } from './src/bank.js';
import { family } from './family.js';

let bank, people, me, hear = () => {};
const start = () => { ({ bank, people } = family()); };

const reply = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', 'x-dimbledime': '1' } });
self.fetch = async (path, o) => {
  try {
    if (path.startsWith('/api/state')) { const v = bank.state(me, new URLSearchParams(path.split('?')[1]).get('limit')); if (me.role === 'parent') Object.assign(v, { copies: { last: v.today, late: false, saved: null }, assistants: { open: 0, address: 'https://your-dimbledime/mcp', list: [] } }); return reply(v); }
    if (path.startsWith('/api/jar?')) { const q = Object.fromEntries(new URLSearchParams(path.split('?')[1])); return reply(bank.jarLog(me, { ...q, child: Number(q.child) })); }
    if (path === '/api/import') { const a = JSON.parse(o.body), r = bank.importRows(me, a, a.dry !== false); if (a.dry === false) setTimeout(() => hear()); return reply({ ok: true, ...r }); }
    if (path !== '/api/act') throw new Problem('That part is turned off in this demo.');
    const { action, args } = JSON.parse(o.body), r = bank.act(me, action, args, args.password ? 'x' : undefined);
    setTimeout(() => hear()); return reply({ ok: true, ...r });
  } catch (e) { if (!(e instanceof Problem)) console.error(e); return reply({ error: e instanceof Problem ? e.message : 'Something went wrong in the demo.' }, e.status ?? 500); }
};
self.EventSource = class { readyState = 1; constructor() { hear = () => this.onmessage?.(); } close() { this.readyState = 2; } };

const sql = await self.initSqlJs(); useSql(sql);
start();
const bar = document.getElementById('who');
function show(i) {
  const p = people[i]; me = bank.one('SELECT id, name, role FROM users WHERE id = ?', p.id);
  bar.querySelectorAll('[data-i]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.i === String(i)));
  document.getElementById('dlg').close(); hear(); scrollTo(0, 0);
}
bar.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'reset') { start(); show(0); } else show(b.dataset.i);
});
show(0);
await import('./app.js');
document.getElementById('wait')?.remove();
