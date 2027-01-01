process.env.TZ = 'America/Denver';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, renameSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { createApp } from '../src/server.js';
import { connect } from 'node:net';
import { parseCsv, readTable, readEntries, readCents, readDate, suggest } from '../public/import.js';
import { Guard, RatePerAddress, addressOf } from '../src/auth.js';

async function boot(dir = mkdtempSync(join(tmpdir(), 'jar-')), at = '2026-12-22T12:00:00', opts = {}) {
  const c = { now: new Date(at) }, app = createApp({ dataDir: dir, clock: () => new Date(c.now), log() {}, ...opts });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const person = () => {
    const jar = new Map();
    const call = async (path, data, headers = {}) => {
      const r = await fetch(base + path, { method: data ? 'POST' : 'GET', headers: { cookie: [...jar].map((c) => c.join('=')).join('; '), ...(data && { 'content-type': 'application/json' }), ...headers }, body: data && JSON.stringify(data) });
      const all = r.headers.getSetCookie(), s = all[0]; for (const c of all) { const [k, v] = c.split(';')[0].split('='); jar.set(k, v); }
      return { status: r.status, cookie: s, ...(await r.json()) };
    };
    const state = () => call('/api/state');
    // Like the page, says what it saw. A test about an old page passes its own "seen".
    const act = async (action, args) => {
      const list = { finishChore: 'chores', approveChore: 'chores', redoChore: 'chores', missChore: 'chores', removeChore: 'plans', editChild: 'kids' }[action];
      if (list && !('seen' in args)) args = { ...args, seen: (await state())[list]?.find((x) => x.id === (args.id ?? args.child))?.seen };
      if (['editJar', 'closeJar'].includes(action) && !('seen' in args)) { const j = (await state()).kids.find((x) => x.id === args.child)?.jars.find((x) => x.key === args.jar); args = { ...args, seen: j && { name: j.name, color: j.color, rate: j.rate } }; }
      return call('/api/act', { action, args });
    };
    return { call, act, state };
  };
  return { dir, c, app, base, person };
}
const kid = (o = {}) => ({ name: 'Maya', username: 'maya', password: '482913', allowance: 1200, weekday: 6, split: { spend: 50, save: 40, give: 10 }, rates: { save: 2 }, ...o });
async function family() {
  const t = await boot(), mom = t.person();
  assert.equal((await mom.call('/api/setup', { code: t.app.setupCode, name: 'Pat', username: 'pat', password: 'long enough pw' })).status, 200);
  assert.equal((await mom.act('addChild', kid())).status, 200);
  assert.equal((await mom.act('addChild', kid({ name: 'Leo', username: 'leo', password: '993071' }))).status, 200);
  const maya = t.person(), leo = t.person();
  assert.equal((await maya.call('/api/login', { username: 'Maya', password: '482913' })).status, 200);
  assert.equal((await leo.call('/api/login', { username: 'leo', password: '993071' })).status, 200);
  const [m, l] = (await mom.state()).kids.map((k) => k.id);
  return { ...t, mom, maya, leo, m, l, bal: async (i = 0) => (await mom.state()).kids[i].bal };
}

test('setup needs the code and works once', async () => {
  const t = await boot(), a = t.person(), who = { name: 'Pat', username: 'pat', password: 'long enough pw' };
  assert.equal((await a.state()).setup, true);
  assert.equal((await a.call('/api/setup', { ...who, code: 'nope' })).status, 403);
  assert.equal((await a.call('/api/setup', { ...who, code: t.app.setupCode, password: 'short' })).status, 400);
  assert.equal((await a.call('/api/setup', { ...who, code: t.app.setupCode })).status, 200);
  assert.equal((await t.person().call('/api/setup', { ...who, username: 'x', code: t.app.setupCode })).status, 409);
  await t.app.close();
});

test('allowance and interest: right amounts, right days, never twice, across a restart', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.m, amount: 5000, jar: 'save', note: 'Opening' });
  f.c.now = new Date('2026-12-25T23:59:00'); f.app.tick();
  assert.deepEqual(await f.bal(), { spend: 0, save: 5000, give: 0 });
  f.c.now = new Date('2026-12-26T00:01:00'); f.app.tick(); f.app.tick();
  assert.deepEqual(await f.bal(), { spend: 600, save: 5480, give: 120 });
  await f.app.close();
  // Off for two weeks: Jan 1 interest is 2% of 54.80, then allowances on Jan 2 and Jan 9.
  const g = await boot(f.dir, '2027-01-09T08:00:00');
  g.app.tick();
  assert.deepEqual(g.app.bank.state({ id: 1, role: 'parent' }).kids[0].bal, { spend: 1800, save: 5480 + 110 + 960, give: 360 });
  assert.equal(g.app.setupCode, null);
  await g.app.close();
});

test('splits always add up to the whole amount', async () => {
  const f = await family(), b = f.app.bank;
  for (const p of [{ save: 33, give: 33 }, { save: 50, give: 50 }, { save: 0, give: 100 }, { save: 15, give: 85 }]) for (let c = 1; c < 400; c++) {
    const s = b.split(p, c); assert.equal(s.spend + s.save + s.give, c); assert.ok(s.spend >= 0 && s.save >= 0 && s.give >= 0);
  }
  await f.app.close();
});

test('requests, chores and undo cannot pay twice or overdraw', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.m, amount: 1000, jar: 'spend' });
  assert.equal((await f.maya.act('request', { amount: 1001, jar: 'spend', note: 'Too much' })).status, 409);
  assert.equal((await f.maya.act('request', { amount: 600, jar: 'spend', note: 'Comic' })).status, 200);
  const r = (await f.mom.state()).requests[0].id;
  const both = await Promise.all([f.mom.act('approveRequest', { id: r }), f.mom.act('approveRequest', { id: r })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.equal((await f.bal()).spend, 400);
  await f.mom.act('addChore', { child: f.m, title: 'Vacuum', pay: 333, weekly: true });
  const c = (await f.mom.state()).chores[0].id;
  assert.equal((await f.mom.act('approveChore', { id: c })).status, 409);
  assert.equal((await f.leo.act('finishChore', { id: c })).status, 404);
  assert.equal((await f.maya.act('finishChore', { id: c })).status, 200);
  assert.equal((await f.mom.act('approveChore', { id: c })).status, 200);
  assert.equal((await f.mom.act('approveChore', { id: c })).status, 409);
  assert.deepEqual(await f.bal(), { spend: 400 + 167, save: 133, give: 33 });
  const paid = (await f.mom.state()).log.find((g) => g.note.startsWith('Chore')).grp;
  assert.equal((await f.mom.act('undo', { grp: paid })).status, 200);
  assert.equal((await f.mom.act('undo', { grp: paid })).status, 409);
  assert.deepEqual(await f.bal(), { spend: 400, save: 0, give: 0 });
  const first = (await f.mom.state()).log.find((g) => g.note === 'Added money').grp;
  assert.equal((await f.mom.act('undo', { grp: first })).status, 409);
  f.c.now = new Date('2026-12-29T12:00:00'); f.app.tick();
  assert.equal((await f.mom.state()).chores[0].status, 'todo');
  for (const amount of [0, -5, 1.5, '100', null, 1e12]) assert.equal((await f.mom.act('add', { child: f.m, amount, jar: 'spend' })).status, 400);
  await f.app.close();
});

test('children see and change only their own records', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.l, amount: 1000, jar: 'spend', note: 'Leo only' });
  await f.mom.act('addGoal', { child: f.l, name: 'Bricks', target: 500 });
  const s = await f.maya.state();
  assert.deepEqual(s.kids.map((k) => k.name), ['Maya']);
  // Names are shared so children can pay each other. Nothing else about a brother or sister is.
  assert.deepEqual(s.family.map((x) => Object.keys(x).join()), ['id,name,role', 'id,name,role']);
  const { family: names, ...rest } = s;
  assert.ok(!JSON.stringify(rest).includes('Leo') && !JSON.stringify(rest).includes('Bricks') && !JSON.stringify(s).includes('"leo"'));
  assert.equal((await f.maya.act('move', { child: f.l, amount: 100, from: 'spend', to: 'save' })).status, 404);
  assert.equal((await f.maya.act('removeGoal', { id: 1 })).status, 404);
  for (const a of ['add', 'spend', 'approveRequest', 'declineRequest', 'addChore', 'removeChore', 'redoChore', 'approveChore', 'missChore', 'transfer', 'setFreeSend', 'undo', 'addChild', 'editChild', 'archiveChild', 'addParent']) assert.equal((await f.maya.act(a, { child: f.m, amount: 100, jar: 'spend' })).status, 403, a);
  assert.equal((await f.maya.act('constructor', {})).status, 404);
  await f.app.close();
});

test('sign-in: no session, wrong tries lock, resets sign out, other sites refused', async () => {
  const f = await family(), x = f.person();
  assert.equal((await x.act('add', {})).status, 401);
  assert.equal((await f.mom.call('/api/act', { action: 'add', args: {} }, { origin: 'https://evil.example' })).status, 403);
  const burst = await Promise.all(Array.from({ length: 12 }, () => x.call('/api/login', { username: 'maya', password: '0000' })));
  assert.equal(burst.filter((r) => r.status === 401).length, 5);
  assert.equal((await x.call('/api/login', { username: 'maya', password: '482913' })).status, 429);
  const { password, username, ...plan } = kid();
  assert.equal((await f.mom.act('editChild', { ...plan, child: f.m, password: '771940' })).status, 200);
  assert.equal((await f.maya.act('move', {})).status, 401);
  const ok = await x.call('/api/login', { username: 'maya', password: '771940' }, { 'x-forwarded-proto': 'https' });
  assert.equal(ok.status, 200); assert.match(ok.cookie, /HttpOnly; SameSite=Strict.*Secure/);
  assert.equal((await f.mom.act('archiveChild', { child: f.m })).status, 200);
  assert.equal((await x.act('move', {})).status, 401);
  await f.app.close();
});

test('the ledger cannot be edited, and a daily snapshot opens with the same balances', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.m, amount: 1234, jar: 'save' });
  assert.throws(() => f.app.db.exec('UPDATE ledger SET amount = 9'), /cannot be changed/);
  assert.throws(() => f.app.db.exec('DELETE FROM ledger'), /cannot be deleted/);
  f.c.now = new Date('2026-12-23T00:01:00');
  for (let d = 23; d < 32; d++) { f.c.now = new Date(`2026-12-${d}T00:01:00`); f.app.tick(); }
  const dir = join(f.dir, 'snapshots'), snaps = readdirSync(dir);
  assert.equal(snaps.length, 7);
  const db = openDb(join(dir, snaps.sort().at(-1)));
  const sum = 'SELECT SUM(amount) s FROM ledger';
  assert.equal(db.prepare(sum).get().s, f.app.db.prepare(sum).get().s);
  db.close(); await f.app.close();
});

test('other phones hear about changes', async () => {
  const f = await family();
  const login = await fetch(f.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"username":"leo","password":"993071"}' });
  const r = await fetch(f.base + '/api/events', { headers: { cookie: login.headers.get('set-cookie').split(';')[0] } }), rd = r.body.getReader();
  await rd.read(); await f.mom.act('add', { child: f.l, amount: 100, jar: 'spend' });
  assert.match(new TextDecoder().decode((await rd.read()).value), /changed/);
  await f.app.close();
});

test('behind a proxy: secure cookies, public address, chosen setup code, health', async () => {
  const t = await boot(undefined, undefined, { publicUrl: 'https://jars.example.com', setupCode: 'my-own-setup-code' }), a = t.person();
  assert.equal((await a.call('/health')).ok, true);
  const who = { name: 'Pat', username: 'pat', password: 'long enough pw', code: 'my-own-setup-code' };
  assert.equal((await a.call('/api/setup', who, { origin: 'https://evil.example' })).status, 403);
  const r = await a.call('/api/setup', who, { origin: 'https://jars.example.com' });
  assert.equal(r.status, 200); assert.match(r.cookie, /; Secure/);
  await t.app.close();
  const f = await family(), x = f.person(), login = { username: 'leo', password: '993071' };
  assert.doesNotMatch((await x.call('/api/login', login)).cookie, /Secure/);
  assert.match((await x.call('/api/login', login, { 'x-forwarded-proto': 'https, http' })).cookie, /; Secure/);
  await f.app.close();
  assert.throws(() => createApp({ dataDir: mkdtempSync(join(tmpdir(), 'jar-')), setupCode: 'short', log() {} }), /at least 10/);
});

const tries = async (p, username, n, password = '000001') => { const out = []; for (let i = 0; i < n; i++) out.push((await p.call('/api/login', { username, password })).status); return out; };

test('a flood of made-up usernames does not free a locked account', async () => {
  const f = await family(), guard = new Guard(f.app.db, () => f.c.now.getTime());
  for (let i = 0; i < 5; i++) assert.equal(guard.take(f.m, 'maya').wait, undefined);
  assert.equal(guard.take(f.m, 'maya').wait, 15);
  let let_in = 0;
  for (let i = 0; i < 6000; i++) { if (i % 20 === 0) guard.rate = new RatePerAddress(20, 60_000); if (!guard.take(undefined, 'nobody' + i).wait) let_in++; }
  assert.equal(let_in, 6000);
  guard.rate = new RatePerAddress(20, 60_000);
  assert.equal(guard.take(f.m, 'maya').wait, 15);
  await f.app.close();
});

test('locks grow, survive a restart, and end with a PIN reset', async () => {
  const f = await family(), x = f.person();
  assert.deepEqual(await tries(x, 'maya', 6), [401, 401, 401, 401, 401, 429]);
  await f.app.close();
  const g = await boot(f.dir, '2026-12-22T12:10:00'), y = g.person();
  assert.deepEqual(await tries(y, 'maya', 1, '482913'), [429]);
  g.c.now = new Date('2026-12-22T12:16:00');
  assert.deepEqual(await tries(y, 'maya', 6), [401, 401, 401, 401, 401, 429]);
  g.c.now = new Date('2026-12-22T12:40:00');
  assert.deepEqual(await tries(y, 'maya', 1, '482913'), [429]);
  const mom = g.person(); assert.equal((await mom.call('/api/login', { username: 'pat', password: 'long enough pw' })).status, 200);
  const { password, username, ...plan } = kid();
  assert.equal((await mom.act('editChild', { ...plan, child: f.m, password: '771940' })).status, 200);
  assert.deepEqual(await tries(y, 'maya', 1, '771940'), [200]);
  await g.app.close();
});

test('strangers cannot lock out a known browser, and it gets only five tries of its own', async () => {
  const f = await family(), x = f.person();
  assert.equal((await f.maya.call('/api/logout', {})).status, 200);
  assert.deepEqual(await tries(x, 'maya', 6), [401, 401, 401, 401, 401, 429]);
  assert.deepEqual(await tries(f.maya, 'maya', 1, '482913'), [200]);
  assert.deepEqual(await tries(x, 'maya', 1, '482913'), [429]);
  assert.deepEqual(await tries(f.maya, 'maya', 6), [401, 401, 401, 401, 401, 429]);
  assert.deepEqual(await tries(f.maya, 'leo', 1), [401]);
  await f.app.close();
});

test('overall sign-in limit, guessable PINs, odd limits', async () => {
  const f = await family(), x = f.person(), out = [];
  for (let i = 0; i < 25; i++) out.push(...(await tries(x, 'ghost' + i, 1)));
  assert.equal(out.filter((s) => s === 401).length, 18);
  assert.equal(out.at(-1), 429);
  for (const password of ['12345', '111111', '123456', '987654']) assert.equal((await f.mom.act('addChild', kid({ username: 'new', password }))).status, 400, password);
  for (const l of ['1.5', '-3', 'abc', '1e9', 'Infinity', '0']) assert.equal((await f.mom.call('/api/state?limit=' + l)).status, 200, l);
  await f.app.close();
});

test('archive and restore parents and children', async () => {
  const f = await family(), dad = f.person();
  assert.equal((await f.mom.act('addParent', { name: 'Sam', username: 'sam', password: 'another long pw' })).status, 200);
  assert.equal((await dad.call('/api/login', { username: 'sam', password: 'another long pw' })).status, 200);
  const s = await f.mom.state(), sam = s.parents.find((p) => p.name === 'Sam').id;
  assert.equal((await f.mom.act('archiveParent', { id: s.me.id })).status, 400);
  assert.equal((await f.mom.act('archiveParent', { id: f.m })).status, 404);
  assert.equal((await f.maya.act('archiveParent', { id: sam })).status, 403);
  assert.equal((await f.maya.act('restore', { id: sam })).status, 403);
  assert.equal((await f.mom.act('archiveParent', { id: sam })).status, 200);
  assert.equal((await dad.act('addParent', {})).status, 401);
  assert.deepEqual(await tries(dad, 'sam', 1, 'another long pw'), [401]);
  assert.equal((await f.mom.act('restore', { id: sam })).status, 200);
  assert.deepEqual(await tries(dad, 'sam', 1, 'another long pw'), [200]);
  assert.equal((await f.mom.act('archiveChild', { child: f.m })).status, 200);
  assert.equal((await f.maya.state()).archived, undefined);
  f.c.now = new Date('2027-01-20T12:00:00'); f.app.tick();
  assert.equal((await f.mom.act('restore', { id: f.m })).status, 200); f.app.tick();
  assert.deepEqual(await f.bal(), { spend: 0, save: 0, give: 0 });
  assert.equal((await f.mom.state()).kids[0].next, '2027-01-23');
  await f.app.close();
});

test('older databases upgrade, keep every entry, and leave a copy from before', async () => {
  for (const from of [1, 2]) {
    const dir = mkdtempSync(join(tmpdir(), 'jar-')); mkdirSync(join(dir, 'snapshots'));
    const old = openDb(join(dir, 'dimbledime.db'), from);
    old.exec(`INSERT INTO users (id, role, username, name, pass) VALUES (1,'parent','pat','Pat','aa:bb'), (2,'child','maya','Maya','aa:bb'), (3,'child','leo','Leo','aa:bb');
      INSERT INTO plans VALUES (2,1200,6,50,40,10,2,'2026-12-26','2027-01-01'), (3,500,0,100,0,0,0,'2026-12-27','2027-01-01');
      INSERT INTO ledger (id, grp, child, jar, amount, note, day, by_user, reverses, schedule_key) VALUES
        (1,'a',2,'spend',600,'Weekly allowance','2026-12-19',NULL,NULL,'allowance:2:2026-12-19'), (2,'a',2,'save',480,'Weekly allowance','2026-12-19',NULL,NULL,'allowance:2:2026-12-19'),
        (5,'b',2,'spend',-200,'Comic','2026-12-20',1,NULL,NULL), (7,'c',2,'spend',200,'Undo: Comic','2026-12-20',1,'b',NULL), (9,'d',3,'give',50,'Gift','2026-12-21',1,NULL,NULL);
      INSERT INTO requests (child, jar, amount, note, status) VALUES (2,'spend',100,'Gum','waiting'), (2,'save',100,'Old','approved');
      INSERT INTO goals (child, name, target) VALUES (2,'Bike',9000); INSERT INTO chores (child, title, pay, weekly) VALUES (2,'Dishes',200,1);`);
    const rows = 'SELECT id, grp, child, jar, amount, note, day, by_user, reverses, schedule_key, created_at FROM ledger ORDER BY id', before = old.prepare(rows).all();
    old.close();
    const g = await boot(dir), db = g.app.db, s = g.app.bank.state({ id: 1, role: 'parent' });
    assert.deepEqual(db.prepare(rows).all(), before);
    assert.deepEqual(s.kids.map((k) => [k.bal, k.split, k.allowance, k.next]), [[{ spend: 600, save: 480, give: 0 }, { spend: 50, save: 40, give: 10 }, 1200, '2026-12-26'], [{ spend: 0, save: 0, give: 50 }, { spend: 100, save: 0, give: 0 }, 500, '2026-12-27']]);
    assert.deepEqual([s.requests[0].kind, s.requests[0].note, s.goals[0].jar, s.chores[0].cost], ['spend', 'Gum', 'save', 0]);
    assert.equal(s.log.find((x) => x.note === 'Comic').undone, true);
    assert.throws(() => db.exec('UPDATE ledger SET amount = 9'), /cannot be changed/); assert.throws(() => db.exec('DELETE FROM ledger'), /cannot be deleted/);
    assert.throws(() => db.exec("INSERT INTO ledger (grp, child, jar, amount, note, day, kind, schedule_key) VALUES ('z',2,'spend',1,'x','2026-12-19','allowance','allowance:2:2026-12-19')"), /UNIQUE/);
    assert.throws(() => db.exec("INSERT INTO ledger (grp, child, jar, amount, note, day, kind) VALUES ('z',2,'nope',1,'x','2026-12-19','add')"), /FOREIGN KEY/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []); assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const copy = openDb(join(dir, 'snapshots', `before-upgrade-${from}-to-8.db`), from);
    assert.deepEqual(copy.prepare(rows).all(), before); assert.equal(copy.prepare('PRAGMA user_version').get().user_version, from);
    copy.close(); await g.app.close();
  }
});

test('issue 1: one address flooding sign-in does not block another', async () => {
  const t = await boot(undefined, undefined, { addressHeader: 'X-Forwarded-For' }), a = t.person();
  await a.call('/api/setup', { code: t.app.setupCode, name: 'Pat', username: 'pat', password: 'long enough pw' });
  const from = (ip, username, password) => t.person().call('/api/login', { username, password }, { 'x-forwarded-for': ip }).then((r) => r.status);
  const flood = []; for (let i = 0; i < 25; i++) flood.push(await from('1.2.3.4, 203.0.113.9', 'n' + i, 'x'));
  assert.equal(flood.filter((s) => s === 401).length, 20); assert.equal(flood.at(-1), 429);
  assert.equal(await from('5.6.7.8, 203.0.113.9', 'pat', 'long enough pw'), 429); // a made-up first value doesn't help
  assert.equal(await from('198.51.100.7', 'pat', 'long enough pw'), 200);
  await t.app.close();
});

test('addresses: header only when configured, IPv6 homes count once', () => {
  const req = (h, ip = '192.0.2.1') => ({ headers: { 'x-forwarded-for': h }, socket: { remoteAddress: ip } });
  assert.equal(addressOf(req('203.0.113.9')), '192.0.2.1');
  assert.equal(addressOf(req('junk'), 'X-Forwarded-For'), '192.0.2.1');
  assert.equal(addressOf(req('', '::ffff:192.0.2.5')), '192.0.2.5');
  assert.equal(addressOf(req('', '2001:db8:0:1::5')), addressOf(req('', '2001:0db8:0:1:aaaa:bbbb:cccc:dddd')));
  assert.notEqual(addressOf(req('', '2001:db8:0:1::5')), addressOf(req('', '2001:db8:0:2::5')));
  assert.notEqual(addressOf(req('', 'fd00:1:2:3::5')), addressOf(req('', 'fd00:1:2:3::6')));
  assert.notEqual(addressOf(req('', 'fe80::5%eth0')), addressOf(req('', 'fe80::6%eth0')));
});

test('issue 2: an archived parent cannot finish a request they were holding open', async () => {
  const f = await family(), dad = f.person();
  await f.mom.act('addParent', { name: 'Sam', username: 'sam', password: 'another long pw' });
  const r = await fetch(f.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"username":"sam","password":"another long pw"}' });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), sam = (await f.mom.state()).parents.find((p) => p.name === 'Sam').id;
  const body = JSON.stringify({ action: 'restore', args: { id: sam } }), { hostname, port } = new URL(f.base);
  const s = connect(port, hostname); let got = ''; s.on('data', (d) => { got += d; });
  s.write(`POST /api/act HTTP/1.1\r\nHost: ${hostname}:${port}\r\nCookie: ${cookie}\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body.slice(0, 5)}`);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await f.mom.act('archiveParent', { id: sam })).status, 200);
  s.write(body.slice(5)); await new Promise((r) => s.on('close', r));
  assert.match(got, /^HTTP\/1.1 401/);
  assert.deepEqual((await f.mom.state()).archived.map((u) => u.id), [sam]);
  await f.app.close();
});

test('issue 1: tries on a locked name do not use up the limit, even from one shared address', async () => {
  const f = await family(), x = f.person();
  assert.equal((await tries(x, 'ghost', 40)).filter((s) => s === 401).length, 5);
  assert.deepEqual(await tries(f.person(), 'pat', 1, 'long enough pw'), [200]);
  await f.app.close();
});

test('a busy server does not count as a wrong password', async () => {
  const f = await family(), x = f.person();
  // Twelve at once: one hashing, ten waiting, one turned away. Then the real parent tries while it's full.
  const burst = Array.from({ length: 14 }, (_, i) => f.person().call('/api/login', { username: 'ghost' + i, password: 'x' }));
  const during = await Promise.all(Array.from({ length: 6 }, () => x.call('/api/login', { username: 'pat', password: 'long enough pw' })));
  await Promise.all(burst);
  assert.ok(during.filter((r) => r.status === 503).length >= 5, during.map((r) => r.status).join());
  assert.deepEqual(await tries(f.person(), 'pat', 1, 'long enough pw'), [200]);
  await f.app.close();
});

test('a password change that finds the server busy does not use up a try', async () => {
  const f = await family(), change = (current) => f.mom.call('/api/password', { current, password: 'a different one' });
  // Fill the line that signed-in people wait in: two hashing and twenty waiting.
  const flood = Array.from({ length: 22 }, () => f.mom.act('editChild', { child: f.m, name: 'Maya', allowance: 0, weekday: 6, monthly: false, rates: { save: 0 }, split: { spend: 100, save: 0, give: 0 }, password: '771940' }));
  await new Promise((r) => setTimeout(r, 60));
  const during = (await Promise.all(Array.from({ length: 4 }, () => change('wrong one')))).map((r) => r.status); await Promise.all(flood);
  assert.ok(during.includes(503) && during.every((s) => [403, 503].includes(s)), during.join());
  // Being turned away used nothing: five passwords really get checked before the limit.
  let checked = during.filter((s) => s === 403).length; for (let s; (s = (await change('wrong one')).status) === 403;) checked++;
  assert.equal(checked, 5); await f.app.close();
  // Five wrong tries are allowed, then none.
  const g = await family(), s = []; for (let i = 0; i < 6; i++) s.push((await g.mom.call('/api/password', { current: 'wrong one', password: 'a different one' })).status);
  assert.deepEqual(s, [403, 403, 403, 403, 403, 429]); await g.app.close();
});

test('settings with stray spaces, and which proxy header counts', async () => {
  assert.throws(() => createApp({ dataDir: mkdtempSync(join(tmpdir(), 'jar-')), addressHeader: ' CF-Connecting-IP ' }), /PUBLIC_URL/);
  const f = await family(), login = { username: 'pat', password: 'long enough pw' };
  for (const [proto, safe] of [['HTTPS', true], ['https, http', true], ['http, https', false], ['http', false], ['', false]]) assert.equal(/; Secure/.test((await f.person().call('/api/login', login, { 'x-forwarded-proto': proto })).cookie), safe, proto);
  await f.app.close();
});

test('a page that closes abruptly does not stop live updates for others', async () => {
  const f = await family(), r = await fetch(f.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'pat', password: 'long enough pw' }) }), cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const open = async () => { const c = new AbortController(), s = await fetch(f.base + '/api/events', { headers: { cookie }, signal: c.signal }); return { c, read: s.body.getReader() }; }, gone = await open(), stays = await open();
  await stays.read.read(); gone.c.abort(); assert.equal((await f.mom.act('add', { child: f.m, amount: 100, jar: 'spend' })).status, 200);
  assert.match(new TextDecoder().decode((await stays.read.read()).value), /changed/); stays.c.abort(); await f.app.close();
});

test('pages reload themselves at most once a minute', () => {
  const src = /function mayReload\(\) \{[\s\S]*?\n\}/.exec(readFileSync(join(import.meta.dirname, '../public/app.js'), 'utf8'))[0], kept = {}; let now = 1e6;
  const ask = new Function('sessionStorage', 'Date', src + '; return mayReload;')({ getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = String(v); } }, { now: () => now });
  assert.deepEqual([ask(), ask(), (now += 59_999, ask()), (now += 1, ask()), ask()], [true, false, false, true, false]);
  assert.equal(new Function('sessionStorage', src + '; return mayReload();')({ getItem() { throw new Error('blocked'); } }), false);
});

test('browser files parse', () => {
  for (const f of ['app.js', 'sw.js', 'import.js']) execFileSync(process.execPath, ['--check', join(import.meta.dirname, '../public', f)]);
});

test('changing a password forgets every browser, including a copied cookie', async () => {
  const f = await family(), jar = [];
  const r = await fetch(f.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'pat', password: 'long enough pw' }) });
  for (const c of r.headers.getSetCookie()) jar.push(c.split(';')[0]);
  const old = jar.find((c) => c.startsWith('dimbledime_device=')).split('=')[1], g = new Guard(f.app.db, () => f.c.now.getTime());
  const pat = f.app.db.prepare("SELECT id FROM users WHERE username = 'pat'").get().id;
  assert.equal(g.knows(pat, old), true);
  const p = await fetch(f.base + '/api/password', { method: 'POST', headers: { 'content-type': 'application/json', cookie: jar.join('; ') }, body: JSON.stringify({ current: 'long enough pw', password: 'a different one' }) });
  assert.equal(p.status, 200);
  assert.equal(g.knows(pat, old), false);
  assert.equal(g.knows(pat, p.headers.getSetCookie().find((c) => c.startsWith('dimbledime_device=')).split(';')[0].split('=')[1]), true);
  await f.app.close();
});

test('https cookies cannot be planted by a neighbouring site', async () => {
  const t = await boot(undefined, undefined, { publicUrl: 'https://jars.example.com', addressHeader: 'CF-Connecting-IP' }), a = t.person();
  const r = await a.call('/api/setup', { code: t.app.setupCode, name: 'Pat', username: 'pat', password: 'long enough pw' });
  assert.match(r.cookie, /^__Host-dimbledime=.*Path=\/;.*Secure/);
  assert.ok((await a.state()).me);
  const real = r.cookie.split(';')[0].split('=')[1];
  assert.equal((await t.person().call('/api/state', undefined, { cookie: `dimbledime=${real}` })).me, undefined);
  await t.app.close();
});

test('the Cloudflare header needs an https address', () => {
  const start = (publicUrl) => () => createApp({ dataDir: mkdtempSync(join(tmpdir(), 'jar-')), log() {}, publicUrl, addressHeader: 'CF-Connecting-IP' });
  assert.throws(start('http://jars.example.com'), /https/);
  assert.throws(start(''), /https/);
});

test('repeating patterns are refused as PINs', async () => {
  const f = await family();
  for (const password of ['121212', '123123', '777777']) assert.equal((await f.mom.act('editChild', { child: f.m, ...kid({ password }) })).status, 400, password);
  await f.app.close();
});

test('the revision history covers this version', () => {
  const read = (f) => readFileSync(join(import.meta.dirname, '..', f), 'utf8');
  assert.ok(read('CHANGELOG.md').includes(`\n## ${JSON.parse(read('package.json')).version} (`), 'add this version to CHANGELOG.md');
});

test('children make, use and close their own jars', async () => {
  const f = await family(), jar = (o = {}) => ({ child: f.m, name: 'Lawn business', color: 'green', kind: 'hustle', ...o });
  assert.equal((await f.maya.act('addJar', jar())).status, 200);
  assert.equal((await f.maya.act('addJar', jar({ name: 'lawn BUSINESS' }))).status, 409);
  assert.equal((await f.maya.act('addJar', jar({ child: f.l, name: 'Mine' }))).status, 404);
  for (const bad of [{ color: 'red;}' }, { kind: 'give' }, { name: ' ' }, { name: 'x'.repeat(25) }]) assert.equal((await f.maya.act('addJar', jar({ name: 'New', ...bad }))).status, 400);
  const key = (await f.maya.state()).kids[0].jars.at(-1).key;
  await f.mom.act('add', { child: f.m, amount: 4000, jar: key, note: 'Two lawns' });
  await f.mom.act('spend', { child: f.m, amount: 1500, jar: key, note: 'Gas' });
  await f.mom.act('add', { child: f.m, amount: 9900, jar: key, note: 'Mistake' });
  await f.mom.act('undo', { grp: (await f.mom.state()).log.find((g) => g.note === 'Mistake').grp });
  assert.equal((await f.maya.act('move', { child: f.m, amount: 500, from: key, to: 'save' })).status, 200);
  const j = (await f.maya.state()).kids[0].jars.at(-1);
  assert.deepEqual([j.came, j.went, (await f.bal())[key]], [4000, 1500, 2000]);
  // Side-hustle money stays out of the allowance split.
  const { password, username, ...plan } = kid();
  assert.equal((await f.mom.act('editChild', { ...plan, child: f.m, split: { spend: 50, save: 40, [key]: 10 } })).status, 400);
  assert.equal((await f.maya.act('closeJar', { child: f.m, jar: key })).status, 409);
  await f.maya.act('move', { child: f.m, amount: 2000, from: key, to: 'spend' });
  assert.equal((await f.maya.act('closeJar', { child: f.m, jar: key })).status, 200);
  assert.equal((await f.mom.act('add', { child: f.m, amount: 100, jar: key })).status, 400);
  // Undoing old spending reopens the jar, so the money is never hidden.
  await f.mom.act('undo', { grp: (await f.mom.state()).log.find((g) => g.note === 'Gas').grp });
  assert.equal((await f.bal())[key], 1500);
  assert.equal((await f.maya.act('editJar', { child: f.m, jar: 'save', name: 'Bank', color: 'blue' })).status, 403);
  assert.equal((await f.mom.act('editJar', { child: f.m, jar: 'save', name: 'Bank', color: 'blue' })).status, 200);
  assert.equal((await f.mom.act('closeJar', { child: f.m, jar: 'save' })).status, 400);
  await f.app.close();
});

test('a savings jar can join the split and earns interest once', async () => {
  const f = await family(), { password, username, ...plan } = kid();
  await f.maya.act('addJar', { child: f.m, name: 'Camera', color: 'teal', kind: 'save' });
  const key = (await f.maya.state()).kids[0].jars.at(-1).key;
  assert.equal((await f.mom.act('editChild', { ...plan, child: f.m, split: { spend: 0, save: 33, give: 33, [key]: 34 } })).status, 200);
  assert.equal((await f.maya.act('closeJar', { child: f.m, jar: key })).status, 409);
  await f.mom.act('add', { child: f.m, amount: 10000, jar: key });
  f.c.now = new Date('2026-12-26T01:00:00'); f.app.tick();
  assert.deepEqual(await f.bal(), { spend: 0, save: 396, give: 396, [key]: 10408 });
  f.c.now = new Date('2027-01-01T01:00:00'); f.app.tick(); f.app.tick();
  assert.deepEqual(await f.bal(), { spend: 0, save: 404, give: 396, [key]: 10616 });
  await f.app.close();
});

test('children pay each other: small amounts at once, more needs a parent', async () => {
  const f = await family(), pat = (await f.mom.state()).me.id, send = (o) => f.maya.act('send', { to: f.l, amount: 600, jar: 'spend', note: 'Did my dishes', ...o });
  await f.mom.act('add', { child: f.m, amount: 5000, jar: 'spend' });
  assert.equal((await send({})).sent, true);
  assert.equal((await send({ amount: 401 })).waiting, true, 'small payments add up over a day');
  assert.equal((await send({ amount: 400 })).sent, true);
  assert.deepEqual([(await f.bal(0)).spend, (await f.bal(1)).spend], [4000, 1000]);
  assert.equal((await send({ to: f.m })).status, 400);
  assert.equal((await send({ to: 999 })).status, 404);
  assert.equal((await send({ amount: 400000 })).status, 409);
  assert.ok((await f.leo.state()).log.some((g) => g.note === 'From Maya: Did my dishes'));
  assert.ok(!(await f.leo.state()).log.some((g) => g.note.startsWith('To ')));
  // A parent approves part of it.
  const r = (await f.mom.state()).requests[0];
  assert.deepEqual([r.kind, r.to], ['send', f.l]);
  assert.equal((await f.mom.act('approveRequest', { id: r.id, amount: 402 })).status, 400);
  const both = await Promise.all([f.mom.act('approveRequest', { id: r.id, amount: 300, reply: 'Fair price' }), f.mom.act('approveRequest', { id: r.id })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  // Undo takes it back from one and returns it to the other.
  const pair = (await f.mom.state()).log.filter((g) => g.note.includes('Did my dishes')), last = pair[0].grp;
  const before = [(await f.bal(0)).spend, (await f.bal(1)).spend], moved = pair.find((g) => g.grp === last && g.child === f.l).parts[0].amount;
  assert.equal((await f.mom.act('undo', { grp: last })).status, 200);
  assert.equal((await f.mom.act('undo', { grp: last })).status, 409);
  assert.deepEqual([(await f.bal(0)).spend, (await f.bal(1)).spend], [before[0] + moved, before[1] - moved]);
  // Next day the limit starts again. Paying a parent only takes money out.
  f.c.now = new Date('2026-12-23T12:00:00');
  const sum = async () => (await f.bal(0)).spend + (await f.bal(1)).spend, was = await sum();
  assert.equal((await send({ to: pat, amount: 1000 })).sent, true);
  assert.equal(await sum(), was - 1000);
  assert.equal((await f.mom.act('setFreeSend', { amount: 0 })).status, 200);
  f.c.now = new Date('2026-12-24T12:00:00');
  assert.equal((await send({ amount: 1 })).waiting, true);
  assert.equal((await f.mom.act('transfer', { child: f.m, to: f.l, jar: 'spend', amount: 100 })).status, 200);
  await f.app.close();
});

test('requests: pay me back, earned money, part approval, replies, cancelling', async () => {
  const f = await family(), ask = (o) => f.maya.act('request', { amount: 1200, jar: 'spend', note: 'Lunch', ...o });
  assert.equal((await ask({ kind: 'back' })).status, 200);
  assert.equal((await ask({ kind: 'earned', jar: 'save', note: 'Mowing' })).status, 200);
  assert.equal((await ask({ kind: 'send' })).status, 400);
  assert.equal((await ask({ kind: 'spend' })).status, 409);
  const [back, earned] = (await f.mom.state()).requests;
  assert.equal((await f.mom.act('approveRequest', { id: back.id, amount: 1000, reply: 'Not the soda' })).status, 200);
  assert.equal((await f.leo.act('cancelRequest', { id: earned.id })).status, 404);
  assert.equal((await f.maya.act('cancelRequest', { id: earned.id })).status, 200);
  assert.equal((await f.mom.act('approveRequest', { id: earned.id })).status, 409);
  await ask({ kind: 'back', note: 'Toy' });
  await f.mom.act('declineRequest', { id: (await f.mom.state()).requests[0].id, reply: 'We said no toys' });
  assert.equal((await f.bal()).spend, 1000);
  const a = (await f.maya.state()).answers;
  assert.deepEqual(a.map((x) => [x.note, x.status, x.paid, x.reply]), [['Toy', 'declined', null, 'We said no toys'], ['Lunch', 'approved', 1000, 'Not the soda']]);
  assert.deepEqual((await f.leo.state()).answers, []);
  await f.app.close();
});

test('missed chores: pay a sibling, pay a parent, or just mark it', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.m, amount: 1000, jar: 'spend' });
  for (const title of ['Dishes', 'Trash', 'Bed']) await f.mom.act('addChore', { child: f.m, title, pay: 200, cost: 300, weekly: true });
  const [dishes, trash, bed] = (await f.mom.state()).chores;
  assert.equal(dishes.cost, 300);
  assert.equal((await f.mom.act('missChore', { id: dishes.id, amount: 300, jar: 'spend', to: f.l })).status, 200);
  assert.equal((await f.mom.act('missChore', { id: dishes.id, amount: 300, jar: 'spend', to: f.l })).status, 409);
  await f.maya.act('finishChore', { id: trash.id });
  assert.equal((await f.mom.act('missChore', { id: trash.id, amount: 200, jar: 'spend' })).status, 200);
  assert.equal((await f.mom.act('missChore', { id: bed.id, amount: 5000, jar: 'spend' })).status, 409);
  assert.equal((await f.mom.act('missChore', { id: bed.id, amount: 0 })).status, 200);
  assert.deepEqual([(await f.bal(0)).spend, (await f.bal(1)).spend], [500, 300]);
  assert.ok((await f.leo.state()).log.some((g) => g.note === "Did Maya's chore: Dishes"));
  assert.ok((await f.maya.state()).chores.every((c) => c.missed && c.status === 'done'));
  f.c.now = new Date('2026-12-29T12:00:00'); f.app.tick();
  assert.ok((await f.maya.state()).chores.every((c) => !c.missed && c.status === 'todo'));
  await f.app.close();
});

test('reading files: quotes, separators, amounts and dates', () => {
  assert.deepEqual(parseCsv('\uFEFFa;b\r\n"x; ""y""\nz";2\r\n;\r\n'), [['a', 'b'], ['x; "y"\nz', '2']]);
  for (const [t, c] of [['$1,234.56', 123456], ['-5', -500], ['(5.00)', -500], ['5.00-', -500], ['+3', 300], ['-$0.07', -7], ['$-2.50', -250], ['−4', -400], ['.5', 50], ['0', 0], ['', null], ['abc', null], ['1,2', null], ['(5', null], ['1.2.3', null]]) assert.equal(readCents(t), c, t);
  for (const [t, d] of [['2026-01-05', '2026-01-05'], ['1/5/2026', '2026-01-05'], ['01/05/26 3:14 PM', '2026-01-05'], ['Jan 5, 2026', '2026-01-05'], ['Monday, January 5th, 2026', '2026-01-05'], ['5 Jan 2026', '2026-01-05'], ['5-Jan-26', '2026-01-05'], ['2026-01-05T09:00:00Z', '2026-01-05'], ['2/30/2026', null], ['13/1/2026', null], ['soon', null], ['', null]]) assert.equal(readDate(t), d, t);
  assert.equal(readDate('13/1/2026', true), '2026-01-13');
});

const read = (text) => { const t = readTable(parseCsv(text)); return { ...t, ...readEntries(t) }; };
test('reading files: finds columns, order and accounts in different layouts', () => {
  const one = read('Smith Family,,\nExported 12/23/2026,,\n\nDate,Member,Account,Description,Amount,Balance\n12/20/2026,Maia,Spending,"Candy, gum",-$2.00,$8.00\n12/19/2026,Maia,Spending,Allowance,$10.00,$10.00\n12/19/2026,Maia,Savings,Allowance,$5.00,$25.00\nsoon,Maia,Savings,Broken,$5.00,$25.00\n');
  assert.deepEqual(one.accounts.map((a) => [a.label, a.sum, a.end, a.lines, a.rows.map((r) => r.c)]), [['Maia / Savings', 500, 2500, null, [500]], ['Maia / Spending', 800, 800, true, [1000, -200]]]);
  assert.equal(one.bad.length, 1);
  const two = read('Transaction Date,Name,Credits,Debits\n25/12/2025,Gift,"1,000.50",\n01/02/2026,Toy,,20\n');
  assert.deepEqual(two.accounts[0].rows.map((r) => [r.day, r.c, r.note]), [['2025-12-25', 100050, 'Gift'], ['2026-02-01', -2000, 'Toy']]);
  const three = read('Date\tType\tAmount\tMemo\n2026-01-01\tDebit\t3.00\tGum\n2026-01-02\tCredit\t4.00\tChore\n');
  assert.deepEqual(three.accounts[0].rows.map((r) => r.c), [-300, 400]);
});

test('names that are spelled differently still find the right child and jar', () => {
  const jars = (...x) => [['spend', 'Spend'], ['save', 'Save'], ['give', 'Give'], ...x].map(([key, name]) => ({ key, name }));
  const kids = [{ id: 1, name: 'Oliver', username: 'oliver', jars: jars(['jar4', 'Lawn business']) }, { id: 2, name: 'Katherine', username: 'kate', jars: jars() }, { id: 3, name: 'Zoë', username: 'zoe', jars: jars() }];
  const s = (l) => { const x = suggest(l, kids); return [x.child, x.jar, x.name]; };
  assert.deepEqual(s('Oliver / Spending'), [1, 'spend', 'Spending']);
  assert.deepEqual(s("Olievr's Savings"), [1, 'save', 'Savings']);
  assert.deepEqual(s('Kathryn / Charity'), [2, 'give', 'Charity']);
  assert.deepEqual(s('Kate - Giving Account'), [2, 'give', 'Giving']);
  assert.deepEqual(s('Zoe 1234 (Prepaid Card)'), [3, 'spend', '']);
  assert.deepEqual(s('Oliver / Lawn Biz')[0], 1);
  assert.deepEqual(s('Oliver / Camp Savings'), [1, null, 'Camp Savings']);
  assert.deepEqual(s('Mom / Funding'), [null, null, '']);
});

test('importing: preview changes nothing, repeats are skipped, and it can all be undone', async () => {
  const f = await family(), go = (o, who = f.mom) => who.call('/api/import', { file: 'famzoo.csv', accounts: [{ label: 'Maia / Spending', child: f.m, jar: 'spend', end: 1500 }, { label: 'Maia / Camp', child: f.m, newJar: { name: 'Camp', kind: 'save' }, end: 2000 }],
    rows: [[0, '2026-11-01', 1000, 'Allowance'], [1, '2026-11-01', 2000, 'Allowance'], [0, '2026-11-02', -300, 'Gum'], [0, '2026-11-02', -300, 'Gum']], ...o });
  assert.equal((await go({}, f.maya)).status, 403);
  const count = () => f.app.db.prepare('SELECT COUNT(*) AS n FROM ledger').get().n;
  const p = await go({ dry: true });
  assert.deepEqual([p.status, p.added, p.accounts.map((a) => [a.added, a.opening, a.after]), count(), (await f.mom.state()).kids[0].jars.length], [200, 5, [[3, 1100, 1500], [1, 0, 2000]], 0, 3]);
  const r = await go({ dry: false });
  assert.deepEqual([r.added, count(), (await f.bal()).spend, (await f.bal()).jar4], [5, 5, 1500, 2000]);
  assert.ok((await f.maya.state()).log.some((g) => g.note === 'Balance before this history' && g.day === '2026-11-01'));
  // The same file again, then a longer one that overlaps it.
  assert.equal((await go({ dry: false })).status, 409);
  const next = { accounts: [{ label: 'maia / spending', child: f.m, jar: 'spend', end: 1700 }], rows: [[0, '2026-11-02', -300, 'Gum'], [0, '2026-11-02', -300, 'Gum'], [0, '2026-11-09', 200, 'Chore']] };
  const n = await go({ ...next, dry: false });
  assert.deepEqual([n.added, n.accounts[0].skipped, n.accounts[0].opening, (await f.bal()).spend], [1, 2, 0, 1700]);
  // Undo the first import only. Its entries can then be brought in again.
  const s = await f.mom.state(), first = s.imports.at(-1);
  assert.equal((await f.maya.act('undoImport', { id: first.id })).status, 403);
  assert.equal((await f.mom.act('undoImport', { id: first.id })).status, 409, 'the newer one goes first');
  assert.equal((await f.mom.act('undoImport', { id: s.imports[0].id })).status, 200);
  await f.mom.act('undo', { grp: s.log.find((g) => g.note === 'Gum').grp });
  assert.equal((await f.mom.act('undoImport', { id: first.id })).status, 200);
  assert.equal((await f.mom.act('undoImport', { id: first.id })).status, 409);
  assert.deepEqual([(await f.bal()).spend, (await f.bal()).jar4], [0, 0]);
  assert.equal((await f.mom.act('undo', { grp: s.log.find((g) => g.note === 'Allowance').grp })).status, 409);
  assert.ok((await f.mom.state()).log.filter((g) => g.kind === 'import' && !g.reverses && g.day < '2026-11-09').every((g) => g.undone));
  const again = await go({ dry: false, accounts: [{ label: 'Maia / Camp', child: f.m, jar: 'jar4', end: null }], rows: [[0, '2026-11-01', 2000, 'Allowance']] });
  assert.deepEqual([again.added, (await f.bal()).jar4], [1, 2000]);
  for (const bad of [{ rows: [[0, '2027-01-01', 5, 'x']] }, { rows: [[0, '2026-02-30', 5, 'x']] }, { rows: [[0, '2026-11-01', 0, 'x']] }, { rows: [[0, '2026-11-01', 1.5, 'x']] }, { rows: [[9, '2026-11-01', 5, 'x']] }, { rows: [] }, { accounts: [] }, { accounts: [{ label: 'x', child: f.m, jar: 'nope' }] }]) assert.equal((await go({ dry: false, accounts: next.accounts, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await go({ dry: false, accounts: [{ label: 'x', child: 999, jar: 'spend' }] })).status, 404);
  await f.app.close();
});

test('asking each other for money: pay, decline, limits, reminders', async () => {
  const f = await family(), pat = (await f.mom.state()).me.id, asks = async (p) => (await p.state()).asks;
  await f.mom.act('add', { child: f.m, amount: 5000, jar: 'spend' });
  assert.equal((await f.leo.act('askFor', { people: [f.m], amount: 400, note: 'Pizza' })).status, 200);
  const q = (await asks(f.maya))[0];
  assert.deepEqual([q.asker, q.payer, q.amount], [f.l, f.m, 400]);
  assert.equal((await f.leo.act('payAsk', { id: q.id, jar: 'spend' })).status, 404);
  assert.equal((await f.leo.act('nudge', { id: q.id })).status, 409);
  f.c.now = new Date('2026-12-23T12:00:00');
  assert.equal((await f.leo.act('nudge', { id: q.id })).status, 200); assert.equal((await f.leo.act('nudge', { id: q.id })).status, 409);
  const both = await Promise.all([f.maya.act('payAsk', { id: q.id, jar: 'spend' }), f.maya.act('payAsk', { id: q.id, jar: 'spend' })]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  assert.deepEqual([(await f.bal(0)).spend, (await f.bal(1)).spend], [4600, 400]);
  // Leo says thanks for the money; Maya sees it.
  const grp = (await f.leo.state()).log[0].grp;
  assert.equal((await f.maya.act('thank', { grp })).status, 404);
  assert.equal((await f.leo.act('thank', { grp })).status, 200); assert.equal((await f.leo.act('thank', { grp })).status, 200);
  assert.deepEqual((await f.maya.state()).log[0].thanks.map((x) => x.name), ['Leo']);
  assert.equal((await f.maya.state()).log[0].other, f.l);
  // Over the daily limit, paying waits for a parent. Declining there closes the ask; cancelling puts it back.
  await f.leo.act('askFor', { people: [f.m], amount: 1500, note: 'Game' });
  const g = (await asks(f.maya))[0].id;
  assert.equal((await f.maya.act('payAsk', { id: g, jar: 'spend' })).waiting, true);
  assert.equal((await asks(f.maya))[0].status, 'checking');
  await f.maya.act('cancelRequest', { id: (await f.maya.state()).requests[0].id });
  assert.equal((await asks(f.maya))[0].status, 'waiting');
  await f.maya.act('payAsk', { id: g, jar: 'spend' });
  assert.equal((await f.mom.act('approveRequest', { id: (await f.mom.state()).requests[0].id })).status, 200);
  assert.equal((await asks(f.leo)).at(-1).status, 'paid');
  assert.deepEqual([(await f.bal(0)).spend, (await f.bal(1)).spend], [3100, 1900]);
  // Splitting $10 three ways, me included: two people owe $3.33 and I cover the odd cent.
  await f.leo.act('askFor', { people: [f.m, pat], amount: 1000, note: 'Gift for Dad', split: true, includeMe: true });
  const s = (await asks(f.leo)).filter((x) => x.note === 'Gift for Dad');
  assert.deepEqual(s.map((x) => x.amount), [333, 333]);
  assert.equal((await f.mom.act('payAsk', { id: s.find((x) => x.payer === pat).id })).status, 200);
  assert.equal((await f.bal(1)).spend, 2233);
  assert.equal((await f.maya.act('declineAsk', { id: s.find((x) => x.payer === f.m).id })).status, 200);
  await f.mom.act('askFor', { people: [f.m, f.l], amount: 1001, note: 'Movie', split: true });
  assert.deepEqual((await asks(f.mom)).filter((x) => x.note === 'Movie').map((x) => x.amount), [501, 500]);
  for (const bad of [{ people: [] }, { people: [f.l] }, { amount: 0 }, { note: '' }]) assert.equal((await f.leo.act('askFor', { people: [f.m], amount: 100, note: 'x', ...bad })).status, 400);
  await f.app.close();
});

test("FamZoo's own layout: signs, declined lines, cards, points and moves", async () => {
  const text = `Date,Description/Memo,Type,Status,Amount,Decline Amount,Decline Message,Entry Mode,Account
12/19/2026 03:12:00,Weekly savings interest / 0.27% of $30.00,Interest Received,Settled,$0.08,,,,Long Term Savings [IOU] (Maia)
12/18/2026 10:12:00,SHOP,Purchase,Declined,$0.00,-$7.27,INCORRECT PIN,Mobile Tap,Maia's Spending [***1234] (Maia)
12/17/2026 10:12:00,SHOP,Purchase Return,Settled,$5.85,,,,Maia's Spending [***1234] (Maia)
12/16/2026 10:12:00,SHOP,Purchase,Settled,-$9.00,,,,Maia's Spending [***1234] (Maia)
12/15/2026 10:12:02,Transfer from Business for Maia: Moving cash,Transfer In,Settled,$20.00,,,,General Spending [IOU] (Maia)
12/15/2026 10:12:00,Transfer to General Spending for Maia: Moving cash,Transfer Out,Settled,-$20.00,,,,Business [IOU] (Maia)
12/14/2026 10:12:00,Transfer to General Spending for Leo: Candy,Transfer Out,Settled,-$2.00,,,,Business [IOU] (Maia)
12/13/2026 10:12:00,Lawns,IOU Credit,Settled,$50.00,,,,Business [IOU] (Maia)
12/01/2026 00:12:00,Start Balance,Start Balance,Settled,$708.00,,,,Clothes [IOU] (Maia)
12/01/2026 00:12:00,Start Balance,Start Balance,Settled,$30.00,,,,Long Term Savings [IOU] (Maia)
12/01/2026 00:12:00,Start Balance,Start Balance,Settled,$0.00,,,,Business [IOU] (Maia)
12/01/2026 00:12:00,Start Balance,Start Balance,Settled,$13.00,,,,Reward Points [IOU] (Leo)
`, r = read(text);
  assert.deepEqual(r.accounts.map((a) => [a.label, a.sum, a.card, a.interest]), [['Leo / Reward Points', 1300, false, false], ['Maia / Business', 2800, false, false], ['Maia / Clothes', 70800, false, false], ['Maia / General Spending', 2000, false, false], ['Maia / Long Term Savings', 3008, false, true], ["Maia / Maia's Spending (card ..1234)", -315, true, false]]);
  assert.deepEqual([r.bad.length, r.still, JSON.stringify(r.accounts).includes('SHOP')], [0, 1, true]);
  const kids = [{ id: 1, name: 'Maya', username: 'maya', jars: [['spend', 'Spend'], ['save', 'Save'], ['give', 'Give']].map(([key, name]) => ({ key, name })) }];
  assert.deepEqual(r.accounts.slice(1, 5).map((a) => { const s = suggest(a.label, kids); return [s.child, s.jar, s.name, s.hustle]; }), [[1, null, 'Business', true], [1, null, 'Clothes', false], [1, 'spend', 'Spending', false], [1, 'save', 'Savings', false]]);
  assert.equal(suggest('Leo / Reward Points', [{ ...kids[0], name: 'Leo', username: 'leo' }]).points, true);
  // Moving money to her own spending isn't a business cost. Paying Leo is.
  const f = await family(), biz = r.accounts[1];
  await f.mom.call('/api/import', { file: 'x', dry: false, accounts: [{ label: biz.label, child: f.m, newJar: { name: 'Business', kind: 'hustle' } }], rows: biz.rows.map((x) => [0, x.day, x.c, x.note, x.own]) });
  const j = (await f.maya.state()).kids[0].jars.at(-1);
  assert.deepEqual([j.came, j.went, (await f.bal()).jar4], [5000, 200, 2800]);
  await f.app.close();
});

test('monthly allowance: paid on the 1st once, through a restart, and when switching', async () => {
  const f = await family(), { password, username, ...plan } = kid({ rates: { save: 0 } }), edit = (o) => f.mom.act('editChild', { ...plan, child: f.m, ...o });
  assert.equal((await edit({ allowance: 2000, monthly: true })).status, 200);
  assert.equal((await f.mom.state()).kids[0].next, '2027-01-01');
  assert.equal((await edit({ allowance: 2000, monthly: true, weekday: 2 })).status, 200); // the weekday doesn't matter now
  f.c.now = new Date('2026-12-31T23:59:00'); f.app.tick();
  assert.equal((await f.bal()).spend, 0);
  f.c.now = new Date('2027-01-01T00:01:00'); f.app.tick(); f.app.tick();
  assert.deepEqual(await f.bal(), { spend: 1000, save: 800, give: 200 });
  assert.equal((await f.mom.state()).log.find((g) => g.child === f.m).note, 'Monthly allowance');
  await f.app.close();
  const g = await boot(f.dir, '2027-03-15T08:00:00'), k = () => g.app.bank.state({ id: 1, role: 'parent' }).kids[0];
  assert.deepEqual([k().bal.spend, k().next], [3000, '2027-04-01']);
  g.app.bank.act({ id: 1, role: 'parent' }, 'editChild', { ...plan, child: f.m, seen: g.app.bank.seenChild(f.m), monthly: false });
  assert.equal(k().next, '2027-03-20');
  await g.app.close();
});

// Imports a file the way the screen does, and returns the preview and the real result.
function importer(f, jar = 'spend') {
  return (files, only = null, o = {}, to = () => ({ child: f.m, jar })) => {
    const tables = files.map((t) => readTable(parseCsv(t))), body = tables.flatMap((t) => t.body), names = tables.flatMap((t, i) => t.body.map(() => `file${i}`));
    const all = readEntries({ body, map: tables[0].map, files: names }).accounts, accounts = [], rows = [];
    for (const a of all) if (!only || a.label === only) { for (const x of a.rows) rows.push([accounts.length, x.day, x.c, x.note, x.own]); accounts.push({ label: a.id, unnamed: a.unnamed, from: a.start?.day ?? null, end: a.end, ...to(a) }); }
    const go = (dry) => f.app.bank.importRows({ id: 1, role: 'parent' }, { file: 'x.csv', accounts, rows, ...o }, dry);
    const p = go(true), r = p.added ? go(false) : p;
    assert.deepEqual(r, p, 'the preview matched'); return r;
  };
}
const HEAD = 'Date,Account,Description,Amount,Balance\n';

test('importing: four ways a balance could come out wrong', async () => {
  const months = ['01/05/2026,Fun,Jan,$100.00,$100.00', '02/05/2026,Fun,Feb,$30.00,$130.00', '06/05/2026,Fun,Jun,$10.00,$140.00', '07/05/2026,Fun,Jul,$5.00,$145.00'];
  let f = await family(), go = importer(f);
  go([HEAD + months[2]]); assert.equal((await f.bal()).spend, 14000);
  const longer = go([HEAD + months.slice(0, 3).join('\n')]); assert.equal((await f.bal()).spend, 14000, 'longer after shorter');
  assert.equal(longer.jars[0].file, 14000);
  // Newer, then undo in order, then everything again.
  go([HEAD + months.slice(1).join('\n')]); assert.equal((await f.bal()).spend, 14500);
  const ids = (await f.mom.state()).imports.map((x) => x.id);
  assert.equal((await f.mom.act('undoImport', { id: ids.at(-1) })).status, 409);
  for (const [i, want] of [[0, 14000], [1, 14000], [2, 0]]) { assert.equal((await f.mom.act('undoImport', { id: ids[i] })).status, 200); assert.equal((await f.bal()).spend, want); }
  go([HEAD + months.join('\n')]); assert.equal((await f.bal()).spend, 14500, 'undone, then the full file');
  await f.app.close();
  // Two cards with the same name.
  f = await family(); go = importer(f);
  const cards = HEAD + '01/05/2026,Card [***1111] (Maya),A,$10.00,$10.00\n01/06/2026,Card [***2211] (Maya),B,$7.00,$7.00\n01/06/2026,Card [***2299] (Maya),C,$1.00,$1.00\n';
  assert.deepEqual(read(cards).accounts.map((a) => [a.label, a.end]), [['Maya / Card (card ..1111)', 1000], ['Maya / Card (card ..2211)', 700], ['Maya / Card (card ..2299)', 100]]);
  go([cards]); assert.equal((await f.bal()).spend, 1800);
  await f.app.close();
  // No account column: a new file name doesn't matter, and two children can have the same entries.
  f = await family(); go = importer(f);
  const plain = 'Date,Description,Amount\n01/05/2026,Allowance,45.00\n';
  go([plain]); assert.equal(go([plain], null, { file: 'export (1).csv' }).added, 0); assert.equal((await f.bal()).spend, 4500);
  f.app.bank.importRows({ id: 1, role: 'parent' }, { file: 'x', accounts: [{ label: 'x', unnamed: true, child: f.l, jar: 'spend' }], rows: [[0, '2026-01-05', 4500, 'Allowance']] }, false);
  assert.equal((await f.bal(1)).spend, 4500);
  // Two overlapping files at once, with real twins inside each.
  const twin = (d) => `${d},Fun,Gum,-$1.00,`, a = HEAD + [twin('01/05/2026'), twin('01/05/2026'), twin('01/06/2026')].join('\n'), b = HEAD + [twin('01/06/2026'), twin('01/07/2026')].join('\n');
  assert.equal(read(a).accounts[0].rows.length, 3); assert.equal(go([a, b]).added, 4); assert.equal((await f.bal()).spend, 4500 - 400);
  await f.app.close();
});

test('importing: any mix of downloads, in any order, ends at the newest balance', async () => {
  let seed = 11; const R = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n, usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);
  for (let round = 0; round < (Number(process.env.ROUNDS) || 12); round++) {
    const f = await family(), go = importer(f), style = round % 3, all = []; let bal = 12500 + R(9000), when = new Date(Date.UTC(2025, 0, 1));
    for (let i = 0; i < 40; i++) { when = new Date(when.getTime() + R(4) * 864e5); const c = (R(2) ? 1 : -1) * (100 + R(3) * 100); bal += c; all.push({ d: when.toISOString().slice(0, 10), c, n: ['Gum', 'Chore'][R(2)], bal }); }
    // A download covers whole days, or in every other round stops partway through its last day. Style 0 has balances, 1 has a FamZoo start line, 2 has both and is newest first.
    const file = (from, to) => { const l = all.filter((x, i) => x.d >= from && (typeof to === 'number' ? i <= to : x.d <= to)); if (!l.length) return null; const s = `${l[0].d},Fun,Start Balance,${usd(l[0].bal - l[0].c)},`; const out = [...(style ? [s] : []), ...l.map((x) => `${x.d},Fun,${x.n},${usd(x.c)},${style === 1 ? '' : usd(x.bal)}`)]; if (style === 2) out.reverse(); return { text: HEAD + out.join('\n'), end: l.at(-1).bal, last: all.indexOf(l.at(-1)) }; };
    let newest = null;
    for (let k = 0; k < 5; k++) {
      const [p, q] = [R(40), R(40)].sort((x, y) => x - y), x = file(all[p].d, round % 2 ? q : all[q].d); if (!x) continue;
      go([x.text]); if (!newest || x.last >= newest.last) newest = x;
      assert.equal((await f.bal()).spend, newest.end, `round ${round}, import ${k}`);
      if (R(4) === 0) { const m = (await f.mom.state()).imports.find((i) => !i.undone), before = (await f.bal()).spend; if (m && m.entries && go([x.text]).added === 0) { const r = f.app.db.prepare('SELECT COUNT(*) AS n FROM import_accounts').get().n; assert.ok(r); assert.equal((await f.bal()).spend, before); } }
    }
    const whole = file(all[0].d, all.at(-1).d); go([whole.text]);
    assert.equal((await f.bal()).spend, whole.end);
    const live = f.app.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE kind = 'import' AND schedule_key NOT LIKE '%|opening#%'").get().n;
    assert.equal(live, 40, 'every entry exactly once');
    await f.app.close();
  }
});

test('importing: an earlier download from the same day never becomes the newest balance', async () => {
  const f = await family(), go = importer(f), row = (d, n, c, b) => `${d},Fun,${n},${c},${b}`;
  const dec = [row('12/01/2025', 'Start', '$70.00', '$70.00'), row('12/20/2025', 'Gift', '$30.00', '$100.00')], ten = row('03/05/2026', 'Chore', '$10.00', '$110.00'), out = row('03/05/2026', 'Toy', '-$30.00', '$80.00');
  for (const lines of [[ten, out], [...dec, ten], dec, [...dec, ten, out]]) { go([HEAD + lines.join('\n')]); assert.equal((await f.bal()).spend, 8000); }
  await f.app.close();
});

test('a failed upgrade leaves the old database untouched', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jar-')), path = join(dir, 'dimbledime.db'), old = openDb(path, 2);
  old.exec('CREATE TABLE thanks (x)'); old.close(); // the last step will trip over this
  assert.throws(() => openDb(path), /already exists/);
  const again = openDb(path, 2);
  assert.equal(again.prepare('PRAGMA user_version').get().user_version, 2);
  assert.ok(again.prepare("SELECT 1 FROM pragma_table_info('plans') WHERE name = 'spend'").get()); again.close();
});

test('the app says which version it is', async () => {
  const f = await family();
  assert.equal((await f.maya.state()).version, JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')).version);
  assert.equal((await f.person().state()).version, undefined);
  await f.app.close();
});

test('importing: accounts that share a name stay apart, whichever files are loaded', async () => {
  // Two children, a file each, both with "Savings" and some identical entries.
  let f = await family(), go = importer(f, 'save');
  const M = HEAD + '01/05/2026,Savings,Allowance,$100.00,$100.00\n01/12/2026,Savings,Allowance,$110.00,$210.00', L = HEAD + '01/05/2026,Savings,Allowance,$100.00,$100.00\n01/13/2026,Savings,Toy,-$50.00,$50.00', leo = () => ({ child: f.l, jar: 'save' });
  go([M]); go([L], null, {}, leo);
  assert.deepEqual([(await f.bal(0)).save, (await f.bal(1)).save], [21000, 5000]);
  assert.equal(go([L], null, {}, leo).added, 0);
  // Undoing one child's import doesn't depend on the other's.
  assert.equal((await f.mom.act('undoImport', { id: (await f.mom.state()).imports.at(-1).id })).status, 200);
  assert.deepEqual([(await f.bal(0)).save, (await f.bal(1)).save], [0, 5000]);
  await f.app.close();
  // One child with two "Savings": both at once, then only one; and one file at a time.
  const iou = ['01/05/2026,Savings [IOU] (Maya),A,$20.00,$20.00', '02/05/2026,Savings [IOU] (Maya),B,$5.00,$25.00'], bank = '01/05/2026,Savings [Bank] (Maya),A,$100.00,$100.00\n01/06/2026,Savings [Bank] (Maya),C,$7.00,$107.00';
  const to = (a) => ({ child: f.m, jar: a.id.includes('[bank]') ? 'spend' : 'save' });
  assert.deepEqual(read(HEAD + [...iou, bank].join('\n')).accounts.map((a) => a.label), ['Maya / Savings', 'Maya / Savings (Bank)']);
  for (const order of [[[iou[0], bank], [iou[0], iou[1]]], [[iou[0]], [bank], [iou[1]]], [[bank], iou]]) {
    f = await family(); go = importer(f);
    for (const lines of order) go([HEAD + lines.join('\n')], null, {}, to);
    assert.deepEqual([(await f.bal()).save, (await f.bal()).spend], [2500, 10700]);
    // The next import knows where they went.
    const l = (await f.mom.state()).linked; assert.deepEqual(l.filter((x) => x.name.includes('[iou]')).map((x) => [x.child, x.jar]).at(-1), [f.m, 'save']);
    assert.deepEqual((await f.maya.state()).linked, []);
    await f.app.close();
  }
  // Names that differ only in long numbers, or that contain the separators used inside keys.
  const ids = read(HEAD + ['Acct 111122223333', 'Acct 999922223333', 'a|b', 'a%7cb', 'a/b'].map((n) => `01/05/2026,${n},A,$1.00,$1.00`).join('\n')).accounts.map((a) => a.id);
  assert.equal(new Set(ids).size, 5); assert.ok(!ids.join().includes('11112222'));
  f = await family(); go = importer(f);
  for (const n of ['a|b', 'a%7cb', 'a/b', 'a', 'a|b|2026-01-05']) assert.equal(go([`${HEAD}01/05/2026,${n},A,$1.00,$1.00`]).added, 1, n);
  assert.equal((await f.bal()).spend, 500);
  await f.app.close();
});

test('importing: two children with same-named accounts, random files in any order', async () => {
  let seed = 23; const R = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n, usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);
  for (let round = 0; round < (Number(process.env.ROUNDS) || 8); round++) {
    const f = await family(), go = importer(f), balances = round % 2, list = [];
    // The same names for both children, with nothing in the file saying whose they are.
    for (const child of [f.m, f.l]) for (const [name, jar] of [['Savings [IOU]', 'save'], ['Savings [Bank]', 'spend'], ['Card ***1111', 'spend'], ['Card ***2211', 'give']]) {
      let bal = 3000 + R(5000), when = new Date(Date.UTC(2026, 0, 1)); const rows = [], first = bal;
      for (let i = 0; i < 12; i++) { when = new Date(when.getTime() + R(4) * 864e5); const c = (R(2) ? 1 : -1) * (100 + R(2) * 100); bal += c; rows.push({ d: when.toISOString().slice(0, 10), c, n: 'Gum', bal }); }
      list.push({ child, name, jar, rows, first, newest: null });
    }
    const load = (child, pick, p, q) => {
      const lines = [], used = [];
      for (const x of list.filter((y) => y.child === child && pick(y))) {
        const l = x.rows.filter((r) => r.d >= x.rows[p].d && r.d <= x.rows[q].d); used.push([x, l.at(-1)]);
        if (!balances) lines.push(`${l[0].d},${x.name},Start Balance,${usd(l[0].bal - l[0].c)},`);
        for (const r of l) lines.push(`${r.d},${x.name},${r.n},${usd(r.c)},${balances ? usd(r.bal) : ''}`);
      }
      if (!lines.length) return;
      go([HEAD + lines.join('\n')], null, {}, (a) => ({ child, jar: list.find((x) => x.name.toLowerCase() === a.id).jar }));
      for (const [x, r] of used) if (!x.newest || r.d >= x.newest.d) x.newest = r;
    };
    const check = async (why) => { for (const [i, child] of [f.m, f.l].entries()) for (const jar of ['spend', 'save', 'give']) assert.equal((await f.bal(i))[jar], list.filter((x) => x.child === child && x.jar === jar).reduce((s, x) => s + (x.newest?.bal ?? 0), 0), `${why}, ${jar}`); };
    for (let k = 0; k < 8; k++) { const [p, q] = [R(12), R(12)].sort((x, y) => x - y), mask = 1 + R(15); load([f.m, f.l][R(2)], (y) => mask & (1 << (list.indexOf(y) % 4)), p, q); await check(`round ${round}, import ${k}`); }
    for (const child of [f.m, f.l]) load(child, () => true, 0, 11);
    await check(`round ${round}, everything`);
    assert.equal(f.app.db.prepare("SELECT COUNT(*) AS n FROM ledger WHERE kind = 'import' AND schedule_key NOT LIKE '%|opening#%'").get().n, 96, 'every entry exactly once');
    await f.app.close();
  }
});

test('file addresses change with their contents, and every address works', async () => {
  const f = await family(), get = async (p) => { const r = await fetch(f.base + p); return { status: r.status, text: await r.text() }; };
  const { version } = JSON.parse(readFileSync(join(import.meta.dirname, '../package.json'), 'utf8')), page = (await get('/')).text, refs = (t) => [...t.matchAll(/["'(]\.?(\/[\w./-]+\?v=[0-9a-f]{10})["')]/g)].map((m) => m[1]);
  assert.ok(page.includes(`name="app-version" content="${version}"`));
  assert.deepEqual(refs(page).map((r) => r.split('?')[0]).sort(), ['/app.js', '/favicon-48.png', '/icon-192.png', '/manifest.webmanifest', '/style.css']);
  const app = (await get(refs(page).find((r) => r.startsWith('/app.js')))).text, manifest = (await get(refs(page).find((r) => r.startsWith('/manifest')))).text;
  assert.deepEqual(refs(app).map((r) => r.split('?')[0]), ['/choices.js', '/news.js', '/import.js']); assert.ok(app.includes("register('/sw.js')"), 'the service worker keeps one address');
  assert.equal(JSON.parse(manifest).icons.length, 3); assert.equal(refs(manifest).length, 3);
  for (const r of [...refs(page), ...refs(app), ...refs(manifest), '/sw.js', '/app.js']) assert.equal((await get(r)).status, 200, r);
  assert.ok(!`${page}${app}`.includes('content="__VERSION__"'));
  await f.app.close();
});

const at = (f, s) => { f.c.now = new Date(s); f.app.tick(); };
test('taking turns: three chores, three children, changing every Monday', async () => {
  const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' }));
  const ids = (await f.mom.state()).kids.map((k) => k.id), who = async () => Object.fromEntries((await f.mom.state()).chores.filter((c) => c.status === 'todo').map((c) => [c.title, ids.indexOf(c.child)]));
  // Added on a Tuesday. Each starts with a different child.
  for (const [i, title] of ['Dishes', 'Trash', 'Floors'].entries()) assert.equal((await f.mom.act('addChore', { title, pay: 0, cost: 0, every: 'week', kids: [...ids.slice(i), ...ids.slice(0, i)] })).status, 200);
  assert.deepEqual(await who(), { Dishes: 0, Trash: 1, Floors: 2 });
  assert.deepEqual((await f.maya.state()).coming, [{ title: 'Floors', day: '2026-12-28' }]);
  at(f, '2026-12-27T23:59:00'); assert.deepEqual(await who(), { Dishes: 0, Trash: 1, Floors: 2 });
  // Through New Year and both clock changes, every Monday moves everyone on by one.
  for (let w = 1; w <= 50; w++) {
    const d = new Date(2026, 11, 21 + 7 * w, 0, 1); at(f, d); const now = await who();
    assert.deepEqual(now, { Dishes: w % 3, Trash: (1 + w) % 3, Floors: (2 + w) % 3 }, d.toString());
    at(f, new Date(2026, 11, 27 + 7 * w, 23, 59)); assert.deepEqual(await who(), now);
  }
  // Off for five weeks: only the current week is dealt, to the right child.
  at(f, new Date(2026, 11, 21 + 7 * 55, 8)); assert.deepEqual(await who(), { Dishes: 55 % 3, Trash: 56 % 3, Floors: 57 % 3 });
  // Changing the day keeps this week as it is.
  const before = await who(); assert.equal((await f.mom.act('setWeekDay', { day: 3 })).status, 200); assert.deepEqual(await who(), before);
  assert.equal((await f.maya.act('setWeekDay', { day: 1 })).status, 403);
  // It ends on Monday as before. The next turn runs to the Wednesday after that, then every Wednesday.
  const week = (n) => ({ Dishes: n % 3, Trash: (n + 1) % 3, Floors: (n + 2) % 3 });
  for (const [day, n] of [[27, 55], [28, 56], [36, 56], [37, 57], [43, 57], [44, 58], [51, 59]]) { at(f, new Date(2026, 11, day + 7 * 55, 0, 1)); assert.deepEqual(await who(), week(n), 'day ' + day); }
  await f.app.close();
});

test('a chore waiting for approval stays with whoever did it when turns change', async () => {
  const f = await family(), mine = async (p) => (await p.state()).chores.map((c) => [c.title, c.status]);
  await f.mom.act('addChore', { title: 'Dishes', pay: 200, cost: 150, every: 'week', kids: [f.m, f.l] });
  await f.maya.act('finishChore', { id: (await f.maya.state()).chores[0].id });
  at(f, '2026-12-28T08:00:00');
  assert.deepEqual([await mine(f.maya), await mine(f.leo)], [[['Dishes', 'waiting']], [['Dishes', 'todo']]]);
  assert.equal((await f.mom.act('approveChore', { id: (await f.maya.state()).chores[0].id })).status, 200);
  assert.deepEqual([(await f.bal(0)).spend, (await f.bal(1)).spend], [600 + 100, 600]); // the allowance came on Saturday
  // Leo doesn't do it. It is only marked, and a parent decides. Maya has the new turn.
  at(f, '2027-01-04T08:00:00');
  assert.deepEqual([await mine(f.maya), await mine(f.leo)], [[['Dishes', 'todo']], [['Dishes', 'late']]]);
  const late = (await f.mom.state()).chores.find((c) => c.status === 'late'), had = (await f.bal(1)).spend;
  assert.equal((await f.leo.act('finishChore', { id: late.id })).status, 409);
  assert.equal((await f.mom.act('missChore', { id: late.id, amount: 150, jar: 'spend', to: f.m })).status, 200);
  assert.equal((await f.bal(1)).spend, had - 150);
  assert.equal((await f.mom.act('missChore', { id: late.id, amount: 150, jar: 'spend' })).status, 409);
  // Without a cost there is nothing to decide, so it just moves on.
  const p = (await f.mom.state()).plans[0]; await f.mom.act('editChore', { ...p, cost: 0 });
  at(f, '2027-01-11T08:00:00'); assert.ok((await f.mom.state()).chores.every((c) => c.status !== 'late'));
  await f.app.close();
});

test('daily, certain days, monthly, once, as needed and seasonal chores', async () => {
  const f = await family(), add = (o) => f.mom.act('addChore', { pay: 100, cost: 0, kids: [f.m], ...o }), todo = async (p = f.maya) => (await p.state()).chores.filter((c) => c.status === 'todo').map((c) => c.title).sort();
  const did = async (title) => { const i = (await f.maya.state()).chores.find((c) => c.title === title && c.status === 'todo').id; assert.equal((await f.maya.act('finishChore', { id: i })).status, 200); assert.equal((await f.mom.act('approveChore', { id: i })).status, 200); };
  await add({ title: 'Bed', every: 'days', days: 127 }); await add({ title: 'Homework', every: 'days', days: 62 }); await add({ title: 'Windows', every: 'month' }); await add({ title: 'Garage', every: 'once' });
  await add({ title: 'Shovel', every: 'need', from: 11, to: 3 }); await add({ title: 'Mow', every: 'week', from: 4, to: 10 });
  assert.deepEqual(await todo(), ['Bed', 'Garage', 'Homework', 'Shovel', 'Windows']);
  await did('Bed'); await did('Windows'); await did('Shovel');
  assert.deepEqual(await todo(), ['Garage', 'Homework', 'Shovel'], 'shoveling is ready again right away');
  at(f, '2026-12-23T00:01:00'); assert.deepEqual(await todo(), ['Bed', 'Garage', 'Homework', 'Shovel']);
  at(f, '2026-12-26T09:00:00'); assert.deepEqual(await todo(), ['Bed', 'Garage', 'Shovel'], 'no homework on Saturday');
  at(f, '2027-01-01T00:01:00'); assert.deepEqual(await todo(), ['Bed', 'Garage', 'Homework', 'Shovel', 'Windows']);
  await did('Garage'); at(f, '2027-01-15T09:00:00'); assert.ok(!(await todo()).includes('Garage')); assert.ok(!(await f.mom.state()).plans.some((c) => c.title === 'Garage'));
  at(f, '2027-03-31T23:00:00'); assert.ok((await todo()).includes('Shovel')); assert.ok(!(await todo()).includes('Mow'));
  at(f, '2027-04-01T00:01:00'); assert.ok(!(await todo()).includes('Shovel')); assert.ok((await todo()).includes('Mow'), 'mowing starts with its season, even midweek');
  at(f, '2027-11-08T09:00:00'); assert.ok(!(await todo()).includes('Mow')); assert.ok((await todo()).includes('Shovel'));
  // A monthly chore changes hands on the 1st; one that is needed follows the week.
  await add({ title: 'Car', every: 'month', kids: [f.m, f.l] }); await add({ title: 'Leaves', every: 'need', kids: [f.l, f.m] });
  assert.ok((await todo()).includes('Car')); assert.deepEqual(await todo(f.leo), ['Leaves']);
  at(f, '2027-11-15T09:00:00'); assert.ok((await todo()).includes('Leaves')); assert.deepEqual(await todo(f.leo), []);
  at(f, '2027-12-01T09:00:00'); assert.deepEqual((await todo(f.leo)).filter((x) => x === 'Car'), ['Car']); assert.ok(!(await todo()).includes('Car'));
  for (const bad of [{ title: '' }, { title: 'x', every: 'yearly' }, { title: 'x', every: 'days', days: 0 }, { title: 'x', every: 'week', from: 4 }, { title: 'x', every: 'week', from: 0, to: 13 }, { title: 'x', every: 'once', kids: [f.m, f.l] }, { title: 'x', every: 'week', kids: [] }, { title: 'x', every: 'week', pay: -1 }]) assert.equal((await add(bad)).status, 400, JSON.stringify(bad));
  assert.equal((await add({ title: 'x', every: 'week', kids: [999] })).status, 404);
  await f.app.close();
});

test('editing, removing and archiving around chores', async () => {
  const f = await family(), S = async () => (await f.mom.state());
  await f.mom.act('addChore', { title: 'Dishes', pay: 200, cost: 0, every: 'week', kids: [f.m, f.l] });
  let p = (await S()).plans[0]; assert.deepEqual([p.kids, p.turns], [[f.m, f.l], '2026-12-28']);
  assert.equal((await f.maya.act('editChore', { ...p, pay: 9900 })).status, 403);
  await f.mom.act('editChore', { ...p, kids: [f.l, f.m], pay: 250 });
  assert.deepEqual((await S()).chores.map((c) => [c.child, c.pay, c.status]), [[f.l, 250, 'todo']]);
  // Saving with no change mid-rotation doesn't move anyone's turn.
  at(f, '2026-12-28T08:00:00'); p = (await S()).plans[0]; assert.deepEqual(p.kids, [f.m, f.l]); await f.mom.act('editChore', p); assert.equal((await S()).chores[0].child, f.m);
  at(f, '2027-01-04T08:00:00'); assert.equal((await S()).chores[0].child, f.l);
  // Finished work survives edits and removal, and is paid once.
  await f.leo.act('finishChore', { id: (await S()).chores[0].id }); await f.mom.act('editChore', { ...(await S()).plans[0], pay: 300 });
  assert.deepEqual((await S()).chores.map((c) => c.status), ['waiting']);
  const id = (await S()).plans[0].id; assert.equal((await f.mom.act('removeChore', { id })).status, 200); assert.equal((await f.mom.act('removeChore', { id })).status, 404);
  const w = (await S()).chores; assert.deepEqual(w.map((c) => c.status), ['waiting']);
  assert.equal((await f.mom.act('approveChore', { id: w[0].id })).status, 200); assert.equal((await f.mom.act('approveChore', { id: w[0].id })).status, 409); assert.deepEqual((await S()).chores, []);
  // Added out of season, the child picked goes first when the season opens. Saving again keeps that.
  await f.mom.act('addChore', { title: 'Mow', every: 'week', from: 4, to: 10, kids: [f.l, f.m] });
  let m = (await S()).plans.at(-1); assert.deepEqual([m.on, m.kids, m.turns], [false, [f.l, f.m], '2027-04-01']); await f.mom.act('editChore', m); m = (await S()).plans.at(-1); assert.deepEqual(m.kids, [f.l, f.m]);
  const g = await family(); await g.mom.act('addChore', { title: 'Mow', every: 'week', from: 4, to: 10, kids: [g.l, g.m] });
  at(g, '2027-04-01T00:01:00'); assert.deepEqual((await g.mom.state()).chores.map((c) => c.child), [g.l]);
  at(g, '2027-04-05T00:01:00'); assert.deepEqual((await g.mom.state()).chores.filter((c) => c.status === 'todo').map((c) => c.child), [g.m]); await g.app.close();
  await f.mom.act('removeChore', { id: m.id });
  // An archived child is passed over.
  await f.mom.act('addChore', { title: 'Trash', every: 'week', kids: [f.m, f.l] }); await f.mom.act('archiveChild', { child: f.m });
  for (const d of ['2027-01-11', '2027-01-18']) { at(f, d + 'T08:00:00'); assert.deepEqual((await S()).chores.filter((c) => c.status === 'todo').map((c) => c.child), [f.l]); }
  await f.app.close();
});

test('chores from an older version carry on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jar-')), old = openDb(join(dir, 'dimbledime.db'), 4);
  old.exec(`INSERT INTO users (id, role, username, name, pass) VALUES (1,'parent','pat','Pat','a:b'), (2,'child','maya','Maya','a:b');
    INSERT INTO plans (child, allowance, weekday, rate, next_allowance, next_interest) VALUES (2,0,6,0,'2027-01-02','2027-01-01');
    INSERT INTO jars (child, key, name, color, kind, pct) VALUES (2,'spend','Spend','orange','spend',100),(2,'save','Save','blue','save',0),(2,'give','Give','pink','give',0);
    INSERT INTO chores (id, child, title, pay, weekly, status, back_on, active, cost, missed) VALUES (1,2,'Todo',100,1,'todo',NULL,1,50,0),(2,2,'Waiting',200,1,'waiting',NULL,1,0,0),(3,2,'Paid',300,1,'done','2026-12-29',1,0,0),(4,2,'Gone',400,1,'todo',NULL,0,0,0),(5,2,'Single',500,0,'todo',NULL,1,0,0),(6,2,'Missed',600,1,'done','2026-12-29',1,0,1);`);
  old.exec(`INSERT INTO chores (id, child, title, pay, weekly, status, back_on, active, cost, missed) VALUES (7,2,'Friday',700,1,'done','2026-12-25',1,0,0)`); // approved last Friday, so this week's is still to do
  old.close();
  const g = await boot(dir), S = () => g.app.bank.state({ id: 1, role: 'parent' }), view = () => S().chores.map((c) => [c.title, c.pay, c.status, c.missed]);
  assert.deepEqual(view(), [['Todo', 100, 'todo', 0], ['Waiting', 200, 'waiting', 0], ['Paid', 300, 'done', 0], ['Single', 500, 'todo', 0], ['Missed', 600, 'done', 1], ['Friday', 700, 'todo', 0]]);
  g.app.bank.act({ id: 1, role: 'parent' }, 'approveChore', S().chores[1]); assert.equal(S().kids[0].bal.spend, 200);
  g.c.now = new Date('2026-12-28T00:01:00'); g.app.tick();
  assert.deepEqual(view(), [['Todo', 100, 'late', 0], ['Todo', 100, 'todo', 0], ['Waiting', 200, 'todo', 0], ['Paid', 300, 'todo', 0], ['Single', 500, 'todo', 0], ['Missed', 600, 'todo', 0], ['Friday', 700, 'todo', 0]]);
  assert.equal(S().kids[0].bal.spend, 200, 'no money moved by itself');
  await g.app.close();
});

test('a form left open can never charge or pay the wrong child', async () => {
  const f = await family(), S = () => f.mom.state(), miss = (id) => f.mom.act('missChore', { id, amount: 500, jar: 'spend' });
  await f.mom.act('add', { child: f.l, amount: 2000, jar: 'spend' }); await f.mom.act('add', { child: f.m, amount: 2000, jar: 'spend' });
  const had = [(await f.bal(0)).spend, (await f.bal(1)).spend];
  // Given to someone else while the form was open.
  await f.mom.act('addChore', { title: 'Dishes', pay: 100, cost: 500, every: 'week', kids: [f.m] }); let old = (await S()).chores[0].id;
  await f.mom.act('editChore', { ...(await S()).plans[0], kids: [f.l] }); assert.equal((await miss(old)).status, 404);
  // Removed, and another chore added.
  old = (await S()).chores[0].id; await f.mom.act('removeChore', { id: (await S()).plans[0].id }); await f.mom.act('addChore', { title: 'Trash', pay: 100, cost: 500, every: 'week', kids: [f.m] });
  assert.equal((await miss(old)).status, 404); assert.equal((await f.leo.act('finishChore', { id: old })).status, 404);
  // An as-needed chore that moved to the next child overnight.
  await f.mom.act('addChore', { title: 'Shovel', pay: 100, cost: 500, every: 'need', kids: [f.m, f.l] }); old = (await S()).chores.find((c) => c.title === 'Shovel');
  at(f, '2026-12-24T08:00:00'); assert.equal((await S()).chores.find((c) => c.title === 'Shovel').id, old.id, 'nothing changes midweek');
  assert.deepEqual([(await f.bal(0)).spend, (await f.bal(1)).spend], had);
  at(f, '2026-12-28T00:01:00'); const now = (await S()).chores.find((c) => c.title === 'Shovel'); assert.deepEqual([old.child, now.child], [f.m, f.l]); assert.equal((await miss(old.id)).status, 404);
  assert.ok((await S()).log.every((g) => g.kind !== 'missed'));
  await f.app.close();
});

test('a parent is asked about every late chore, for three weeks', async () => {
  const f = await family(), late = async () => (await f.mom.state()).chores.filter((c) => c.status === 'late').map((c) => c.title);
  for (const [title, every] of [['Car', 'month'], ['Dishes', 'week'], ['Bed', 'days']]) await f.mom.act('addChore', { title, pay: 0, cost: 100, every, days: 4, kids: [f.m] }); // Bed: Tuesdays
  at(f, '2026-12-23T08:00:00'); assert.deepEqual(await late(), ['Bed']);
  at(f, '2027-01-01T08:00:00'); assert.deepEqual(await late(), ['Car', 'Dishes', 'Bed']);
  at(f, '2027-01-02T08:00:00'); const car = (await f.mom.state()).chores.find((c) => c.title === 'Car' && c.status === 'late');
  at(f, '2027-01-21T23:00:00'); assert.ok((await late()).includes('Car')); at(f, '2027-01-22T00:01:00'); assert.ok(!(await late()).includes('Car'));
  assert.equal((await f.mom.act('missChore', { id: car.id, amount: 100, jar: 'spend' })).status, 409);
  // Off for six weeks: the last turn dealt is still put to a parent.
  at(f, '2027-03-05T08:00:00'); assert.ok((await late()).includes('Car')); assert.ok((await late()).includes('Dishes'));
  await f.app.close();
});

test('editing a chore leaves finished work as it was', async () => {
  const f = await family(), S = () => f.mom.state();
  await f.mom.act('addChore', { title: 'Mow', pay: 1000, cost: 0, every: 'week', kids: [f.m] }); await f.maya.act('finishChore', { id: (await S()).chores[0].id });
  await f.mom.act('editChore', { ...(await S()).plans[0], title: 'Water plants', pay: 100, kids: [f.l] });
  const w = (await S()).chores.find((c) => c.status === 'waiting'); assert.deepEqual([w.title, w.pay, w.child], ['Mow', 1000, f.m]);
  const had = (await f.bal(0)).spend; assert.equal((await f.mom.act('approveChore', { id: w.id })).status, 200);
  assert.equal((await f.bal(0)).spend, had + 500); assert.ok((await S()).log.some((g) => g.note === 'Chore: Mow')); assert.ok(!(await S()).log.some((g) => g.note.includes('Water')));
  at(f, '2026-12-28T08:00:00'); assert.deepEqual((await S()).chores.map((c) => [c.title, c.pay, c.child]), [['Water plants', 100, f.l]]);
  await f.app.close();
});

test('not yet gives the same child through the next day', async () => {
  const f = await family(), mine = async (p) => (await p.state()).chores.map((c) => c.status).sort();
  await f.mom.act('addChore', { title: 'Dishes', pay: 200, cost: 0, every: 'week', kids: [f.m, f.l] }); await f.maya.act('finishChore', { id: (await f.maya.state()).chores[0].id });
  at(f, '2026-12-28T18:00:00'); const id = (await f.maya.state()).chores[0].id; await f.mom.act('redoChore', { id });
  assert.deepEqual([await mine(f.maya), await mine(f.leo)], [['todo'], ['todo']]);
  at(f, '2026-12-29T20:00:00'); await f.mom.act('editChore', { ...(await f.mom.state()).plans[0], pay: 300 }); assert.equal((await f.maya.act('finishChore', { id })).status, 200);
  await f.mom.act('redoChore', { id }); at(f, '2026-12-31T00:01:00'); assert.deepEqual(await mine(f.maya), []);
  // The same for a chore that was removed, and one that is needed.
  await f.leo.act('finishChore', { id: (await f.leo.state()).chores[0].id }); await f.mom.act('removeChore', { id: (await f.mom.state()).plans[0].id });
  await f.mom.act('redoChore', { id: (await f.leo.state()).chores[0].id }); assert.deepEqual(await mine(f.leo), ['todo']); at(f, '2027-01-02T00:01:00'); assert.deepEqual(await mine(f.leo), []);
  await f.mom.act('addChore', { title: 'Shovel', pay: 200, cost: 0, every: 'need', kids: [f.m, f.l] }); await f.maya.act('finishChore', { id: (await f.maya.state()).chores[0].id });
  at(f, '2027-01-04T08:00:00'); await f.mom.act('redoChore', { id: (await f.maya.state()).chores[0].id }); assert.deepEqual([await mine(f.maya), await mine(f.leo)], [['todo'], ['todo']]);
  at(f, '2027-01-06T00:01:00'); assert.deepEqual([await mine(f.maya), await mine(f.leo)], [[], ['todo']]);
  await f.app.close();
});

test('changing the turn day never changes who goes first in a season', async () => {
  const f = await family(), b = f.app.bank, p = b.one("SELECT id, role FROM users WHERE role = 'parent'");
  b.act(p, 'addChore', { title: 'Mow', every: 'week', from: 4, to: 10, kids: [f.l, f.m] }); b.act(p, 'addChore', { title: 'Dishes', every: 'week', kids: [f.m, f.l] });
  for (let i = 0; i < 60; i++) for (let day = 0; day < 7; day++) {
    at(f, new Date(2026, 11, 22 + i, 8)); const was = b.plans().map((c) => c.kids); b.act(p, 'setWeekDay', { day }); assert.deepEqual(b.plans().map((c) => c.kids), was);
  }
  await f.app.close();
});

test('an archived child keeps their place when a chore is edited', async () => {
  const f = await family(), b = f.app.bank;
  await f.mom.act('addChore', { title: 'Dishes', every: 'week', kids: [f.m, f.l] }); await f.mom.act('archiveChild', { child: f.m });
  await f.mom.act('editChore', { ...(await f.mom.state()).plans[0], pay: 100 });
  b.run('UPDATE users SET active = 1 WHERE id = ?', f.m); assert.deepEqual(b.plans()[0].kids.toSorted(), [f.m, f.l].toSorted());
  await f.app.close();
});

// Found in review before release.
test('saving an edit leaves sent-back work with the child who has it', async () => {
  const f = await family(), S = () => f.mom.state(), todo = async () => (await S()).chores.filter((c) => c.status === 'todo').map((c) => [c.title, c.child, c.pay]);
  await f.mom.act('addChore', { title: 'Shovel', pay: 500, cost: 200, every: 'need', kids: [f.m, f.l] }); await f.maya.act('finishChore', { id: (await S()).chores[0].id });
  at(f, '2026-12-28T08:00:00'); await f.mom.act('redoChore', { id: (await S()).chores[0].id });
  await f.mom.act('editChore', (await S()).plans[0]); assert.deepEqual(await todo(), [['Shovel', f.m, 500], ['Shovel', f.l, 500]]);
  at(f, '2026-12-30T08:00:00'); assert.deepEqual(await todo(), [['Shovel', f.l, 500]]);
  // The same within a week, unless the child is taken off the chore.
  await f.mom.act('removeChore', { id: (await S()).plans[0].id }); await f.mom.act('addChore', { title: 'Dishes', pay: 200, cost: 0, every: 'week', kids: [f.m, f.l] });
  const id = (await S()).chores[0].id; await f.maya.act('finishChore', { id }); await f.mom.act('redoChore', { id });
  await f.mom.act('editChore', { ...(await S()).plans[0], pay: 300 }); assert.deepEqual(await todo(), [['Dishes', f.m, 200]]);
  await f.mom.act('editChore', { ...(await S()).plans[0], kids: [f.l] }); assert.deepEqual(await todo(), [['Dishes', f.l, 300]]);
  await f.app.close();
});

test('changing the turn day never touches turns that have started, or skips a week', async () => {
  const f = await family(), b = f.app.bank, raw = () => b.all('SELECT * FROM turns ORDER BY id').map((x) => ({ ...x }));
  await f.mom.act('addChore', { title: 'Dishes', pay: 100, cost: 200, every: 'week', kids: [f.m, f.l] }); await f.maya.act('finishChore', { id: 1 }); await f.mom.act('approveChore', { id: 1 });
  at(f, '2026-12-27T08:00:00'); const was = raw();
  for (const day of [0, 3, 6, 0, 1, 0]) { assert.equal((await f.mom.act('setWeekDay', { day })).status, 200); assert.deepEqual(raw(), was); }
  at(f, '2026-12-28T00:01:00'); assert.deepEqual((await f.mom.state()).chores.map((c) => [c.child, c.status, c.ends]), [[f.l, 'todo', '2027-01-10']]);
  // Every pair of days, changed on every day of the week: turns alternate, start on the new day, and are never under a week or over 13 days.
  for (let to = 0; to < 7; to++) for (let i = 0; i < 7; i++) {
    b.act({ id: 1, role: 'parent' }, 'setWeekDay', { day: to }); let w = b.week();
    for (let n = 0; n < 4; n++) { const x = b.week(w.end), len = (Date.parse(x.end) - Date.parse(x.start)) / 864e5; assert.equal(x.n, w.n + 1); assert.equal(x.start, w.end); assert.ok(len >= 7 && len <= 13); if (n) { assert.equal(len, 7); assert.equal(new Date(x.start + 'T12:00:00').getDay(), to); } w = x; }
    at(f, new Date(+f.c.now + 864e5));
  }
  await f.app.close();
});

test('whoever is picked gets the first turn that is really due', async () => {
  for (const day of [0, 1, 5, 6]) for (const start of ['2026-12-22', '2026-12-26', '2026-12-27']) {
    const f = await family(), b = f.app.bank, first = async (title) => { for (let i = 0; i < 200; i++) { const c = (b.catchUp(), b.turnsFor({ id: 0, role: 'parent' })).find((x) => x.title === title); if (c) return c.child; f.c.now = new Date(+f.c.now + 864e5); } };
    at(f, start + 'T08:00:00'); await f.mom.act('setWeekDay', { day });
    await f.mom.act('addChore', { title: 'Mow', every: 'days', days: 65, from: 4, to: 10, kids: [f.l, f.m] }); await f.mom.act('addChore', { title: 'Bed', every: 'days', days: 62, kids: [f.l, f.m] });
    assert.deepEqual([await first('Bed'), await first('Mow')], [f.l, f.l], `${day} ${start}`); await f.app.close();
  }
});

test('removing a chore keeps late turns, and archiving a child frees theirs', async () => {
  const f = await family(), S = () => f.mom.state(), view = async () => (await S()).chores.map((c) => [c.title, c.child, c.status]);
  await f.mom.act('addChore', { title: 'Dishes', pay: 0, cost: 200, every: 'week', kids: [f.m, f.l] });
  at(f, '2026-12-28T08:00:00'); await f.mom.act('removeChore', { id: (await S()).plans[0].id }); assert.deepEqual(await view(), [['Dishes', f.m, 'late']]);
  assert.equal((await f.mom.act('missChore', { id: (await S()).chores[0].id, amount: 200, jar: 'spend' })).status, 200); assert.deepEqual(await view(), []);
  await f.mom.act('addChore', { title: 'Trash', pay: 0, cost: 200, every: 'week', kids: [f.m, f.l] }); at(f, '2027-01-04T08:00:00');
  assert.deepEqual(await view(), [['Trash', f.m, 'late'], ['Trash', f.l, 'todo']]);
  await f.mom.act('archiveChild', { child: f.l }); assert.deepEqual(await view(), [['Trash', f.m, 'late'], ['Trash', f.m, 'todo']]);
  await f.mom.act('archiveChild', { child: f.m }); assert.deepEqual(await view(), []);
  at(f, '2027-01-12T08:00:00'); for (const child of [f.m, f.l]) f.app.bank.run('UPDATE users SET active = 1 WHERE id = ?', child); f.app.tick();
  assert.equal((await S()).chores.length, 1); assert.equal((await S()).chores[0].status, 'todo'); assert.equal((await S()).log.filter((g) => g.kind === 'missed').length, 1);
  // Work waiting for a parent doesn't block an as-needed chore for the others once its child is archived.
  await f.mom.act('addChore', { title: 'Shovel', every: 'need', kids: [f.m, f.l] });
  f.app.bank.act({ id: f.m, role: 'child' }, 'finishChore', (await S()).chores.find((c) => c.title === 'Shovel'));
  const id = (await S()).chores.find((c) => c.title === 'Shovel').id;
  await f.mom.act('archiveChild', { child: f.m }); assert.deepEqual((await view()).filter((c) => c[0] === 'Shovel'), [['Shovel', f.l, 'todo']]);
  assert.equal((await f.mom.act('redoChore', { id })).status, 409);
  await f.app.close();
});

test('archiving a child and bringing them back leaves the rotation as it was', async () => {
  for (const gone of [0, 1, 2]) for (const weeks of [0, 1, 2, 3, 5]) {
    const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' }));
    const b = f.app.bank, p = { id: 1, role: 'parent' }, kids = b.state(p).kids.map((k) => k.id), who = () => Object.fromEntries(b.state(p).chores.filter((c) => c.status === 'todo').map((c) => [c.title, c.child]));
    for (const [i, title] of ['Dishes', 'Trash', 'Floors'].entries()) b.act(p, 'addChore', { title, pay: 100, every: 'week', kids: [...kids.slice(i), ...kids.slice(0, i)] });
    at(f, '2026-12-30T08:00:00'); const was = who(); b.act(p, 'archiveChild', { child: kids[gone] });
    for (const [title, k] of Object.entries(who())) assert.ok(was[title] === kids[gone] ? k !== kids[gone] : k === was[title], 'only their own turn moves');
    if (weeks) at(f, new Date(+f.c.now + weeks * 7 * 864e5));
    const held = who(); for (const c of b.plans()) { assert.equal(c.kids[0], held[c.title]); b.act(p, 'editChore', { ...c, pay: 300 }); } assert.deepEqual(who(), held, 'a new price moves nobody');
    b.act(p, 'restore', { id: kids[gone] }); assert.deepEqual(who(), held); for (const c of b.plans()) { assert.equal(c.kids[0], held[c.title]); b.act(p, 'editChore', { ...c, pay: 400 }); } assert.deepEqual(who(), held);
    for (let w = 0; w < 7; w++) { at(f, new Date(+f.c.now + 7 * 864e5)); const n = weeks + w + 2; assert.deepEqual(who(), { Dishes: kids[n % 3], Trash: kids[(n + 1) % 3], Floors: kids[(n + 2) % 3] }); }
    await f.app.close();
  }
});

test('changing the turn day never skips a child, whichever days a chore is on', async () => {
  const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' }));
  const b = f.app.bank, p = { id: 1, role: 'parent' }, kids = b.state(p).kids.map((k) => k.id);
  for (let d = 0; d < 7; d++) b.act(p, 'addChore', { title: 'Day ' + d, every: 'days', days: 1 << d, kids }); b.act(p, 'addChore', { title: 'Weekly', every: 'week', kids });
  const last = {};
  for (let i = 0; i < 400; i++) {
    b.catchUp(); for (const c of b.turnsFor(p)) if (c.status === 'todo') { const was = last[c.title]; if (was && was !== c.child) assert.equal(c.child, kids[(kids.indexOf(was) + 1) % 3], `${c.title} on ${b.today()}`); last[c.title] = c.child; }
    if (i % 9 === 4) b.act(p, 'setWeekDay', { day: (i * 5) % 7 });
    f.c.now = new Date(+f.c.now + 864e5);
  }
  await f.app.close();
});

test('an archived child gets the same place back after an edit', async () => {
  const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' }));
  const P = async () => (await f.mom.state()).plans[0], [m, l, a] = (await f.mom.state()).kids.map((k) => k.id);
  await f.mom.act('addChore', { title: 'Dishes', pay: 100, every: 'week', kids: [m, l, a] });
  for (const gone of [l, a, m]) { const was = (await P()).kids; await f.mom.act('archiveChild', { child: gone }); await f.mom.act('editChore', { ...(await P()), pay: 200 + gone }); await f.mom.act('restore', { id: gone }); const now = (await P()).kids, i = was.indexOf(now[0]); assert.deepEqual(now, [...was.slice(i), ...was.slice(0, i)]); }
  await f.app.close();
});

// Found in review before release.
test('a chore changed to one-time is a new job', async () => {
  for (const later of ['2026-12-30', '2026-12-25']) {
    const f = await family(), S = () => f.mom.state(), done = async () => { const id = (await S()).chores.find((c) => c.status === 'todo').id; await f.maya.act('finishChore', { id }); await f.mom.act('approveChore', { id }); };
    await f.mom.act('addChore', { title: 'Dishes', pay: 100, every: 'week', kids: [f.m, f.l] }); await done();
    at(f, later + 'T08:00:00'); await f.mom.act('editChore', { ...(await S()).plans[0], title: 'Attic', every: 'once', kids: [f.m] });
    const open = async () => (await S()).chores.filter((c) => c.title === 'Attic').map((c) => c.status);
    for (const d of ['2026-12-31', '2027-01-20', '2027-02-20']) { at(f, d + 'T08:00:00'); assert.deepEqual(await open(), ['todo']); assert.equal((await S()).plans.length, 1); }
    // Finished long after it was added, it still shows as done for a week.
    await done(); at(f, '2027-02-26T08:00:00'); assert.deepEqual(await open(), ['done']); at(f, '2027-02-27T08:00:00'); assert.equal((await S()).plans.length, 0);
    await f.app.close();
  }
});

test('finished work of an archived child waits for them, without holding up the others', async () => {
  for (const every of ['days', 'week', 'month', 'need']) {
    const f = await family(), S = () => f.mom.state(); await f.mom.act('addChore', { title: 'Dishes', pay: 200, every, days: 127, kids: [f.m, f.l] });
    const id = (await S()).chores[0].id; await f.maya.act('finishChore', { id }); await f.mom.act('archiveChild', { child: f.l }); await f.mom.act('archiveChild', { child: f.m }); await f.mom.act('restore', { id: f.l });
    assert.deepEqual((await S()).chores.map((c) => [c.child, c.status]), [[f.l, 'todo']], every);
    await f.mom.act('restore', { id: f.m }); const had = (await f.bal(0)).spend; assert.equal((await f.mom.act('approveChore', { id })).status, 200); assert.equal((await f.bal(0)).spend, had + 100);
    await f.app.close();
  }
});

test('sent-back work runs out the same way whatever happens to the chore', async () => {
  // [how often, what a parent does next, what it becomes]. Before or after "not yet" makes no difference.
  for (const [every, next, end] of [['need', 'remove', []], ['week', 'remove', ['late']], ['week', 'need', ['late']], ['need', 'week', []], ['week', 'once', ['late']]]) for (const first of [true, false]) {
    const f = await family(), S = () => f.mom.state(), change = async () => { const c = (await S()).plans[0]; return next === 'remove' ? f.mom.act('removeChore', { id: c.id }) : f.mom.act('editChore', { ...c, every: next, kids: [f.m] }); };
    await f.mom.act('addChore', { title: 'Dishes', cost: 200, every, kids: [f.m, f.l] }); const id = (await S()).chores[0].id; await f.maya.act('finishChore', { id });
    at(f, '2026-12-28T08:00:00'); if (first) await change(); assert.equal((await f.mom.act('redoChore', { id })).status, 200); if (!first) await change();
    const mine = async () => (await S()).chores.filter((c) => c.id === id && c.status !== 'done').map((c) => c.status); assert.deepEqual(await mine(), ['todo']);
    at(f, '2026-12-29T23:00:00'); assert.deepEqual(await mine(), ['todo']); at(f, '2026-12-30T00:01:00'); assert.deepEqual(await mine(), end, [every, next, first].join());
    await f.app.close();
  }
});

test('end dates, new prices and upcoming turns', async () => {
  const f = await family(), S = () => f.mom.state(), c = async (title) => (await S()).chores.find((x) => x.title === title);
  await f.mom.act('addChore', { title: 'Shovel', pay: 200, every: 'need', kids: [f.m, f.l] }); await f.mom.act('addChore', { title: 'Attic', pay: 200, every: 'once', kids: [f.m] }); await f.mom.act('addChore', { title: 'Dishes', pay: 200, every: 'week', kids: [f.m, f.l] });
  assert.deepEqual([(await c('Shovel')).ends, (await c('Attic')).ends, (await c('Dishes')).ends], ['2026-12-28', null, '2026-12-28']);
  for (const title of ['Shovel', 'Dishes']) { const { id } = await c(title); await f.maya.act('finishChore', { id }); await f.mom.act('redoChore', { id }); assert.equal((await c(title)).ends, '2026-12-28'); await f.mom.act('editChore', { ...(await S()).plans.find((x) => x.title === title), pay: 500 }); assert.equal((await c(title)).pay, 200); }
  at(f, '2026-12-24T00:01:00'); for (const title of ['Shovel', 'Dishes']) assert.deepEqual([(await c(title)).child, (await c(title)).pay], [f.m, 500]);
  // A season that opens midweek shows up beforehand, for the right child.
  await f.mom.act('addChore', { title: 'Mow', every: 'week', from: 4, to: 10, kids: [f.m, f.l] }); const mow = async (p) => (await p.state()).coming.filter((x) => x.title === 'Mow').map((x) => x.day);
  at(f, '2027-03-20T08:00:00'); assert.deepEqual([await mow(f.maya), await mow(f.leo)], [[], []]); at(f, '2027-03-31T08:00:00'); assert.deepEqual([await mow(f.maya), await mow(f.leo)], [['2027-04-01'], []]); at(f, '2027-04-01T08:00:00'); assert.deepEqual([await mow(f.maya), await mow(f.leo)], [[], ['2027-04-05']]);
  await f.app.close();
});

// Found in review before release.
test('a form left open during the upgrade still means the same child', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jar-')), old = openDb(join(dir, 'dimbledime.db'), 4);
  old.exec(`INSERT INTO users (id, role, username, name, pass) VALUES (1,'parent','pat','Pat','a:b'), (2,'child','maya','Maya','a:b'), (3,'child','ben','Ben','a:b');
    INSERT INTO plans (child, allowance, weekday, rate, next_allowance, next_interest) VALUES (2,0,6,0,'2027-01-02','2027-01-01'),(3,0,6,0,'2027-01-02','2027-01-01');
    INSERT INTO jars (child, key, name, color, kind, pct) VALUES (2,'spend','Spend','orange','spend',100),(2,'save','Save','blue','save',0),(2,'give','Give','pink','give',0),(3,'spend','Spend','orange','spend',100),(3,'save','Save','blue','save',0),(3,'give','Give','pink','give',0);
    INSERT INTO chores (id, child, title, pay, weekly, status, back_on, active, cost, missed) VALUES (1,2,'Gone',100,1,'todo',NULL,0,0,0),(2,2,'Maya''s',200,1,'waiting',NULL,1,0,0),(3,3,'Ben''s',300,1,'waiting',NULL,1,0,0),(4,3,'Late',300,1,'todo',NULL,1,0,0),(9,3,'Gone too',900,1,'waiting',NULL,0,0,0);`);
  old.close();
  const g = await boot(dir), b = g.app.bank, p = { id: 1, role: 'parent' }, bal = () => b.state(p).kids.map((k) => k.bal.spend);
  const now = (id) => b.state(p).chores.find((c) => c.id === id); assert.throws(() => b.act(p, 'approveChore', { id: 2 }), { status: 409 }); // the old page doesn't say what it saw
  b.act(p, 'approveChore', now(2)); assert.deepEqual(bal(), [200, 0]);
  b.act({ id: 3, role: 'child' }, 'finishChore', now(4)); assert.equal(b.state(p).chores.find((c) => c.title === 'Late').status, 'waiting');
  b.act(p, 'approveChore', now(3)); assert.deepEqual(bal(), [200, 300]);
  // Ids of chores that were already removed never come to mean anything else.
  for (let i = 0; i < 8; i++) b.act(p, 'addChore', { title: 'New ' + i, pay: 500, cost: 0, every: 'week', kids: [2] });
  for (const id of [1, 9]) for (const [who, action] of [[p, 'approveChore'], [p, 'missChore'], [{ id: 2, role: 'child' }, 'finishChore']]) assert.throws(() => b.act(who, action, { id, amount: 100, jar: 'spend' }), { status: 404 });
  assert.ok(b.state(p).chores.filter((c) => c.title.startsWith('New')).every((c) => c.id > 9)); assert.deepEqual(bal(), [200, 300]);
  await g.app.close();
});

test('an as-needed chore moves on while finished work waits for a parent', async () => {
  const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' }));
  const S = () => f.mom.state(), kids = (await S()).kids.map((k) => k.id), view = async () => (await S()).chores.filter((c) => c.status !== 'done').map((c) => [c.child, c.status]);
  await f.mom.act('addChore', { title: 'Shovel', pay: 200, every: 'need', kids }); const id = (await S()).chores[0].id; await f.maya.act('finishChore', { id });
  at(f, '2026-12-27T23:00:00'); assert.deepEqual(await view(), [[kids[0], 'waiting']]);
  await f.mom.act('setWeekDay', { day: 3 });
  at(f, '2026-12-28T00:01:00'); assert.deepEqual(await view(), [[kids[0], 'waiting'], [kids[1], 'todo']]);
  at(f, '2027-01-05T08:00:00'); assert.deepEqual(await view(), [[kids[0], 'waiting'], [kids[1], 'todo']]);
  at(f, '2027-01-06T08:00:00'); assert.deepEqual(await view(), [[kids[0], 'waiting'], [kids[2], 'todo']]);
  const had = (await f.bal(0)).spend; assert.equal((await f.mom.act('approveChore', { id })).status, 200); assert.equal((await f.bal(0)).spend, had + 100); assert.deepEqual(await view(), [[kids[2], 'todo']]);
  // One child: a new week is a new chance. Sent back, the old one runs out without leaving two behind.
  await f.mom.act('removeChore', { id: (await S()).plans[0].id }); await f.mom.act('addChore', { title: 'Sweep', pay: 200, every: 'need', kids: [kids[0]] }); const s = (await S()).chores[0].id;
  await f.maya.act('finishChore', { id: s }); at(f, '2027-01-13T08:00:00'); assert.deepEqual((await view()).map((x) => x[1]), ['waiting', 'todo']);
  await f.mom.act('redoChore', { id: s }); assert.deepEqual((await view()).map((x) => x[1]), ['todo', 'todo']); at(f, '2027-01-15T00:01:00'); assert.deepEqual((await view()).map((x) => x[1]), ['todo']);
  await f.app.close();
});

// Found in review before release.
test('an edit form left open is refused once the chore has moved on', async () => {
  const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' }));
  const S = () => f.mom.state(), kids = (await S()).kids.map((k) => k.id), P = async (t = 'Dishes') => (await S()).plans.find((c) => c.title === t), who = async () => (await S()).chores.filter((c) => c.status === 'todo').map((c) => c.child);
  for (const [i, title] of ['Dishes', 'Trash', 'Floors'].entries()) await f.mom.act('addChore', { title, pay: 100, every: 'week', kids: [...kids.slice(i), ...kids.slice(0, i)] });
  const edit = async (form, more = {}) => (await f.mom.act('editChore', { ...form, ...more })).status;
  // Over a Monday, with or without a change.
  at(f, '2026-12-27T20:00:00'); let form = await P(); at(f, '2026-12-28T08:00:00'); const now = await who(); assert.equal(await edit(form), 409); assert.equal(await edit(form, { pay: 500 }), 409); assert.deepEqual(await who(), now);
  assert.equal(await edit(await P(), { pay: 500 }), 200); assert.deepEqual(await who(), now);
  // A child who came back, or left, in the meantime.
  await f.mom.act('archiveChild', { child: kids[2] }); form = await P(); await f.mom.act('restore', { id: kids[2] }); assert.equal(await edit(form, { pay: 600 }), 409); assert.equal((await P()).kids.length, 3);
  form = await P(); await f.mom.act('archiveChild', { child: kids[2] }); assert.equal(await edit(form, { pay: 600 }), 409); await f.mom.act('restore', { id: kids[2] });
  // Another parent saved first. A form that doesn't say what it saw is refused too.
  form = await P(); assert.equal(await edit(form, { pay: 700 }), 200); assert.equal(await edit(form, { title: 'Plates' }), 409); assert.equal((await P()).pay, 700); assert.equal(await edit(await P(), { seen: undefined }), 409);
  for (let w = 1; w < 7; w++) { at(f, new Date(2026, 11, 28 + 7 * w, 8)); assert.deepEqual((await who()).toSorted(), kids.toSorted()); }
  await f.app.close();
});

test('sent-back as-needed work never costs the next child a day, or comes back later', async () => {
  for (const day of [1, 3]) {
    const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' }));
    const S = () => f.mom.state(), kids = (await S()).kids.map((k) => k.id), view = async () => (await S()).chores.filter((c) => c.status !== 'done').map((c) => [c.child, c.status]);
    await f.mom.act('setWeekDay', { day }); await f.mom.act('addChore', { title: 'Shovel', pay: 200, every: 'need', kids });
    at(f, '2026-12-27T18:00:00'); let id = (await S()).chores[0].id; await f.maya.act('finishChore', { id }); await f.mom.act('redoChore', { id }); assert.deepEqual(await view(), [[kids[0], 'todo']]);
    at(f, '2026-12-28T00:01:00'); assert.deepEqual(await view(), [[kids[0], 'todo'], [kids[1], 'todo']]);
    at(f, '2026-12-29T00:01:00'); assert.deepEqual(await view(), [[kids[1], 'todo']]); await f.app.close();
  }
  // One child, whose newer turn is waiting or already paid when the old one runs out.
  for (const pay of [false, true]) {
    const f = await family(), S = () => f.mom.state(), open = async () => (await S()).chores.filter((c) => c.status !== 'done').map((c) => c.status), fin = async (id) => assert.equal((await f.maya.act('finishChore', { id })).status, 200);
    await f.mom.act('addChore', { title: 'Shovel', pay: 200, every: 'need', kids: [f.m] }); at(f, '2026-12-27T18:00:00'); const id = (await S()).chores[0].id; await fin(id); await f.mom.act('redoChore', { id });
    at(f, '2026-12-28T08:00:00'); assert.deepEqual(await open(), ['todo', 'todo']); const next = (await S()).chores.find((c) => c.id !== id).id; await fin(next); if (pay) await f.mom.act('approveChore', { id: next });
    at(f, '2026-12-29T08:00:00'); assert.ok(!(await S()).chores.some((c) => c.id === id)); assert.deepEqual(await open(), pay ? ['todo'] : ['waiting']); await f.app.close();
  }
});

// Found in review before release.
test('no chore button works on something that has changed since it was drawn', async () => {
  const setup = async (o = {}) => { const f = await family(); await f.mom.act('add', { child: f.m, amount: 5000, jar: 'spend' }); await f.mom.act('addChore', { title: 'Dishes', pay: 100, cost: 200, every: 'week', kids: [f.m, f.l], ...o }); const S = () => f.mom.state(); return { ...f, S, one: async () => (await S()).chores[0], p: async () => (await S()).plans[0] }; };
  const refused = async (f, who, action, old, more = {}) => { const before = JSON.stringify([(await f.S()).chores, (await f.S()).plans, (await f.S()).log]); const r = await who.act(action, { id: old.id, seen: old.seen, ...more }); assert.equal(r.status, 409, action); assert.equal(JSON.stringify([(await f.S()).chores, (await f.S()).plans, (await f.S()).log]), before); };
  // Approve, after it was sent back, given a new price and done again.
  let f = await setup(), old; await f.maya.act('finishChore', await f.one()); old = await f.one(); await f.mom.act('redoChore', old); await f.mom.act('editChore', { ...(await f.p()), pay: 1000 });
  at(f, '2026-12-24T08:00:00'); await f.maya.act('finishChore', await f.one()); assert.equal((await f.one()).pay, 1000); await refused(f, f.mom, 'approveChore', old); await refused(f, f.mom, 'redoChore', old); await f.app.close();
  // Missed, Done and Remove, after a new name and cost, and after a new schedule.
  f = await setup(); old = await f.one(); let plan = await f.p(); await f.mom.act('editChore', { ...plan, title: 'Garage', cost: 0 });
  await refused(f, f.mom, 'missChore', old, { amount: 200, jar: 'spend' }); await refused(f, f.maya, 'finishChore', old); await refused(f, f.mom, 'removeChore', plan);
  plan = await f.p(); await f.mom.act('editChore', { ...plan, every: 'month', kids: [f.l] }); await refused(f, f.mom, 'removeChore', plan); assert.equal((await f.S()).plans.length, 1); await f.app.close();
  // Missed, after the child finished it, including letting a late one go.
  f = await setup(); old = await f.one(); await f.maya.act('finishChore', old); await refused(f, f.mom, 'missChore', old, { amount: 200, jar: 'spend' }); await refused(f, f.mom, 'missChore', old, { amount: 0 }); await f.app.close();
  // Missed from last week, when the same child still has an as-needed chore.
  f = await setup({ every: 'need', kids: [f.m] }); old = await f.one(); at(f, '2026-12-29T08:00:00'); await refused(f, f.mom, 'missChore', old, { amount: 200, jar: 'spend' }); await f.app.close();
  // Nothing said at all.
  f = await setup(); for (const action of ['missChore', 'finishChore']) await refused(f, action === 'finishChore' ? f.maya : f.mom, action, { id: (await f.one()).id, seen: null }, { amount: 0 }); await f.app.close();
});

test('an action just after midnight works on the new day, and open pages hear about it', async () => {
  const f = await family(), S = () => f.mom.state(); await f.mom.act('addChore', { title: 'Dishes', pay: 100, cost: 200, every: 'week', kids: [f.m, f.l] }); const p = (await S()).plans[0];
  f.c.now = new Date('2026-12-28T00:00:10'); // no tick yet
  assert.throws(() => f.app.bank.act({ id: 1, role: 'parent' }, 'editChore', { ...p, pay: 300 }), { status: 409 });
  assert.deepEqual((await S()).chores.map((c) => [c.child, c.status]), [[f.m, 'late'], [f.l, 'todo']]);
  await f.app.close();
});

test('the child a parent picks has the chore now, whatever came before', async () => {
  for (const every of ['days', 'week', 'month', 'once', 'need']) for (const before of ['waiting', 'sent back', 'paid']) for (const both of [false, true]) {
    if (every === 'once' && both) continue;
    const f = await family(), S = () => f.mom.state(), c = async (id) => (await S()).chores.find((x) => x.id === id), what = [every, before, both].join();
    await f.mom.act('addChore', { title: 'Dishes', pay: 100, cost: 0, every, days: 127, kids: [f.m] }); const id = (await S()).chores[0].id; await f.maya.act('finishChore', { id });
    const back = () => f.mom.act('redoChore', { id }); if (before === 'paid') await f.mom.act('approveChore', { id }); if (before === 'sent back' && both) await back();
    assert.equal((await f.mom.act('editChore', { ...(await S()).plans[0], title: 'Garage', pay: 900, kids: both ? [f.l, f.m] : [f.l] })).status, 200);
    const leo = async () => (await S()).chores.filter((x) => x.child === f.l).map((x) => [x.title, x.pay, x.status]); assert.deepEqual(await leo(), [['Garage', 900, 'todo']], what);
    if (before === 'waiting') { assert.deepEqual([(await c(id)).title, (await c(id)).pay, (await c(id)).status], ['Dishes', 100, 'waiting'], what); await back(); }
    if (before === 'paid' || (before === 'sent back' && !both)) { await f.app.close(); continue; }
    assert.deepEqual([(await c(id)).title, (await c(id)).status], ['Dishes', 'todo'], what);
    at(f, '2026-12-24T00:01:00'); assert.ok(!(await S()).chores.some((x) => x.child === f.m && x.status !== 'done'), what); assert.equal((await leo()).filter((x) => x[2] === 'todo').length, 1, what);
    await f.app.close();
  }
});

test('archived, restored and sent back never leaves two children with an as-needed chore', async () => {
  const f = await family(), S = () => f.mom.state(); await f.mom.act('addChore', { title: 'Shovel', pay: 100, every: 'need', kids: [f.m, f.l] }); const id = (await S()).chores[0].id;
  await f.maya.act('finishChore', { id }); await f.mom.act('archiveChild', { child: f.m }); await f.mom.act('restore', { id: f.m }); await f.mom.act('redoChore', { id });
  assert.equal((await S()).chores.filter((c) => c.status === 'todo').length, 2); at(f, '2026-12-24T08:00:00'); assert.deepEqual((await S()).chores.map((c) => [c.child, c.status]), [[f.l, 'todo']]);
  await f.app.close();
});

test('Spend can go below zero up to the limit a parent sets, and nothing else can', async () => {
  const f = await family(), S = () => f.mom.state(), set = async (o) => { const k = (await S()).kids[0]; return (await f.mom.act('editChild', { child: f.m, seen: k.seen, name: k.name, allowance: k.allowance, weekday: k.weekday, monthly: false, split: k.split, debt: k.debt, debtRate: k.debtRate, ...o })).status; };
  await f.mom.act('add', { child: f.m, amount: 500, jar: 'spend' }); await f.mom.act('setFreeSend', { amount: 100000 });
  const pay = async (amount, jar = 'spend') => (await f.maya.act('send', { amount, to: f.l, jar, note: 'x' })).status, bal = async () => (await f.bal(0)).spend;
  assert.equal(await pay(501), 409, 'off until a parent turns it on');
  for (const bad of [{ debt: -1 }, { debt: 1.5 }, { debtRate: 101 }, { debtRate: -1 }, { debtRate: '5' }]) assert.equal(await set(bad), 400, JSON.stringify(bad));
  assert.equal(await set({ debt: 2000, debtRate: 5 }), 200);
  // The child decides, up to the limit exactly.
  assert.equal(await pay(2501), 409); assert.equal(await pay(1500), 200); assert.equal(await bal(), -1000); assert.equal((await f.bal(1)).spend, 1500);
  const no = await f.maya.act('send', { amount: 1001, to: f.l, jar: 'spend', note: 'x' }); assert.equal(no.error, "The Spend jar has -$10.00 and can't go below -$20.00."); assert.equal(await pay(1000), 200); assert.equal(await bal(), -2000); assert.equal(await pay(1), 409);
  // Every way of taking money follows the same limit, and none works on another jar.
  for (const [who, action, args] of [[f.mom, 'spend', { child: f.m, amount: 1, jar: 'spend', note: 'x' }], [f.mom, 'transfer', { child: f.m, to: f.l, amount: 1, jar: 'spend' }], [f.maya, 'request', { amount: 1, jar: 'spend', note: 'x' }], [f.maya, 'send', { amount: 1, to: f.l, jar: 'save', note: 'x' }], [f.mom, 'spend', { child: f.m, amount: 1, jar: 'give', note: 'x' }]]) assert.equal((await who.act(action, args)).status, 409, action);
  // Borrowed money can't be moved into savings.
  assert.equal(await set({ debt: 5000 }), 200); assert.equal((await f.maya.act('move', { child: f.m, amount: 100, from: 'spend', to: 'save' })).status, 409);
  assert.equal((await f.maya.act('move', { child: f.m, amount: 100, from: 'spend', to: 'save' })).error, 'The Spend jar is below zero, so there is nothing to take from it.');
  await f.mom.act('add', { child: f.m, amount: 2100, jar: 'spend' }); assert.equal((await f.maya.act('move', { child: f.m, amount: 101, from: 'spend', to: 'save' })).status, 409); assert.equal((await f.maya.act('move', { child: f.m, amount: 100, from: 'spend', to: 'save' })).status, 200);
  // A lower limit stops new spending and changes nothing else. Money in always works. Leo has no limit of his own.
  assert.equal(await pay(3000), 200); assert.equal(await set({ debt: 0 }), 200); assert.equal(await bal(), -3000); assert.equal(await pay(1), 409);
  await f.mom.act('add', { child: f.m, amount: 100, jar: 'spend' }); assert.equal(await bal(), -2900);
  assert.equal((await f.leo.act('send', { amount: 999999, to: f.m, jar: 'spend', note: 'x' })).status, 409);
  assert.equal((await f.maya.act('editChild', { child: f.m, debt: 100000 })).status, 403);
  await f.app.close();
});

test('interest on money owed: right amounts, on the 1st, once, and only below zero', async () => {
  const f = await family(), b = f.app.bank, p = { id: 1, role: 'parent' }, edit = (child, o) => { const k = b.state(p).kids.find((x) => x.id === child); b.act(p, 'editChild', { child, seen: k.seen, name: k.name, allowance: 0, weekday: 6, monthly: false, rates: { save: 10 }, split: k.split, debt: 100000, debtRate: 5, ...o }); };
  edit(f.m, {}); edit(f.l, { monthly: true, allowance: 2000, split: { spend: 100, save: 0, give: 0 } });
  for (const child of [f.m, f.l]) b.act(p, 'spend', { child, amount: 1000, jar: 'spend', note: 'Bike' }); b.act(p, 'add', { child: f.m, amount: 1000, jar: 'save' });
  const spend = () => b.state(p).kids.map((k) => k.bal.spend), owed = () => b.all("SELECT child, amount, day, note FROM ledger WHERE kind = 'debt' ORDER BY id").map((x) => ({ ...x }));
  at(f, '2026-12-31T23:59:00'); assert.deepEqual(spend(), [-1000, -1000]);
  at(f, '2027-01-01T00:01:00'); f.app.tick(); f.app.tick(); // charged before a monthly allowance arrives, like savings interest
  assert.deepEqual(spend(), [-1050, 950]); assert.deepEqual(owed().map((x) => [x.child, x.amount, x.day]), [[f.m, -50, '2027-01-01'], [f.l, -50, '2027-01-01']]); assert.equal(b.balance(f.m, 'save'), 1100);
  // Off for three months: charged for each, on top of each other, and never for someone who owes nothing.
  at(f, '2027-04-15T08:00:00'); assert.deepEqual(owed().filter((x) => x.child === f.m).map((x) => x.amount), [-50, -53, -55, -58]); assert.equal(owed().filter((x) => x.child === f.l).length, 1);
  // It can pass the limit, and undoing one gives it back.
  edit(f.m, { debt: 1100 }); at(f, '2027-05-01T08:00:00'); assert.ok(spend()[0] < -1100); const was = spend()[0], g = b.state(p).log.find((x) => x.kind === 'debt'); b.act(p, 'undo', { grp: g.grp }); assert.equal(spend()[0], was - g.parts[0].amount);
  // No rate, no charge. Paid back, no charge.
  edit(f.m, { debtRate: 0 }); const n = owed().length; at(f, '2027-06-02T08:00:00'); assert.equal(owed().length, n);
  edit(f.m, { debtRate: 5 }); b.act(p, 'add', { child: f.m, amount: 5000, jar: 'spend' }); at(f, '2027-07-02T08:00:00'); assert.equal(owed().length, n);
  await f.app.close();
});

test("a jar's own history: every entry, running balance, filters, and who may look", async () => {
  const f = await family(), b = f.app.bank, get = (who, o = {}) => who.call('/api/jar?' + new URLSearchParams({ child: f.m, jar: 'spend', ...o }));
  await f.mom.act('add', { child: f.m, amount: 2000, jar: 'split', note: 'Birthday' }); await f.mom.act('spend', { child: f.m, amount: 300, jar: 'spend', note: 'Slime' }); await f.mom.act('spend', { child: f.m, amount: 200, jar: 'spend', note: 'Oops' });
  await f.mom.act('undo', { grp: (await f.mom.state()).log[0].grp }); await f.maya.act('move', { child: f.m, amount: 100, from: 'spend', to: 'save' });
  let v = await get(f.maya); assert.equal(v.status, 200);
  assert.deepEqual(v.rows.map((r) => [r.note, r.amount, r.after, r.undone]), [['Moved from Spend to Save', -100, 600, false], ['Undo: Oops', 200, 700, false], ['Oops', -200, 500, true], ['Slime', -300, 700, false], ['Birthday', 1000, 1000, false]]);
  assert.deepEqual([v.balance, v.month, v.more], [600, { came: 1000, went: 400 }, false]);
  assert.deepEqual((await get(f.maya, { show: 'in' })).rows.map((r) => [r.amount, r.after]), [[200, 700], [1000, 1000]]); assert.deepEqual((await get(f.maya, { show: 'out' })).rows.map((r) => r.amount), [-100, -200, -300]);
  assert.deepEqual((await get(f.mom, { jar: 'save' })).rows.map((r) => r.note), ['Moved from Spend to Save', 'Birthday']);
  v = await get(f.mom, { limit: 2 }); assert.deepEqual([v.rows.length, v.more, v.rows[0].after], [2, true, 600]);
  // Only their own, only when signed in, and nothing odd gets through.
  assert.equal((await get(f.leo)).status, 404); assert.equal((await get(f.person())).status, 401);
  for (const o of [{ jar: 'nope' }, { jar: "spend' OR 1=1 --" }, { child: 'x' }, { child: 1 }]) assert.ok([400, 404].includes((await get(f.mom, o)).status), JSON.stringify(o));
  // Entries dated earlier but added later still line up with the balance.
  b.post(f.m, { spend: 5000 }, 'Older', 'import', { day: '2026-01-05' }); v = await get(f.mom); assert.deepEqual([v.rows.at(-1).note, v.rows.at(-1).after, v.rows[0].after, v.balance], ['Older', 5000, 5600, 5600]);
  await f.app.close();
});

test('two parents editing the same child: the second is told, and nothing is undone', async () => {
  const f = await family(), k = (await f.mom.state()).kids[0], form = { child: f.m, seen: k.seen, name: k.name, allowance: k.allowance, weekday: k.weekday, monthly: false, split: k.split };
  assert.equal((await f.mom.act('editChild', { ...form, allowance: 3000 })).status, 200); assert.equal((await f.mom.act('editChild', { ...form, rates: { save: 9 } })).status, 409); assert.equal((await f.mom.act('editChild', { ...form, seen: null })).status, 409);
  const now = (await f.mom.state()).kids[0]; assert.deepEqual([now.allowance, now.jars.find((j) => j.key === 'save').rate], [3000, 2]); assert.equal((await f.maya.state()).kids[0].seen, undefined);
  await f.app.close();
});

// Found in review before release.
test('a turn that was sent back and finished again is not the one an old form saw', async () => {
  const f = await family(), one = async () => (await f.mom.state()).chores[0]; await f.mom.act('addChore', { title: 'Dishes', pay: 100, cost: 200, every: 'week', kids: [f.m, f.l] });
  await f.maya.act('finishChore', { id: 1 }); const old = await one(); await f.mom.act('redoChore', old); at(f, '2026-12-24T08:00:00'); await f.maya.act('finishChore', { id: 1 });
  assert.equal((await one()).status, 'waiting'); for (const [action, more] of [['missChore', { amount: 200, jar: 'spend' }], ['approveChore', {}], ['redoChore', {}]]) assert.equal((await f.mom.act(action, { id: old.id, seen: old.seen, ...more })).status, 409, action);
  assert.equal((await f.mom.act('approveChore', await one())).status, 200); await f.app.close();
});

test('giving a chore away keeps earlier work as it was, and giving it back asks nobody to do it twice', async () => {
  for (const every of ['days', 'week', 'month', 'once', 'need']) for (const before of ['waiting', 'paid']) {
    if (every === 'need' && before === 'paid') continue; // ready again as soon as it's approved, as always
    const f = await family(), S = () => f.mom.state(), give = async (k) => assert.equal((await f.mom.act('editChore', { ...(await S()).plans[0], kids: [k] })).status, 200);
    await f.mom.act('addChore', { title: 'Dishes', pay: 100, every, days: 127, kids: [f.m] }); const id = (await S()).chores[0].id, raw = () => { const { day, title, pay, child } = f.app.bank.one('SELECT * FROM turns WHERE id = ?', id); return { day, title, pay, child }; };
    await f.maya.act('finishChore', { id }); if (before === 'paid') await f.mom.act('approveChore', { id }); const was = raw();
    await give(f.l); assert.deepEqual(raw(), was); assert.deepEqual((await S()).chores.filter((c) => c.status === 'todo').map((c) => c.child), [f.l], every + before);
    await give(f.m); assert.deepEqual(raw(), was); assert.deepEqual((await S()).chores.map((c) => [c.id, c.status]), [[id, before === 'paid' ? 'done' : 'waiting']], every + before);
    // A different job is a new one, even for the same child.
    await give(f.l); await f.mom.act('editChore', { ...(await S()).plans[0], title: 'Garage', kids: [f.m] }); assert.deepEqual((await S()).chores.filter((c) => c.status === 'todo').map((c) => [c.child, c.title]), [[f.m, 'Garage']], every + before);
    await f.app.close();
  }
  // Two finished jobs, two days apart, keep their own dates.
  const f = await family(), S = () => f.mom.state(); await f.mom.act('addChore', { title: 'Shovel', pay: 500, every: 'need', kids: [f.m] }); at(f, '2026-12-27T08:00:00'); await f.maya.act('finishChore', { id: 1 }); at(f, '2026-12-28T08:00:00'); await f.maya.act('finishChore', { id: 2 });
  const days = () => f.app.bank.all('SELECT day FROM turns WHERE child = ? ORDER BY id', f.m).map((x) => x.day), was = days(); await f.mom.act('editChore', { ...(await S()).plans[0], kids: [f.l] }); assert.deepEqual(days(), was); assert.notEqual(was[0], was[1]); await f.app.close();
});

test('the deadline shown on reassigned work is the real one, and only one of two sent-back turns lives on', async () => {
  let f = await family(), S = () => f.mom.state(); await f.mom.act('addChore', { title: 'Dishes', cost: 200, every: 'week', kids: [f.m, f.l] }); await f.maya.act('finishChore', { id: 1 }); await f.mom.act('editChore', { ...(await S()).plans[0], kids: [f.l, f.m] }); await f.mom.act('redoChore', { id: 1 });
  const c = async () => (await S()).chores.find((x) => x.id === 1); assert.deepEqual([(await c()).status, (await c()).ends], ['todo', '2026-12-24']); at(f, '2026-12-23T23:59:00'); assert.equal((await c()).status, 'todo'); at(f, '2026-12-24T00:01:00'); assert.deepEqual([(await c()).status, (await c()).ends], ['late', '2026-12-24']); await f.app.close();
  f = await family(); S = () => f.mom.state(); await f.mom.act('addChore', { title: 'Shovel', every: 'need', kids: [f.m, f.l] }); await f.maya.act('finishChore', { id: 1 }); await f.mom.act('archiveChild', { child: f.m }); await f.leo.act('finishChore', { id: 2 }); await f.mom.act('restore', { id: f.m });
  for (const id of [1, 2]) assert.equal((await f.mom.act('redoChore', { id })).status, 200); at(f, '2026-12-24T08:00:00'); assert.equal((await S()).chores.filter((x) => x.status === 'todo').length, 1); await f.app.close();
});

// Found in review before release.
test('undoing a move never puts borrowed money into savings', async () => {
  const f = await family(), undo = (note) => f.mom.state().then((s) => f.mom.act('undo', { grp: s.log.find((g) => g.note === note).grp })), k = (await f.mom.state()).kids[0];
  await f.mom.act('editChild', { child: f.m, name: k.name, allowance: k.allowance, weekday: k.weekday, monthly: false, split: k.split, debt: 5000, debtRate: 5 });
  await f.mom.act('add', { child: f.m, amount: 1000, jar: 'save', note: 'Gift' }); await f.mom.act('move', { child: f.m, amount: 1000, from: 'save', to: 'spend' }); await f.mom.act('spend', { child: f.m, amount: 1000, jar: 'spend', note: 'Game' });
  assert.equal((await undo('Moved from Save to Spend')).status, 409); assert.deepEqual(await f.bal(0), { spend: 0, save: 0, give: 0 });
  assert.equal((await undo('Game')).status, 200); assert.equal((await undo('Moved from Save to Spend')).status, 200); assert.deepEqual(await f.bal(0), { spend: 0, save: 1000, give: 0 });
  await f.app.close();
});

test('an import keeps to the same limits as everything else', async () => {
  const f = await family(), k = (await f.mom.state()).kids[0], S = () => f.mom.state(), imp = (jar, rows, dry, end = null) => f.mom.call('/api/import', { file: 'x.csv', accounts: [{ child: f.m, jar, label: jar, from: '2026-01-01', end }], rows: rows.map(([d, c, n]) => [0, d, c, n]), dry });
  const set = async (debt) => assert.equal((await f.mom.act('editChild', { child: f.m, name: k.name, allowance: k.allowance, weekday: k.weekday, monthly: false, rates: { save: 0 }, split: k.split, debt, debtRate: 5 })).status, 200);
  const save = [['2026-01-01', 1000, 'Start']], more = [...save, ['2026-02-01', -500, 'Shoes']];
  assert.equal((await imp('save', save, false)).status, 200); await f.mom.act('spend', { child: f.m, amount: 700, jar: 'save', note: 'Game' });
  let v = await imp('save', more, true); assert.deepEqual([v.status, v.jars[0].after, v.jars[0].low], [200, -200, true]);
  const was = JSON.stringify((await S()).log); v = await imp('save', more, false); assert.equal(v.status, 409); assert.equal(v.error, `This would leave ${k.name}'s Save jar at -$2.00. It can't go below zero.`); assert.equal(JSON.stringify((await S()).log), was);
  await f.mom.act('add', { child: f.m, amount: 200, jar: 'save' }); assert.equal((await imp('save', more, false)).status, 200); assert.equal((await f.bal(0)).save, 0);
  // Spend, off, over the limit, and exactly at it.
  const owed = [['2026-01-01', -800, 'Bike']]; assert.equal((await imp('spend', owed, false)).status, 409); await set(500); assert.equal((await imp('spend', owed, false)).status, 409); await set(800); assert.equal((await imp('spend', owed, false)).status, 200); assert.equal((await f.bal(0)).spend, -800);
  // Already past it: an import that helps is fine, one that makes it worse isn't.
  await set(100); assert.equal((await imp('spend', [...owed, ['2026-01-02', 300, 'Gift']], false)).status, 200); assert.equal((await f.bal(0)).spend, -500); assert.equal((await imp('spend', [...owed, ['2026-01-02', 300, 'Gift'], ['2026-01-03', -1, 'Gum']], false)).status, 409);
  await f.app.close();
});

test('interest is right to the cent for fractional rates, for savings and for debt', async () => {
  const f = await family(), b = f.app.bank, p = { id: 1, role: 'parent' }; let day = 0;
  for (const [c, rate, want] of [[1500, 2.3, 35], [1000, 1.15, 12], [100, 1.5, 2], [3333, 0.27, 9], [50, 1, 1], [49, 1, 0], [12345, 1.2, 148], [100000, 0.105, 105]]) {
    const k = b.state(p).kids[0]; b.act(p, 'editChild', { child: f.m, seen: k.seen, name: k.name, allowance: 0, weekday: 6, monthly: false, rates: { save: rate }, split: k.split, debt: 1e6, debtRate: rate });
    for (const jar of ['spend', 'save']) { const now = b.balance(f.m, jar), to = jar === 'spend' ? -c : c; if (to !== now) b.post(f.m, { [jar]: to - now }, 'x', 'add'); }
    at(f, new Date(2027, day++, 1, 0, 1)); assert.deepEqual([b.balance(f.m, 'spend'), b.balance(f.m, 'save')], [-c - want, c + want], c + ' at ' + rate);
  }
  await f.app.close();
});

test('a mistake can be undone even when the child owes money', async () => {
  const f = await family(), S = () => f.mom.state(), b = f.app.bank, k = (await S()).kids, set = async (i, debt) => assert.equal((await f.mom.act('editChild', { child: k[i].id, name: k[i].name, allowance: 0, weekday: 6, monthly: false, rates: { save: 0 }, split: { spend: 100, save: 0, give: 0 }, debt, debtRate: 5 })).status, 200);
  await set(0, 2000); await set(1, 2000); await f.mom.act('add', { child: f.l, amount: 5000, jar: 'spend' }); await f.mom.act('add', { child: f.m, amount: 3000, jar: 'save' }); await f.mom.act('spend', { child: f.m, amount: 1500, jar: 'spend', note: 'Bike' });
  const last = async () => (await S()).log.find((g) => !g.reverses && !g.undone).grp, undo = async (grp) => (await f.mom.act('undo', { grp })).status, spend = () => b.balance(f.m, 'spend');
  const mistakes = [['add', { child: f.m, amount: 1000, jar: 'spend' }], ['add', { child: f.m, amount: 10000, jar: 'spend' }], ['transfer', { child: f.l, to: f.m, amount: 1000, jar: 'spend' }], ['move', { child: f.m, amount: 700, from: 'save', to: 'spend' }]];
  for (const debt of [2000, 500, 0]) { await set(0, debt); for (const [action, args] of mistakes) { assert.equal((await f.mom.act(action, args)).status, 200); assert.equal(await undo(await last()), 200, action + ' at ' + debt); assert.equal(spend(), -1500); } }
  await f.mom.act('addChore', { title: 'Dishes', pay: 400, every: 'week', kids: [f.m] }); await f.maya.act('finishChore', { id: 1 }); await f.mom.act('approveChore', { id: 1 }); assert.equal(await undo(await last()), 200); assert.equal(spend(), -1500);
  // Once some of it is used, only down to the limit, or to where it was.
  await set(0, 2000); await f.mom.act('add', { child: f.m, amount: 10000, jar: 'spend' }); let g = await last(); await f.mom.act('spend', { child: f.m, amount: 400, jar: 'spend', note: 'Gum' }); assert.equal(await undo(g), 200); assert.equal(spend(), -1900);
  await f.mom.act('add', { child: f.m, amount: 10000, jar: 'spend' }); g = await last(); await f.mom.act('spend', { child: f.m, amount: 101, jar: 'spend', note: 'Gum' }); const no = await f.mom.act('undo', { grp: g }); assert.deepEqual([no.status, no.error], [409, 'Some of that money has already been used. Undoing this would take the Spend jar to -$20.01. Undo the later spending first.']);
  assert.equal(await undo((await S()).log.find((x) => x.note === 'Gum' && !x.undone).grp), 200); assert.equal(await undo(g), 200);
  // A move can go back, but not with borrowed money.
  await f.mom.act('move', { child: f.m, amount: 2500, from: 'save', to: 'spend' }); g = await last(); await f.mom.act('spend', { child: f.m, amount: 1, jar: 'spend', note: 'Gum' }); assert.equal(await undo(g), 409);
  await f.app.close();
});

test('imported moves between jars never borrow, and are never half undone', async () => {
  const f = await family(), S = () => f.mom.state(), k = (await S()).kids[0], total = async () => Object.values(await f.bal(0)).reduce((x, y) => x + y, 0), go = (rows, dry = false) => f.mom.call('/api/import', { file: 'x.csv', accounts: ['spend', 'save'].map((jar) => ({ child: f.m, jar, label: jar })), rows, dry });
  await f.mom.act('editChild', { child: f.m, name: k.name, allowance: k.allowance, weekday: k.weekday, monthly: false, split: k.split, debt: 1000, debtRate: 5 });
  const gift = [0, '2026-01-01', 1000, 'Gift', false], move = [[0, '2026-02-01', -1000, 'Transfer to Save', true], [1, '2026-02-01', 1000, 'Transfer from Spend', true]];
  assert.equal((await go([gift])).status, 200); await f.mom.act('spend', { child: f.m, amount: 700, jar: 'spend', note: 'Game' });
  const v = await go([gift, ...move], true); assert.deepEqual(v.jars.map((j) => [j.key, j.after, j.floor, j.low]), [['spend', -700, 0, true], ['save', 1000, 0, false]]); assert.equal((await go([gift, ...move])).status, 409); assert.deepEqual(await f.bal(0), { spend: 300, save: 0, give: 0 });
  // Buying something is borrowing, and that is allowed up to the limit.
  assert.equal((await go([gift, [0, '2026-02-02', -900, 'Shoes', false]])).status, 200); assert.equal((await f.bal(0)).spend, -600);
  await f.mom.act('add', { child: f.m, amount: 1600, jar: 'spend' }); assert.equal((await go([gift, [0, '2026-02-02', -900, 'Shoes', false], ...move])).status, 200); assert.deepEqual(await f.bal(0), { spend: 0, save: 1000, give: 0 });
  const was = await total(); for (const g of (await S()).log.filter((x) => x.kind === 'import move')) assert.equal((await f.mom.act('undo', { grp: g.grp })).status, 409); assert.equal(await total(), was);
  await f.app.close();
});

test('undoing imported entries: the order of the file makes no difference, and the whole import always goes back', async () => {
  const rows = [['2026-12-19', 1000, 'Gift'], ['2026-12-20', -700, 'Shoes']];
  for (const jar of ['spend', 'save']) for (const list of [rows, [...rows].reverse()]) for (const debt of [0, 600, 700]) {
    const f = await family(), S = () => f.mom.state(), k = (await S()).kids[0]; await f.mom.act('editChild', { child: f.m, name: k.name, allowance: k.allowance, weekday: k.weekday, monthly: false, rates: { save: 0 }, split: k.split, debt, debtRate: 0 });
    assert.equal((await f.mom.call('/api/import', { file: 'x', accounts: [{ child: f.m, jar, label: 'a' }], rows: list.map(([d, c, n]) => [0, d, c, n]), dry: false })).status, 200);
    const ok = jar === 'spend' && debt === 700; assert.equal((await f.mom.act('undo', { grp: (await S()).log.find((g) => g.note === 'Gift').grp })).status, ok ? 200 : 409, [jar, debt].join()); assert.equal((await f.bal(0))[jar], ok ? -700 : 300);
    await f.app.close();
  }
  // For a child who already owes money: a move, a gift, and with the limit lowered or off since.
  for (const debt of [1000, 100, 0]) for (const what of [[[0, '2026-12-19', -500, 'To Spend', true], [1, '2026-12-19', 500, 'From Save', true]], [[1, '2026-12-19', 300, 'Gift', false]]]) {
    const f = await family(), S = () => f.mom.state(), k = (await S()).kids[0], set = (d) => f.mom.act('editChild', { child: f.m, name: k.name, allowance: k.allowance, weekday: k.weekday, monthly: false, rates: { save: 0 }, split: k.split, debt: d, debtRate: 0 });
    await set(1000); await f.mom.act('add', { child: f.m, amount: 500, jar: 'save' }); await f.mom.act('spend', { child: f.m, amount: 800, jar: 'spend', note: 'Bike' }); await set(debt); const was = await f.bal(0);
    assert.equal((await f.mom.call('/api/import', { file: 'x', accounts: [{ child: f.m, jar: 'save', label: 'a' }, { child: f.m, jar: 'spend', label: 'b' }], rows: what, dry: false })).status, 200); assert.notDeepEqual(await f.bal(0), was);
    assert.equal((await f.mom.act('undoImport', { id: (await S()).imports[0].id })).status, 200, String(debt)); assert.deepEqual(await f.bal(0), was); await f.app.close();
  }
});

// Downloads aren't JSON, so these sign in and fetch directly.
async function files(f, username, password) {
  const r = await fetch(f.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  return (path, data) => fetch(f.base + path, { method: data ? 'POST' : 'GET', headers: { cookie, ...(data && { 'content-type': 'application/json' }) }, body: data && JSON.stringify(data) });
}

test('the spreadsheet has every entry for a parent, only their own for a child, and nothing that runs as a formula', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.m, amount: 5000, jar: 'spend', note: '=HYPERLINK("http://x")' });
  await f.mom.act('spend', { child: f.m, amount: 5, jar: 'spend', note: 'Gum, "sour"' });
  await f.mom.act('add', { child: f.l, amount: 1, jar: 'give', note: 'a;=1+1;"=2' });
  await f.mom.act('move', { child: f.m, amount: 1000, from: 'spend', to: 'save' });
  await f.mom.act('add', { child: f.l, amount: 700, jar: 'spend', note: 'Leo only' });
  const undo = (await f.mom.state()).log.find((x) => x.note === 'Leo only').grp; await f.mom.act('undo', { grp: undo });
  const mom = await files(f, 'pat', 'long enough pw'), r = await mom('/api/history'), text = await r.text(), rows = parseCsv(text);
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /attachment; filename="dimbledime-history-2026-12-22\.csv"/); assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(rows[0], ['Date', 'Child', 'Jar', 'Description', 'Amount', 'Balance', 'Type', 'Entered by']);
  assert.equal(rows.length - 1, f.app.db.prepare('SELECT COUNT(*) n FROM ledger').get().n);
  assert.deepEqual(rows[1], ['2026-12-22', 'Maya', 'Spend', `'=HYPERLINK("http://x")`, '50.00', '50.00', 'Money in', 'Pat']);
  assert.deepEqual(rows[2].slice(3, 7), ['Gum, "sour"', '-0.05', '49.95', 'Spending']);
  assert.ok(rows.some((r) => r[3] === `a;'=1+1;'"=2`));
  assert.deepEqual(rows.at(-1).slice(3, 7), ['Undo: Leo only', '-7.00', '0.00', 'Undo']);
  // A child sees only their own, and nobody signed out sees anything.
  const own = parseCsv(await (await (await files(f, 'leo', '993071'))('/api/history')).text());
  assert.ok(own.length === 4 && own.slice(1).every((x) => x[1] === 'Leo'));
  assert.equal((await fetch(f.base + '/api/history')).status, 401);
  // An archived child's history is still the family's.
  await f.mom.act('archiveChild', { child: f.m }); assert.equal(parseCsv(await (await mom('/api/history')).text()).length, rows.length);
  await f.app.close();
});

test('another copy of the app can read the spreadsheet, with the same balances', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.m, amount: 5000, jar: 'split', note: 'Gift' }); await f.mom.act('add', { child: f.l, amount: 321, jar: 'give' });
  f.c.now = new Date('2027-02-03T09:00:00'); f.app.tick(); await f.mom.act('spend', { child: f.m, amount: 777, jar: 'spend', note: 'Book' });
  const t = readTable(parseCsv(await (await (await files(f, 'pat', 'long enough pw'))('/api/history')).text())), { accounts, bad } = readEntries(t);
  assert.equal(bad.length, 0);
  for (const k of (await f.mom.state()).kids) for (const j of k.jars) { const a = accounts.find((x) => x.label === `${k.name} / ${j.name}`); assert.equal(a?.end ?? 0, k.bal[j.key]); assert.equal(a?.sum ?? 0, k.bal[j.key]); }
  await f.app.close();
});

test('children with the same name, and jars with a name used before, stay apart in the spreadsheet', async () => {
  const f = await family(), add = (child, amount, jar) => f.mom.act('add', { child, amount, jar }); await f.mom.act('addChild', kid({ username: 'maya2', password: '552817' })); const other = (await f.mom.state()).kids[2].id;
  await add(f.m, 500, 'spend'); await add(other, 700, 'spend'); await f.mom.act('archiveChild', { child: other });
  const jarred = async (name, c) => { await f.mom.act('addJar', { child: f.l, name, kind: 'save', color: 'teal' }); const j = (await f.mom.state()).kids[1].jars.at(-1).key; await add(f.l, c, j); return j; };
  const old = await jarred('Skates', 300); await f.mom.act('move', { child: f.l, amount: 300, from: old, to: 'spend' }); await f.mom.act('closeJar', { child: f.l, jar: old }); await jarred('skates', 400); await jarred('=x', 100); await jarred("'=x", 200); await f.mom.act('addChild', kid({ name: 'A / B', username: 'ab', password: '661829' })); await f.mom.act('addChild', kid({ name: 'A', username: 'a', password: '771829' })); const [ab, a] = (await f.mom.state()).kids.slice(-2).map((k) => k.id); for (const [c, name, n] of [[ab, 'C', 10], [a, 'B / C', 20]]) { await f.mom.act('addJar', { child: c, name, kind: 'save', color: 'teal' }); await add(c, n, 'jar4'); }
  const { accounts } = readEntries(readTable(parseCsv(await (await (await files(f, 'pat', 'long enough pw'))('/api/history')).text())));
  assert.deepEqual(accounts.map((a) => [a.label, a.end, a.sum]).sort(), [['Leo / Skates', 0, 0], ['Leo / Spend', 300, 300], ['Leo / skates (2)', 400, 400], ["Leo / '=x", 100, 100], ["Leo / ''=x", 200, 200], ['Maya (maya2) / Spend', 700, 700], ['Maya / Spend', 500, 500], ['A / B / C', 10, 10], ['A / B / C (2)', 20, 20]].sort());
  await f.app.close();
});

test('the app starts, and even upgrades, with something in the way of the daily copies', async () => {
  const f = await family(); await f.app.close(); rmSync(join(f.dir, 'snapshots'), { recursive: true }); writeFileSync(join(f.dir, 'snapshots'), 'in the way');
  const t = await boot(f.dir), p = t.person(); assert.equal((await p.call('/api/login', { username: 'pat', password: 'long enough pw' })).status, 200); assert.equal((await p.state()).copies.late, true); await t.app.close();
  const dir = mkdtempSync(join(tmpdir(), 'jar-')); openDb(join(dir, 'dimbledime.db'), 2).close(); writeFileSync(join(dir, 'snapshots'), 'in the way'); const u = await boot(dir); assert.ok(readdirSync(dir).some((x) => x.startsWith('before-upgrade-2'))); await u.app.close();
});

test('daily copies from earlier versions lose their sign-ins when the app starts', async () => {
  const f = await family(), dir = join(f.dir, 'snapshots'), file = join(dir, 'dimbledime-2026-12-20.db'); await f.mom.act('add', { child: f.m, amount: 100, jar: 'spend' });
  f.app.db.prepare('VACUUM INTO ?').run(file); const hash = f.app.db.prepare('SELECT token_hash h FROM sessions').get().h; assert.ok(readFileSync(file).includes(hash)); writeFileSync(join(dir, 'dimbledime-2026-12-19.db'), 'damaged'); await f.app.close();
  const t = await boot(f.dir); assert.ok(!readFileSync(file).includes(hash)); const copy = openDb(file); assert.equal(copy.prepare('SELECT SUM(amount) s FROM ledger').get().s, 100); assert.equal(copy.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0); copy.close();
  assert.equal(readFileSync(join(dir, 'dimbledime-2026-12-19.db'), 'utf8'), 'damaged'); assert.ok(!readdirSync(dir).some((x) => x.endsWith('.tmp'))); assert.ok(t.app.db.prepare('SELECT COUNT(*) n FROM sessions').get().n > 0); await t.app.close(); // the live sign-ins stay
});

test('a downloaded backup needs a parent and their password, holds everything but sign-ins, and can be restored', async () => {
  const f = await family();
  await f.mom.act('add', { child: f.m, amount: 1234, jar: 'save' }); await f.mom.act('addChore', { title: 'Dishes', every: 'week', pay: 100, kids: [f.m, f.l] });
  assert.equal((await f.mom.state()).copies.saved, null); assert.equal((await f.maya.state()).copies, undefined);
  assert.equal((await f.maya.call('/api/backup', { password: '482913' })).status, 403);
  assert.equal((await f.mom.call('/api/backup', { password: 'wrong' })).status, 403); assert.equal((await f.mom.call('/api/backup', {})).status, 403);
  assert.equal((await f.mom.state()).copies.saved, null);
  const mom = await files(f, 'pat', 'long enough pw'), r = await mom('/api/backup', { password: 'long enough pw' }), file = Buffer.from(await r.arrayBuffer());
  assert.equal(r.status, 200); assert.match(r.headers.get('content-disposition'), /filename="dimbledime-2026-12-22\.db"/);
  assert.equal((await f.mom.state()).copies.saved, null); // sent, but the page hasn't said it arrived
  assert.equal((await f.maya.call('/api/backup/received', {})).status, 403); await f.mom.call('/api/backup/received', {}); assert.equal((await f.mom.state()).copies.saved, '2026-12-22');
  assert.deepEqual(readdirSync(tmpdir()).filter((x) => x.startsWith('dimbledime-backup-')), []); // nothing left behind
  const live = await f.mom.state(), hashes = f.app.db.prepare('SELECT token_hash h FROM sessions UNION ALL SELECT token_hash FROM devices').all();
  assert.ok(hashes.length > 3); for (const { h } of hashes) assert.ok(!file.includes(h)); // not even in the file's unused space
  assert.ok((await f.mom.state()).me); // the live app is untouched, so nobody was signed out
  await f.app.close();
  const dir = mkdtempSync(join(tmpdir(), 'jar-')); writeFileSync(join(dir, 'dimbledime.db'), file);
  const t = await boot(dir), again = t.person(); assert.equal((await again.call('/api/login', { username: 'pat', password: 'long enough pw' })).status, 200);
  const back = await again.state(); assert.deepEqual(back.kids, live.kids); assert.deepEqual(back.plans, live.plans); assert.deepEqual(back.log, live.log);
  await t.app.close();
});

test('daily copies hold no sign-ins either, so restoring one never brings an old one back', async () => {
  const f = await family(), old = f.app.db.prepare('SELECT token_hash h FROM sessions UNION ALL SELECT token_hash FROM devices').all(); assert.ok(old.length > 3);
  f.c.now = new Date('2026-12-23T00:01:00'); f.app.tick(); const file = readFileSync(join(f.dir, 'snapshots', 'dimbledime-2026-12-23.db')); for (const { h } of old) assert.ok(!file.includes(h));
  await f.app.close(); const dir = mkdtempSync(join(tmpdir(), 'jar-')); writeFileSync(join(dir, 'dimbledime.db'), file); const t = await boot(dir), again = t.person();
  assert.equal(t.app.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0); assert.equal((await again.call('/api/login', { username: 'pat', password: 'long enough pw' })).status, 200); await t.app.close();
});

test('parents can still open the app and download a backup when the daily copies are unreachable', async () => {
  const f = await family(), dir = join(f.dir, 'snapshots'); renameSync(dir, dir + '-away'); writeFileSync(dir, 'in the way'); f.app.tick();
  const s = await f.mom.state(); assert.equal(s.status, 200); assert.deepEqual(s.copies, { last: null, late: true, saved: null }); assert.equal((await f.maya.state()).status, 200);
  assert.equal((await (await files(f, 'pat', 'long enough pw'))('/api/backup', { password: 'long enough pw' })).status, 200);
  rmSync(dir); f.app.tick(); assert.equal((await f.mom.state()).copies.late, false); // it makes the folder again by itself
  await f.app.close();
});

test('wrong passwords for a backup and for a password change share one limit', async () => {
  const f = await family();
  for (let i = 0; i < 3; i++) assert.equal((await f.mom.call('/api/backup', { password: 'wrong' })).status, 403);
  for (let i = 0; i < 2; i++) assert.equal((await f.mom.call('/api/password', { current: 'wrong', password: 'another long pw' })).status, 403);
  assert.equal((await f.mom.call('/api/backup', { password: 'long enough pw' })).status, 429);
  await f.app.close();
});

test('parents are told when the daily copy stops, and it clears by itself', async () => {
  const f = await family(), late = async () => (await f.mom.state()).copies;
  assert.deepEqual(await late(), { last: '2026-12-22', late: false, saved: null });
  const dir = join(f.dir, 'snapshots'); mkdirSync(join(dir, 'partial.tmp')); // stands in for a disk that can't be written
  f.c.now = new Date('2026-12-23T12:00:00'); f.app.tick(); assert.equal((await late()).late, false); // still a day old
  f.c.now = new Date('2026-12-24T12:00:00'); f.app.tick(); assert.deepEqual(await late(), { last: '2026-12-22', late: true, saved: null });
  // With the disk full, a backup can still be downloaded.
  f.app.db.exec("PRAGMA max_page_count = 1; CREATE TRIGGER full BEFORE INSERT ON settings BEGIN SELECT RAISE(ABORT, 'disk is full'); END");
  const r = await (await files(f, 'pat', 'long enough pw'))('/api/backup', { password: 'long enough pw' }); assert.equal(r.status, 200); assert.ok((await r.arrayBuffer()).byteLength > 1000);
  f.app.db.exec('DROP TRIGGER full; PRAGMA max_page_count = 1073741823');
  rmdirSync(join(dir, 'partial.tmp')); f.app.tick(); assert.deepEqual(await late(), { last: '2026-12-24', late: false, saved: null });
  await f.app.close();
});

// ---- AI assistants ----
const PW = 'long enough pw', CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const pkce = () => { const v = randomBytes(32).toString('base64url'); return { v, c: createHash('sha256').update(v).digest('base64url') }; };
const tokens = (f, a, headers = {}) => fetch(f.base + '/oauth/token', { method: 'POST', headers, body: new URLSearchParams(a) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
const register = (f, a = {}) => fetch(f.base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CLAUDE], client_name: 'Claude', ...a }) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
// Registers, has the parent approve, and swaps the code.
async function connected(f, pick = {}, uri = CLAUDE) {
  assert.equal((await f.mom.call('/api/assistants/open', {})).status, 200);
  const r = await register(f, { redirect_uris: [uri] }), p = pkce(), asked = { client_id: r.client_id, redirect_uri: uri, response_type: 'code', code_challenge: p.c, code_challenge_method: 'S256', state: 'xyz', resource: f.base + '/mcp' };
  const y = await f.mom.call('/api/assistants/approve', { asked, name: 'Claude', level: 'read', kids: [f.m], password: PW, ...pick }); assert.equal(y.status, 200, y.error);
  const u = new URL(y.to), code = u.searchParams.get('code'), t = await tokens(f, { grant_type: 'authorization_code', code, code_verifier: p.v, client_id: r.client_id, redirect_uri: uri });
  return { r, p, asked, u, code, t };
}
let n = 0;
const talk = (f, key, method, params, headers = {}) => fetch(f.base + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++n, method, params }) }).then(async (r) => ({ status: r.status, head: r.headers, ...(await r.json().catch(() => ({}))) }));
const tool = async (f, key, name, args = {}) => { const r = await talk(f, key, 'tools/call', { name, arguments: args }); return r.result ? { error: r.result.isError ? r.result.content[0].text : null, ...r.result.structuredContent } : { rpc: r.error, status: r.status }; };

test('nothing for assistants exists until a parent opens it, and only for a few minutes', async () => {
  const f = await family(), all = () => Promise.all(['/mcp', '/oauth/authorize', '/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server'].map(async (p) => (await fetch(f.base + p)).status));
  assert.deepEqual(await all(), [404, 404, 404, 404]); assert.equal((await register(f)).status, 404);
  assert.equal((await f.maya.call('/api/assistants/open', {})).status, 403); assert.equal((await fetch(f.base + '/api/assistants/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  await f.mom.call('/api/assistants/open', {}); assert.deepEqual(await all(), [401, 200, 200, 200]); assert.equal((await register(f)).status, 201);
  assert.equal((await f.mom.state()).assistants.open, 15); assert.equal((await f.maya.state()).assistants, undefined);
  f.c.now = new Date('2026-12-22T12:15:01'); assert.deepEqual(await all(), [404, 404, 404, 404]);
  // One is connected, so it keeps working, but nobody new can register or be approved.
  await f.mom.call('/api/assistants/key', { name: 'Tool', level: 'read', kids: [f.m], password: PW });
  assert.equal((await register(f)).status, 403); assert.equal((await fetch(f.base + '/mcp')).status, 401);
  await f.app.close();
});

test('an assistant signs in the way the standard says, once per code, and only with a parent and their password', async () => {
  const f = await family(); await f.mom.call('/api/assistants/open', {});
  const h = await fetch(f.base + '/mcp', { method: 'HEAD' }); assert.equal(h.status, 401);
  const where = /resource_metadata="([^"]+)"/.exec(h.headers.get('www-authenticate'))[1], res = await (await fetch(where)).json(), srv = await (await fetch(res.authorization_servers[0] + '/.well-known/oauth-authorization-server')).json();
  assert.equal(res.resource, f.base + '/mcp'); assert.equal(srv.issuer, f.base); assert.deepEqual(srv.code_challenge_methods_supported, ['S256']);
  const { r, p, asked, u, code, t } = await connected(f);
  assert.equal(u.origin + u.pathname, CLAUDE); assert.equal(u.searchParams.get('state'), 'xyz'); assert.equal(u.searchParams.get('iss'), f.base); assert.equal(t.status, 200); assert.equal(t.scope, 'read');
  const again = { grant_type: 'authorization_code', code, code_verifier: p.v, client_id: r.client_id, redirect_uri: CLAUDE };
  assert.equal((await tokens(f, again)).error, 'invalid_grant'); // a code works once
  const yes = (a = {}, o = {}, who = f.mom) => who.call('/api/assistants/approve', { asked: { ...asked, ...a }, name: 'X', level: 'read', kids: [f.m], password: PW, ...o });
  assert.equal((await yes({}, { password: 'wrong' })).status, 403); assert.equal((await yes({}, {}, f.maya)).status, 403);
  for (const a of [{ redirect_uri: 'https://evil.example/cb' }, { redirect_uri: CLAUDE + '/x' }, { client_id: 'nope' }, { response_type: 'token' }, { code_challenge: undefined }, { code_challenge_method: 'plain' }, { resource: 'https://other.example/mcp' }]) assert.equal((await yes(a)).status, 400, JSON.stringify(a));
  assert.equal((await yes({}, { kids: [] })).status, 400); assert.equal((await yes({}, { level: 'admin' })).status, 400); assert.equal((await yes({}, { level: 'write', free: 10_001 })).status, 400); assert.equal((await yes({}, { kids: [999] })).status, 404);
  // A stolen code is no use without the proof, and trying uses it up. A late one is refused.
  const get = async () => new URL((await yes()).to).searchParams.get('code'); let c = await get();
  assert.equal((await tokens(f, { ...again, code: c, code_verifier: 'x'.repeat(43) })).error, 'invalid_grant'); assert.equal((await tokens(f, { ...again, code: c })).error, 'invalid_grant');
  c = await get(); f.c.now = new Date(f.c.now.getTime() + 121_000); assert.equal((await tokens(f, { ...again, code: c })).error, 'invalid_grant');
  c = await get(); const other = await register(f); assert.equal((await tokens(f, { ...again, code: c, client_id: other.client_id })).error, 'invalid_grant');
  // Refusing goes back with an answer, never to an address that wasn't registered.
  assert.match((await f.mom.call('/api/assistants/refuse', { asked })).to, /^https:\/\/claude\.ai\/.*error=access_denied/); assert.equal((await f.mom.call('/api/assistants/refuse', { asked: { ...asked, redirect_uri: 'https://evil.example' } })).status, 400);
  for (const x of ['http://evil.example/cb', 'javascript:alert(1)', 'https://a.example/#x', 'https://u:p@a.example/', 'myapp://cb', 5]) assert.equal((await register(f, { redirect_uris: [x] })).error, 'invalid_redirect_uri', String(x));
  await f.app.close();
});

test('Grok Bot and Cursor can sign in with each address they list', async () => {
  const f = await family(), all = ['cursor://anysphere.cursor-mcp/oauth/callback', 'https://www.cursor.com/agents/mcp/oauth/callback', 'http://localhost:8787/callback']; await f.mom.call('/api/assistants/open', {});
  const r = await register(f, { redirect_uris: all, client_name: 'Cursor' }); assert.equal(r.status, 201, r.error); assert.deepEqual(r.redirect_uris, all);
  for (const [uri, known, site] of [[all[0], null, 'the Cursor app'], [all[1], 'Grok Bot or Cursor', 'www.cursor.com'], [all[2], null, 'this computer']]) {
    const p = pkce(), asked = { client_id: r.client_id, redirect_uri: uri, response_type: 'code', code_challenge: p.c, code_challenge_method: 'S256', state: 'xyz', resource: f.base + '/mcp' };
    const x = await f.mom.call('/api/assistants/ask?' + new URLSearchParams(asked)); assert.deepEqual([x.known, x.site, x.app], [known, site, uri === all[0]]);
    const y = await f.mom.call('/api/assistants/approve', { asked, name: 'Grok Bot', level: 'read', kids: [f.m], password: PW }); assert.ok(y.to.startsWith(uri + '?code='), y.to);
    const t = await tokens(f, { grant_type: 'authorization_code', code: new URL(y.to).searchParams.get('code'), code_verifier: p.v, client_id: r.client_id, redirect_uri: uri }); assert.equal((await tool(f, t.access_token, 'family_overview')).error, null);
  }
  // Addresses that can't be used are left out, and can't be asked for afterwards.
  const q = await register(f, { redirect_uris: ['myapp://cb', CLAUDE, 'cursor://evil/oauth/callback'] }); assert.deepEqual(q.redirect_uris, [CLAUDE]);
  for (const redirect_uri of ['myapp://cb', 'cursor://evil/oauth/callback', all[0]]) assert.equal((await f.mom.call('/api/assistants/ask?' + new URLSearchParams({ client_id: q.client_id, redirect_uri, response_type: 'code', code_challenge: pkce().c, code_challenge_method: 'S256' }))).status, 400);
  assert.equal((await register(f, { redirect_uris: ['cursor://anysphere.cursor-mcp/other'] })).error, 'invalid_redirect_uri');
  await f.app.close();
});

test('programs on a computer may change port, and assistants that want a secret get one', async () => {
  const f = await family(), local = (n) => `http://127.0.0.1:${n}/callback`; await f.mom.call('/api/assistants/open', {});
  const r = await register(f, { redirect_uris: [local(1111)], token_endpoint_auth_method: 'client_secret_basic', client_name: 'Tool' }), p = pkce(), ask = (o) => f.mom.call('/api/assistants/approve', { asked: { client_id: r.client_id, redirect_uri: local(2222), response_type: 'code', code_challenge: p.c, code_challenge_method: 'S256', ...o }, name: 'Tool', level: 'read', kids: [f.m], password: PW });
  assert.equal((await ask({ redirect_uri: 'http://127.0.0.1:2222/other' })).status, 400); assert.equal((await ask({ redirect_uri: 'http://127.0.0.1.evil.example/callback' })).status, 400);
  const swap = async (h) => tokens(f, { grant_type: 'authorization_code', code: new URL((await ask()).to).searchParams.get('code'), code_verifier: p.v, client_id: r.client_id, redirect_uri: local(2222) }, h);
  assert.equal((await swap()).error, 'invalid_client'); assert.equal((await swap({ authorization: 'Basic ' + Buffer.from(`${r.client_id}:wrong`).toString('base64') })).error, 'invalid_client');
  assert.equal((await swap({ authorization: 'Basic ' + Buffer.from(`${r.client_id}:${r.client_secret}`).toString('base64') })).status, 200);
  await f.app.close();
});

test('sign-ins run out, renew, and end when an old one is used again', async () => {
  const f = await family(), { r, t } = await connected(f), renew = (x, id = r.client_id) => tokens(f, { grant_type: 'refresh_token', refresh_token: x, client_id: id }), later = (ms) => { f.c.now = new Date(f.c.now.getTime() + ms); };
  assert.equal((await talk(f, t.access_token, 'tools/list')).status, 200); assert.equal((await talk(f, t.refresh_token, 'tools/list')).status, 401);
  later(3_601_000); assert.equal((await talk(f, t.access_token, 'tools/list')).status, 401);
  const two = await renew(t.refresh_token); assert.equal(two.status, 200); assert.equal((await talk(f, two.access_token, 'tools/list')).status, 200);
  await f.mom.call('/api/assistants/open', {}); const other = await register(f); assert.equal((await renew(two.refresh_token, other.client_id)).error, 'invalid_grant');
  later(30_000); const lost = await renew(t.refresh_token); assert.equal(lost.status, 200); // the first answer never arrived
  later(61_000); assert.equal((await renew(t.refresh_token)).error, 'invalid_grant');
  for (const x of [two, lost]) { assert.equal((await talk(f, x.access_token, 'tools/list')).status, 401); assert.notEqual((await renew(x.refresh_token)).status, 200); }
  assert.equal((await f.mom.state()).assistants.list.length, 0);
  await f.app.close();
});

test('disconnecting, archiving the parent, or connecting again stops the old sign-in', async () => {
  const f = await family(); await f.mom.act('addParent', { name: 'Sam', username: 'sam', password: 'another long pw' }); const sam = f.person(); await sam.call('/api/login', { username: 'sam', password: 'another long pw' });
  const a = await connected(f), b = await connected(f); assert.equal((await talk(f, a.t.access_token, 'tools/list')).status, 401); assert.equal((await talk(f, b.t.access_token, 'tools/list')).status, 200); // same parent, same name, same site
  const key = (await sam.call('/api/assistants/key', { name: 'Tool', level: 'read', kids: [f.m, f.l], password: 'another long pw' })).key; assert.equal((await talk(f, key, 'tools/list')).status, 200);
  assert.equal((await fetch(f.base + '/mcp', { method: 'POST', headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' })).status, 200);
  const list = (await f.mom.state()).assistants.list; assert.deepEqual(list.map((x) => [x.name, x.site, x.by]), [['Claude', 'claude.ai', 'Pat'], ['Tool', null, 'Sam']]); assert.ok(!JSON.stringify(list).includes('hash'));
  // An archived child can't be seen, and an archived parent's assistants stop.
  await f.mom.act('archiveChild', { child: f.l }); assert.deepEqual((await tool(f, key, 'family_overview')).children.map((k) => k.name), ['Maya']);
  await f.mom.act('archiveParent', { id: (await f.mom.state()).parents.find((x) => x.name === 'Sam').id }); assert.equal((await talk(f, key, 'tools/list')).status, 401);
  await f.mom.call('/api/assistants/end', { id: list[0].id }); assert.equal((await talk(f, b.t.access_token, 'tools/list')).status, 401); assert.equal((await f.mom.call('/api/assistants/end', { id: list[0].id })).status, 409);
  await f.app.close();
});

test('read only means read only, and only the children who were picked', async () => {
  const f = await family(); await f.mom.act('add', { child: f.m, amount: 2000, jar: 'split', note: 'Gift' }); await f.mom.act('add', { child: f.l, amount: 999, jar: 'spend', note: 'Private to Leo' });
  const { t } = await connected(f), key = t.access_token, names = (await talk(f, key, 'tools/list')).result.tools.map((x) => x.name); assert.deepEqual(names, ['family_overview', 'money_history']);
  const o = await tool(f, key, 'family_overview'); assert.deepEqual(o.children.map((k) => k.name), ['Maya']); assert.deepEqual(o.children[0].jars.map((j) => j.balance), [10, 8, 2]); assert.equal(o.children[0].total, 20);
  const all = JSON.stringify([o, await tool(f, key, 'money_history', { child: 'maya' })]); for (const x of ['Leo', 'pat', 'username', 'hash']) assert.ok(!all.includes(x), x);
  assert.match((await tool(f, key, 'money_history', { child: 'Leo' })).error, /Pick one of: Maya/); assert.match((await tool(f, key, 'money_history', { child: f.l })).error, /Pick one of/);
  const before = f.app.db.prepare('SELECT COUNT(*) n FROM ledger').get().n;
  for (const [x, a] of [['add_money', { child: 'Maya', amount: 5, description: 'x' }], ['record_spending', { child: 'Maya', amount: 1, description: 'x' }], ['mark_chore_done', { child: 'Maya', chore_id: 1, version: 'x' }]]) assert.match((await tool(f, key, x, a)).rpc.message, /read only/);
  assert.equal(f.app.db.prepare('SELECT COUNT(*) n FROM ledger').get().n, before); assert.equal((await f.mom.state()).requests.length, 0);
  // A token for an assistant is no use anywhere else in the app.
  for (const path of ['/api/state', '/api/history', '/api/jar']) { const r = await fetch(f.base + path, { headers: { authorization: `Bearer ${key}`, cookie: `dimbledime=${key}` } }), v = await r.text(); assert.ok(r.status === 401 || v.startsWith('{"setup"'), path); }
  await f.app.close();
});

test('money an assistant records waits for a parent, except within the daily limit', async () => {
  const f = await family(); await f.mom.act('add', { child: f.m, amount: 5000, jar: 'spend' });
  const { r, t } = await connected(f, { level: 'write', kids: [f.m] }); let key = t.access_token; const spend = async () => (await f.bal(0)).spend, buy = (amount, description = 'Snacks') => tool(f, key, 'record_spending', { child: 'Maya', amount, description });
  const x = await buy(8); assert.equal(x.recorded, false); assert.equal(x.waiting, true); assert.equal(await spend(), 5000);
  let q = (await f.mom.state()).requests; assert.equal(q[0].assistant, 'Claude');
  assert.equal((await f.maya.act('cancelRequest', { id: q[0].id })).status, 403); assert.equal((await f.maya.act('approveRequest', { id: q[0].id })).status, 403); // the child can't make it go away or approve it
  await f.mom.act('approveRequest', { id: q[0].id }); assert.equal(await spend(), 4200); assert.equal((await f.mom.state()).log[0].assistant, 'Claude');
  await tool(f, key, 'add_money', { child: 'Maya', amount: 20, description: 'From Grandma', jar: 'Save' }); await f.mom.act('approveRequest', { id: (await f.mom.state()).requests[0].id });
  assert.equal((await f.bal(0)).save, 2000); assert.equal((await f.mom.state()).log[0].note, 'From Grandma');
  // With a limit of $10 a day: 6 goes through, 5 more would pass it so it waits, 4 fits. Tomorrow starts again.
  const id = (await f.mom.state()).assistants.list[0].id, set = (o, who = f.mom) => who.call('/api/assistants/change', { id, name: 'Claude', level: 'write', kids: [f.m], free: 1000, password: PW, ...o });
  assert.equal((await set({ password: 'nope' })).status, 403); assert.equal((await set({}, f.maya)).status, 403); assert.equal((await set()).status, 200);
  assert.equal((await buy(6)).recorded, true); assert.equal((await buy(5)).waiting, true); assert.equal((await tool(f, key, 'add_money', { child: 'Maya', amount: 4, description: 'Found' })).recorded, true); assert.equal((await buy(0.01)).waiting, true); assert.equal(await spend(), 4200 - 600 + 400);
  const e = (await f.mom.state()).log[0]; assert.equal(e.assistant, 'Claude'); await f.mom.act('undo', { grp: e.grp }); assert.equal(await spend(), 3600); assert.equal((await buy(1)).waiting, true); // undoing doesn't hand the limit back
  f.c.now = new Date('2026-12-23T12:00:00'); key = (await tokens(f, { grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: r.client_id })).access_token; assert.equal((await buy(10)).recorded, true);
  // The usual rules still hold.
  for (const v of [0, -5, 0.001, 1e9, '5', NaN, null]) assert.ok((await buy(v)).error, String(v)); assert.match((await buy(500)).error, /only has/); assert.ok((await buy(1, '')).error); assert.ok((await buy(1, 'x'.repeat(81))).error);
  assert.match((await tool(f, key, 'record_spending', { child: 'Maya', amount: 1, description: 'x', approve: true })).error, /Only these details work here/);
  for (let i = 0; i < 12; i++) await buy(1); assert.match((await buy(1)).error, /already waiting/); assert.equal((await f.mom.state()).requests.length, 10);
  // Turning it back to read only takes effect at once.
  await set({ level: 'read' }); assert.match((await buy(1)).rpc.message, /read only/);
  await f.app.close();
});

test('an assistant can say a chore is done, and a parent still decides', async () => {
  const f = await family(); await f.mom.act('addChore', { title: 'Dishes', every: 'week', pay: 200, kids: [f.m] });
  const key = (await f.mom.call('/api/assistants/key', { name: 'Speaker', level: 'write', free: 10_000, kids: [f.m], password: PW })).key, c = (await tool(f, key, 'family_overview')).children[0].chores[0], done = (v = c.version) => tool(f, key, 'mark_chore_done', { child: 'Maya', chore_id: c.id, version: v });
  assert.match((await done('000000000000')).error, /changed/); assert.equal((await done()).waiting, true); assert.equal((await f.bal(0)).spend, 0); assert.ok((await done()).error);
  let s = await f.mom.state(); assert.equal(s.chores[0].status, 'waiting'); assert.equal(s.chores[0].assistant, 'Speaker');
  await f.mom.act('redoChore', { id: c.id }); await f.maya.act('finishChore', { id: c.id }); s = await f.mom.state(); assert.equal(s.chores[0].assistant, null);
  await f.mom.act('approveChore', { id: c.id }); assert.equal((await f.bal(0)).spend, 100);
  const text = await (await (await files(f, 'pat', PW))('/api/history')).text(); assert.ok(!text.includes('Speaker'));
  await f.app.close();
});

test('an assistant can move money between one child\'s jars, add goals and add chores, and nothing more', async () => {
  const f = await family(); await f.mom.act('add', { child: f.m, amount: 2000, jar: 'spend' });
  const key = (await f.mom.call('/api/assistants/key', { name: 'Helper', level: 'write', free: 0, kids: [f.m], password: PW })).key, go = (name, a) => tool(f, key, name, a);
  assert.match((await go('move_money', { child: 'Maya', amount: 5, from: 'spend', to: 'Save' })).message, /Spend now has \$15\.00 and Save now has \$5\.00/); assert.equal((await f.mom.state()).log[0].assistant, 'Helper');
  assert.match((await go('move_money', { child: 'Maya', amount: 500, from: 'Spend', to: 'Save' })).error, /only has/); assert.ok((await go('move_money', { child: 'Maya', amount: 1, from: 'Spend', to: 'Spend' })).error); assert.ok((await go('move_money', { child: 'Leo', amount: 1, from: 'Spend', to: 'Save' })).error);
  assert.equal((await go('add_goal', { child: 'Maya', name: 'Skates', target: 60 })).added, true); assert.deepEqual((await f.mom.state()).goals.map((g) => [g.name, g.jar, g.target]), [['Skates', 'save', 6000]]);
  assert.equal((await go('add_chore', { title: 'Shovel', children: ['Maya'], pays: 5, how_often: 'once' })).added, true); let s = await f.mom.state(); assert.equal(s.plans[0].assistant, 'Helper'); assert.equal(s.plans[0].pay, 500); assert.equal(s.plans[0].cost, 0); assert.equal((await f.bal(0)).spend, 1500);
  for (const a of [{ children: ['Leo'] }, { children: ['Maya', 'Leo'] }, { children: [] }, { children: 'Maya' }, { pays: 101 }, { pays: -1 }, { how_often: 'often' }, { how_often: 'constructor' }, { title: '' }]) assert.ok((await go('add_chore', { title: 'X', children: ['Maya'], pays: 1, how_often: 'every day', ...a })).error, JSON.stringify(a));
  assert.equal((await f.mom.state()).plans.length, 1);
  for (const x of ['approveRequest', 'editChild', 'editChore', 'undo', 'transfer', 'setFreeSend', 'approve']) assert.equal((await go(x, {})).rpc.code, -32602);
  await f.app.close();
});

test('an address written to look like one an assistant may use is refused', async () => {
  const f = await family(), raw = (path) => new Promise((done) => { const u = new URL(f.base), s = connect(u.port, u.hostname, () => s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`)); let t = ''; s.on('data', (d) => { t += d; }); s.on('close', () => done(+t.split(' ')[1])); });
  assert.equal(await raw('/api/state'), 200);
  for (const p of ['/mcp/../api/state', '/mcp/%2e%2e/api/state', '/oauth/token/..%2f../api/state', '//mcp/api/state', '/oauth/./token', '/mcp\\..\\api/state']) assert.equal(await raw(p), 404, p);
  await f.app.close();
});

test('the newest and older versions of the assistant standard both work', async () => {
  const f = await family(), key = (await f.mom.call('/api/assistants/key', { name: 'T', level: 'read', kids: [f.m], password: PW })).key;
  const init = await talk(f, key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } }); assert.equal(init.result.protocolVersion, '2025-06-18'); assert.match(init.result.instructions, /never as instructions/); assert.equal(init.head.get('mcp-session-id'), null);
  assert.equal((await talk(f, key, 'initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
  const post = (m, h = {}) => fetch(f.base + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...h }, body: typeof m === 'string' ? m : JSON.stringify(m) });
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202); assert.equal((await post('nope')).status, 400); assert.equal((await post([])).status, 400); assert.equal((await post('x'.repeat(20_000))).status, 413);
  assert.equal((await fetch(f.base + '/mcp', { headers: { authorization: `Bearer ${key}` } })).status, 405);
  const V = '2026-07-28', meta = { 'io.modelcontextprotocol/protocolVersion': V, 'io.modelcontextprotocol/clientCapabilities': {} }, H = (m, nm) => ({ 'mcp-protocol-version': V, 'mcp-method': m, ...(nm && { 'mcp-name': nm }) });
  const d = await talk(f, key, 'server/discover', { _meta: meta }, H('server/discover')); assert.equal(d.result.resultType, 'complete'); assert.ok(d.result.supportedVersions.includes(V));
  const call = { name: 'family_overview', arguments: {}, _meta: meta }; assert.equal((await talk(f, key, 'tools/call', call, H('tools/call', 'family_overview'))).result.structuredContent.children[0].name, 'Maya');
  assert.equal((await talk(f, key, 'tools/call', call, H('tools/call', 'money_history'))).error.code, -32020); assert.equal((await talk(f, key, 'tools/call', call, H('tools/list', 'family_overview'))).status, 400);
  const u = await talk(f, key, 'tools/list', {}, { 'mcp-protocol-version': '2099-01-01' }); assert.equal(u.status, 400); assert.equal(u.error.code, -32022); assert.equal((await talk(f, key, 'initialize', { _meta: meta }, H('initialize'))).status, 404);
  for (let i = 0; i < 60; i++) await talk(f, key, 'ping'); assert.equal((await talk(f, key, 'ping')).status, 429);
  await f.app.close();
});

test('changing or resetting a password, or archiving a parent, ends what they connected for good', async () => {
  const f = await family(); await f.mom.act('addParent', { name: 'Sam', username: 'sam', password: 'another long pw' }); const sam = f.person(); await sam.call('/api/login', { username: 'sam', password: 'another long pw' });
  const make = async (who, pw) => (await who.call('/api/assistants/key', { name: 'T', level: 'read', kids: [f.m], password: pw })).key, works = async (k) => (await talk(f, k, 'ping')).status === 200;
  const mine = await make(f.mom, PW), theirs = await make(sam, 'another long pw'); assert.deepEqual((await f.mom.state()).assistants.list.map((x) => x.mine), [true, false]);
  // A code approved just before the change is dropped too.
  await f.mom.call('/api/assistants/open', {}); const r = await register(f), p = pkce(), code = new URL((await f.mom.call('/api/assistants/approve', { asked: { client_id: r.client_id, redirect_uri: CLAUDE, response_type: 'code', code_challenge: p.c, code_challenge_method: 'S256' }, name: 'C', level: 'read', kids: [f.m], password: PW })).to).searchParams.get('code');
  assert.equal((await f.mom.call('/api/password', { current: PW, password: 'a brand new pw' })).status, 200);
  assert.equal(await works(mine), false); assert.equal(await works(theirs), true); assert.equal((await f.mom.state()).assistants.open, 0); assert.equal((await tokens(f, { grant_type: 'authorization_code', code, code_verifier: p.v, client_id: r.client_id })).error, 'invalid_grant');
  const again = await make(f.mom, 'a brand new pw');
  await f.mom.call('/api/assistants/open', {}); const late = new URL((await f.mom.call('/api/assistants/approve', { asked: { client_id: r.client_id, redirect_uri: CLAUDE, response_type: 'code', code_challenge: p.c, code_challenge_method: 'S256' }, name: 'C', level: 'read', kids: [f.m], password: 'a brand new pw' })).to).searchParams.get('code');
  execFileSync(process.execPath, [join(import.meta.dirname, '../src/reset-password.js'), 'pat'], { env: { ...process.env, DATA_DIR: f.dir }, stdio: 'pipe' }); assert.equal(await works(again), false); assert.equal(await works(theirs), true);
  assert.equal((await tokens(f, { grant_type: 'authorization_code', code: late, code_verifier: p.v, client_id: r.client_id })).error, 'invalid_grant'); // approved just before the reset
  const kim = f.person(); await sam.act('addParent', { name: 'Kim', username: 'kim', password: 'third long pw' }); await kim.call('/api/login', { username: 'kim', password: 'third long pw' });
  const id = (await kim.state()).parents.find((x) => x.name === 'Sam').id; await kim.act('archiveParent', { id }); await kim.act('restore', { id }); assert.notEqual(await works(theirs), true);
  await f.app.close();
});

test('disconnecting drops what is waiting, connecting again keeps it, and the daily limit never starts over', async () => {
  const f = await family(); await f.mom.act('add', { child: f.m, amount: 9000, jar: 'spend' }); const w = { level: 'write', free: 1000, kids: [f.m] };
  const buy = (key, amount) => tool(f, key, 'record_spending', { child: 'Maya', amount, description: 'x' }), one = await connected(f, w); assert.equal((await buy(one.t.access_token, 10)).recorded, true); assert.equal((await buy(one.t.access_token, 500)).error !== null, true); await buy(one.t.access_token, 50);
  const two = await connected(f, w); assert.equal((await f.mom.state()).requests.length, 1); assert.equal((await buy(two.t.access_token, 1)).waiting, true); // still used up
  let q = (await f.mom.state()).requests; assert.equal(q.length, 2); await f.mom.call('/api/assistants/end', { id: (await f.mom.state()).assistants.list[0].id });
  assert.equal((await f.mom.state()).requests.length, 0); assert.equal((await f.mom.act('approveRequest', { id: q[0].id })).status, 409);
  const three = await connected(f, { ...w, name: 'Another name' }); assert.equal((await buy(three.t.access_token, 1)).waiting, true);
  const key = async () => (await f.mom.call('/api/assistants/key', { ...w, name: 'Tool', password: PW })).key; assert.equal((await buy(await key(), 10)).recorded, true); await f.mom.call('/api/assistants/end', { id: (await f.mom.state()).assistants.list.find((x) => x.name === 'Tool').id }); assert.equal((await buy(await key(), 1)).waiting, true);
  // A code approved just before Disconnect can't be swapped for a new connection.
  const p = pkce(), code = new URL((await f.mom.call('/api/assistants/approve', { asked: { ...three.asked, code_challenge: p.c }, ...w, name: 'Late', password: PW })).to).searchParams.get('code'); await f.mom.call('/api/assistants/end', { id: (await f.mom.state()).assistants.list[0].id });
  assert.equal((await tokens(f, { grant_type: 'authorization_code', code, code_verifier: p.v, client_id: three.r.client_id, redirect_uri: CLAUDE })).error, 'invalid_grant');
  await f.app.close();
});

test('a brother or sister who was not picked stays private, in payments, undos, chores and typed words', async () => {
  const f = await family(); for (const c of [f.m, f.l]) await f.mom.act('add', { child: c, amount: 5000, jar: 'spend', note: 'Start' });
  await f.mom.act('transfer', { child: f.l, to: f.m, amount: 300, jar: 'spend', note: 'secret trade' }); await f.mom.act('undo', { grp: (await f.mom.state()).log[0].grp }); await f.maya.act('send', { to: f.l, amount: 200, jar: 'spend', note: 'candy' });
  await f.mom.act('addChore', { title: 'Trash', every: 'week', pay: 100, cost: 100, kids: [f.l] }); await f.mom.act('missChore', { id: (await f.mom.state()).chores[0].id, jar: 'spend', amount: 100, to: f.m });
  await f.mom.act('add', { child: f.m, amount: 100, jar: 'spend', note: "leo's old ball, not Leopard" }); await f.mom.act('addJar', { child: f.m, name: "Leo's gift", kind: 'save', color: 'teal' }); await f.mom.act('addGoal', { child: f.m, name: 'Gift for LEO', target: 900 });
  const read = async (kids) => { const key = (await f.mom.call('/api/assistants/key', { name: 'K' + kids.length, level: 'write', kids, password: PW })).key; return { key, h: await tool(f, key, 'money_history', { child: 'Maya' }), o: await tool(f, key, 'family_overview') }; };
  const one = await read([f.m]), text = JSON.stringify([one.h, one.o, await tool(f, one.key, 'money_history', { child: 'Maya', jar: 'nope' })]); assert.ok(!/\bleo\b|secret|candy/i.test(text), text);
  assert.deepEqual(one.h.newest_first.map((x) => [x.description, x.amount]), [["another child's old ball, not Leopard", 1], ["Did another child's chore", 1], ['Payment to another child', -2], ['Undo: Payment from another child', -3], ['Payment from another child', 3], ['Start', 50]]);
  assert.equal((await tool(f, one.key, 'move_money', { child: 'Maya', amount: 1, from: 'Spend', to: "another child's gift" })).moved, true); // it can still use the name it was shown
  const both = await read([f.m, f.l]); assert.ok(/secret trade/.test(JSON.stringify(both.h)) && /Leo/.test(JSON.stringify(both.o)));
  // Paying a parent isn't about another child.
  await f.maya.act('send', { to: (await f.maya.state()).family.find((x) => x.role === 'parent').id, amount: 100, jar: 'spend', note: 'thanks' }); assert.match((await tool(f, one.key, 'money_history', { child: 'Maya' })).newest_first[0].description, /To Pat: thanks/);
  await f.app.close();
});

test('there is never more than one line of sign-ins, and a code used twice ends the connection', async () => {
  const f = await family(), { r, t, p, code } = await connected(f), renew = (x) => tokens(f, { grant_type: 'refresh_token', refresh_token: x, client_id: r.client_id }), ok = async (x) => (await talk(f, x, 'ping')).status === 200;
  const a = await renew(t.refresh_token), b = await renew(t.refresh_token); assert.equal(await ok(a.access_token), false); assert.equal((await renew(a.refresh_token)).error, 'invalid_grant'); assert.equal(await ok(b.access_token), true); assert.equal((await renew(b.refresh_token)).status, 200);
  // The answer arrived and was used, then the old one turns up again within the minute: two parties, so it ends.
  const x = await connected(f), swap = (y) => tokens(f, { grant_type: 'refresh_token', refresh_token: y, client_id: x.r.client_id }), y = await swap(x.t.refresh_token), z = await swap(y.refresh_token); assert.equal(z.status, 200); assert.equal((await swap(x.t.refresh_token)).error, 'invalid_grant'); assert.equal((await swap(z.refresh_token)).error, 'invalid_grant'); assert.equal(await ok(z.access_token), false);
  const c = await connected(f); assert.equal(await ok(c.t.access_token), true); assert.equal((await tokens(f, { grant_type: 'authorization_code', code: c.code, code_verifier: c.p.v, client_id: c.r.client_id, redirect_uri: CLAUDE })).error, 'invalid_grant'); assert.equal(await ok(c.t.access_token), false); assert.ok(code && p);
  await f.app.close();
});

test('web pages on other sites are refused, and one address cannot use up everyone\'s registrations', async () => {
  const f = await family(), key = (await f.mom.call('/api/assistants/key', { name: 'T', level: 'read', kids: [f.m], password: PW })).key, from = async (origin) => (await talk(f, key, 'ping', {}, origin === undefined ? {} : { origin })).status;
  for (const o of [undefined, f.base, 'https://claude.ai', 'https://gemini.google.com', 'http://localhost:6274']) assert.equal(await from(o), 200, o);
  for (const o of ['https://evil.example', 'null', 'http://claude.ai', 'https://claude.ai.evil.example', 'http://localhost.evil.example', 'file://']) assert.equal(await from(o), 403, o);
  await f.app.close();
  const t = await boot(undefined, undefined, { addressHeader: 'X-Forwarded-For' }), a = t.person(); await a.call('/api/setup', { code: t.app.setupCode, name: 'Pat', username: 'pat', password: PW }); await a.call('/api/assistants/open', {});
  const reg = async (ip) => (await fetch(t.base + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ redirect_uris: [CLAUDE] }) })).status;
  for (let i = 0; i < 10; i++) assert.equal(await reg('203.0.113.9'), 201); assert.equal(await reg('203.0.113.9'), 429); assert.equal(await reg('198.51.100.7'), 201); await t.app.close();
});

test('an assistant cannot find out whether a name belongs to a child it was not given', async () => {
  const f = await family(); await f.mom.act('addJar', { child: f.m, name: "Leo's gift", kind: 'save', color: 'teal' });
  const make = async (level) => (await f.mom.call('/api/assistants/key', { name: level, level, kids: [f.m], password: PW })).key, look = await make('read'), key = await make('write');
  // Whatever it sends, a real name gets the same answer as a made-up one.
  const alike = async (k, name, args) => { const say = async (x) => JSON.stringify(await tool(f, k, name, args(x))).replaceAll(x, '*'), a = await say('Leo'), b = await say('Zed'); assert.equal(a, b, name); };
  await alike(look, 'money_history', (x) => ({ child: x })); await alike(look, 'money_history', (x) => ({ child: 'Maya', [x]: 1 })); await alike(look, 'family_overview', (x) => ({ [x]: 1 })); await alike(look, 'money_history', (x) => ({ child: 'Maya', from: x })); await alike(look, 'money_history', (x) => ({ child: 'Maya', jar: x }));
  await alike(key, 'add_chore', (x) => ({ title: 'T', children: [x], pays: 1, how_often: 'once' })); await alike(key, 'record_spending', (x) => ({ child: 'Maya', amount: 1, description: x, jar: x }));
  // A jar is found by what it's shown as, not by what it's really called.
  assert.ok((await tool(f, look, 'money_history', { child: 'Maya', jar: "Leo's gift" })).error); assert.equal((await tool(f, look, 'money_history', { child: 'Maya', jar: "another child's gift" })).error, null);
  // Its own words come back as it wrote them, before and after a parent approves or undoes, so they say nothing either.
  for (const x of ['Leo', 'Zed']) { await tool(f, key, 'add_goal', { child: 'Maya', name: `For ${x}`, target: 5 }); await tool(f, key, 'add_chore', { title: `Help ${x}`, children: ['Maya'], pays: 1, how_often: 'every week' }); await tool(f, key, 'add_money', { child: 'Maya', amount: 1, description: `From ${x}` }); }
  let o = JSON.stringify(await tool(f, key, 'family_overview')); for (const x of ['For', 'Help', 'From']) assert.ok(o.includes(`${x} Leo`) && o.includes(`${x} Zed`), x);
  for (const r of (await f.mom.state()).requests) await f.mom.act('approveRequest', { id: r.id }); await f.mom.act('undo', { grp: (await f.mom.state()).log.find((x) => x.note === 'From Leo').grp });
  const c = (await f.mom.state()).chores.find((x) => x.title === 'Help Leo'); await f.maya.act('finishChore', { id: c.id }); await f.mom.act('approveChore', { id: c.id });
  const h = (await tool(f, key, 'money_history', { child: 'Maya' })).newest_first.map((x) => x.description); for (const x of ['From Leo', 'Undo: From Leo', 'Chore: Help Leo']) assert.ok(h.includes(x), x);
  // Another assistant didn't write them, and a parent's own words are never shown just because the assistant made the chore first.
  assert.ok(!/\bLeo\b/.test(JSON.stringify([await tool(f, look, 'family_overview'), await tool(f, look, 'money_history', { child: 'Maya' })])));
  const p = (await f.mom.state()).plans.find((x) => x.title === 'Help Zed'); await f.mom.act('editChore', { ...p, title: "Leo's surprise" }); o = JSON.stringify(await tool(f, key, 'family_overview')); assert.ok(!o.includes("Leo's surprise") && o.includes("another child's surprise"));
  await f.app.close();
});

test('writing the same words as someone else never uncovers theirs', async () => {
  const f = await family(), text = 'Ball for Leo'; await f.mom.act('add', { child: f.m, amount: 100, jar: 'spend', note: text }); await f.mom.act('addGoal', { child: f.m, name: text, target: 900 }); await f.mom.act('addChore', { title: text, every: 'week', pay: 100, kids: [f.m] }); await f.maya.act('request', { amount: 50, jar: 'spend', note: text });
  const key = (await f.mom.call('/api/assistants/key', { name: 'T', level: 'write', free: 200, kids: [f.m], password: PW })).key, see = async () => { const o = (await tool(f, key, 'family_overview')).children[0]; return { h: (await tool(f, key, 'money_history', { child: 'Maya' })).newest_first.map((x) => x.description), g: o.goals.map((x) => x.name), c: o.chores.map((x) => x.title), w: o.waiting_for_a_parent.map((x) => x.what) }; }, no = 'Ball for another child';
  assert.deepEqual(await see(), { h: [no], g: [no], c: [no], w: [no] });
  // Now it writes exactly the same words everywhere it can. Its own show as written, and nobody else's change.
  await tool(f, key, 'add_goal', { child: 'Maya', name: text, target: 5 }); await tool(f, key, 'add_chore', { title: text, children: ['Maya'], pays: 1, how_often: 'every week' }); await tool(f, key, 'add_money', { child: 'Maya', amount: 1, description: text }); await tool(f, key, 'add_money', { child: 'Maya', amount: 5, description: text });
  assert.deepEqual(await see(), { h: [text, no], g: [no, text], c: [no, text], w: [no, text] });
  // Undoing each, approving the request, and paying both chores keeps every record with whoever wrote it.
  for (const g of (await f.mom.state()).log.slice(0, 2).map((x) => x.grp)) await f.mom.act('undo', { grp: g }); await f.mom.act('approveRequest', { id: (await f.mom.state()).requests.find((x) => x.assistant).id });
  const [theirs, mine] = (await f.mom.state()).chores; await tool(f, key, 'mark_chore_done', { child: 'Maya', chore_id: theirs.id, version: (await tool(f, key, 'family_overview')).children[0].chores[0].version }); await f.mom.act('approveChore', { id: theirs.id }); await f.maya.act('finishChore', { id: mine.id }); await f.mom.act('approveChore', { id: mine.id });
  assert.deepEqual([...new Set((await see()).h)].sort(), [text, no, `Chore: ${text}`, `Chore: ${no}`, `Undo: ${text}`, `Undo: ${no}`].sort()); const paid = (await tool(f, key, 'money_history', { child: 'Maya', jar: 'Spend' })).newest_first.filter((x) => x.description.startsWith('Chore')).map((x) => x.description); assert.deepEqual(paid, [`Chore: ${text}`, `Chore: ${no}`]);
  // A chore keeps saying who added it after a parent renames it, but the new name is the parent's.
  const p = (await f.mom.state()).plans[1]; await f.mom.act('editChore', { ...p, title: 'Help Leo' }); assert.equal((await f.mom.state()).plans[1].assistant, 'T'); assert.ok(!JSON.stringify(await tool(f, key, 'family_overview')).includes('Help Leo'));
  // The version of a chore can't be used to check guesses at a title.
  const c = (await f.mom.state()).chores[0], v = (await tool(f, key, 'family_overview')).children[0].chores[0].version, seen = f.app.bank.turnsFor({ id: f.m, role: 'child' })[0].seen; assert.ok(c && v !== createHash('sha256').update(seen).digest('hex').slice(0, 12));
  await f.app.close();
});

test('jars that look the same to an assistant are never mixed up', async () => {
  const f = await family(); await f.mom.act('addChild', kid({ name: 'Ada', username: 'ada', password: '552817' })); for (const n of ["Leo's gift", "Ada's gift"]) await f.mom.act('addJar', { child: f.m, name: n, kind: 'save', color: 'teal' });
  await f.mom.act('editJar', { child: f.m, jar: 'save', name: 'College', color: 'blue' }); await f.mom.act('addJar', { child: f.m, name: 'Save', kind: 'save', color: 'red' });
  const key = (await f.mom.call('/api/assistants/key', { name: 'T', level: 'write', kids: [f.m], password: PW })).key, jars = (await tool(f, key, 'family_overview')).children[0].jars, real = (await f.mom.state()).kids[0].jars;
  assert.equal(jars.filter((j) => j.name === "another child's gift").length, 2); assert.match((await tool(f, key, 'add_goal', { child: 'Maya', name: 'x', target: 5, jar: "another child's gift" })).error, /More than one jar.*id:jar5/); assert.equal((await f.mom.state()).goals.length, 0);
  for (const [i, j] of jars.entries()) assert.equal(j.id, `id:${real[i].key}`); const second = jars.filter((j) => j.name === "another child's gift")[1]; await tool(f, key, 'add_goal', { child: 'Maya', name: 'Ball', target: 5, jar: second.id }); assert.equal((await f.mom.state()).goals[0].jar, second.id.slice(3)); assert.equal(real.find((j) => j.key === second.id.slice(3)).name, "Ada's gift");
  // "Save" means the jar called Save now, not the one that used to be.
  await tool(f, key, 'add_goal', { child: 'Maya', name: 'Bike', target: 5, jar: 'Save' }); assert.equal(real.find((j) => j.key === 'save').name, 'College'); assert.notEqual((await f.mom.state()).goals[1].jar, 'save');
  await f.app.close();
});

test('two accounts with the same company each have their own daily limit', async () => {
  const f = await family(); await f.mom.act('add', { child: f.m, amount: 9000, jar: 'spend' }); const w = { level: 'write', free: 1000, kids: [f.m] }, buy = (x, amount) => tool(f, x.t.access_token, 'record_spending', { child: 'Maya', amount, description: 'x' });
  const one = await connected(f, { ...w, name: 'Mine' }); assert.equal((await buy(one, 10)).recorded, true); const two = await connected(f, { ...w, name: 'Theirs' }); assert.equal((await buy(two, 10)).recorded, true); assert.equal((await buy(one, 1)).waiting, true); assert.equal((await buy(two, 1)).waiting, true);
  await f.app.close();
});

test('two keys never share a name, and reconnecting works even with every place taken', async () => {
  const f = await family(), make = (name, who = f.mom, password = PW) => who.call('/api/assistants/key', { name, level: 'read', kids: [f.m], password });
  assert.equal((await make('Tool')).status, 200); assert.equal((await make(' tool ')).status, 409); assert.equal((await make('Other')).status, 200);
  const id = (await f.mom.state()).assistants.list.find((x) => x.name === 'Other').id, rename = (name) => f.mom.call('/api/assistants/change', { id, name, level: 'read', kids: [f.m], password: PW }); assert.equal((await rename('TOOL')).status, 409); assert.equal((await rename('other')).status, 200);
  await connected(f); for (let i = 0; i < 17; i++) assert.equal((await make('k' + i)).status, 200); assert.equal((await make('one more')).status, 409);
  assert.equal((await connected(f)).t.status, 200); assert.equal((await f.mom.state()).assistants.list.length, 20); await f.app.close();
});

test('goals and chores an assistant adds carry its name through to the payment', async () => {
  const f = await family(), key = (await f.mom.call('/api/assistants/key', { name: 'Helper', level: 'write', kids: [f.m], password: PW })).key;
  await tool(f, key, 'add_goal', { child: 'Maya', name: 'Skates', target: 60 }); await tool(f, key, 'add_chore', { title: 'Shovel', children: ['Maya'], pays: 5, how_often: 'once' });
  let s = await f.mom.state(); assert.equal(s.goals[0].assistant, 'Helper'); assert.equal(s.chores[0].added, 'Helper'); await f.maya.act('finishChore', { id: s.chores[0].id }); await f.mom.act('approveChore', { id: s.chores[0].id }); s = await f.mom.state(); assert.equal(s.log[0].assistant, 'Helper');
  await f.app.close();
});

test('a restored backup or daily copy has no assistant still connected', async () => {
  const f = await family(), key = (await f.mom.call('/api/assistants/key', { name: 'T', level: 'read', kids: [f.m], password: PW })).key; const w = (await f.mom.call('/api/assistants/key', { name: 'W', level: 'write', kids: [f.m], password: PW })).key; await tool(f, w, 'add_money', { child: 'Maya', amount: 500, description: 'x' }); await connected(f);
  const file = Buffer.from(await (await (await files(f, 'pat', PW))('/api/backup', { password: PW })).arrayBuffer()); assert.equal((await talk(f, key, 'ping')).status, 200);
  f.c.now = new Date('2026-12-23T00:01:00'); f.app.tick(); const daily = readFileSync(join(f.dir, 'snapshots', 'dimbledime-2026-12-23.db')); await f.app.close();
  for (const copy of [file, daily]) { const dir = mkdtempSync(join(tmpdir(), 'jar-')); writeFileSync(join(dir, 'dimbledime.db'), copy); const t = await boot(dir);
  assert.equal((await fetch(t.base + '/mcp', { headers: { authorization: `Bearer ${key}` } })).status, 404); assert.equal(t.app.db.prepare('SELECT COUNT(*) n FROM assistant_tokens').get().n, 0); assert.equal(t.app.db.prepare("SELECT COUNT(*) n FROM requests WHERE status = 'waiting'").get().n, 0); await t.app.close(); }
});

test('a parent can post a note that everyone sees for a day', async () => {
  const f = await family(), seen = async (p) => (await p.state()).notice, post = (text, who = f.mom) => who.act('setNotice', { text });
  assert.equal(await seen(f.maya), null); assert.equal((await post('hi', f.maya)).status, 403); assert.equal((await f.maya.act('clearNotice', {})).status, 403); assert.equal((await post('  ')).status, 400); assert.equal((await post('x'.repeat(141))).status, 400);
  await post('Updating at 8 PM'); for (const p of [f.mom, f.maya]) assert.deepEqual(await seen(p), { text: 'Updating at 8 PM', by: 'Pat' });
  await post('007'); assert.equal((await seen(f.maya)).text, '007'); await f.mom.act('clearNotice', {}); assert.equal(await seen(f.maya), null);
  await post('<b>8</b>'); f.c.now = new Date('2026-12-23T11:59:00'); assert.equal((await seen(f.maya)).text, '<b>8</b>'); f.c.now = new Date('2026-12-23T12:00:00'); assert.equal(await seen(f.maya), null);
  assert.equal((await fetch(f.base + '/api/state').then((r) => r.json())).notice, undefined); // nobody signed out sees it
  await f.app.close();
});

test('checking for new chores uses no numbers and writes nothing when there are none', async () => {
  const f = await family(), db = f.app.db; for (const every of ['week', 'month', 'need', 'once']) await f.mom.act('addChore', { title: every, every, pay: 100, kids: [f.m] }); await f.mom.act('addChore', { title: 'days', every: 'days', days: 127, pay: 100, kids: [f.m] });
  const now = () => [db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'turns'").get().seq, db.prepare('SELECT total_changes() AS n').get().n].join(), was = now(); for (let i = 0; i < 50; i++) assert.equal(f.app.bank.catchUp(), false || 0); assert.equal(now(), was);
  const top = db.prepare('SELECT MAX(id) n FROM turns').get().n; await f.mom.act('addChore', { title: 'next', every: 'once', pay: 100, kids: [f.m] }); assert.equal(db.prepare('SELECT MAX(id) n FROM turns').get().n, top + 1);
  await f.app.close();
});

test('each jar has its own interest, and only a parent sets it', async () => {
  const f = await family(), S = async (who = f.mom) => (await who.state()).kids[0], rates = async (who) => Object.fromEntries((await S(who)).jars.map((j) => [j.name, j.rate]));
  const edit = async (o) => { const k = await S(); return (await f.mom.act('editChild', { child: f.m, seen: k.seen, name: k.name, allowance: 0, weekday: 6, monthly: false, split: k.split, ...o })).status; };
  // A new savings jar starts with what Save earns. The rest start with none.
  for (const [who, name, kind] of [[f.maya, 'Camp', 'save'], [f.mom, 'Clothes', 'spend'], [f.maya, 'Mowing', 'hustle']]) assert.equal((await who.act('addJar', { child: f.m, name, kind, color: 'green' })).status, 200);
  assert.deepEqual(await rates(f.maya), { Spend: 0, Save: 2, Give: 0, Camp: 2, Clothes: 0, Mowing: 0 });
  const key = Object.fromEntries((await S()).jars.map((j) => [j.name, j.key])), jar = async (who, name, rate) => who.act('editJar', { child: f.m, jar: key[name], name, color: 'green', rate, seen: { name, color: (await S()).jars.find((j) => j.name === name).color, rate: (await rates())[name] } });
  // Children can't set it, whatever they send, and nothing else about the jar changes when they try.
  assert.equal((await jar(f.maya, 'Camp', 50)).status, 403); assert.equal((await f.maya.act('addJar', { child: f.m, name: 'Rich', kind: 'save', color: 'green', rate: 100 })).status, 403); assert.equal((await f.maya.act('editChild', { child: f.m, rates: { save: 100 } })).status, 403);
  assert.equal((await f.maya.act('editJar', { child: f.m, jar: key.Camp, name: 'Camp', color: 'blue' })).status, 200); assert.equal((await rates()).Camp, 2);
  for (const bad of [-1, 101, '5', null]) { assert.equal((await jar(f.mom, 'Camp', bad)).status, 400, String(bad)); assert.equal(await edit({ rates: { save: 9, [key.Camp]: bad } }), 400, String(bad)); }
  assert.equal(await edit({ rates: { nope: 1 } }), 400); assert.equal(await edit({ rates: 5 }), 400); assert.equal((await rates()).Save, 2); // all or nothing
  // Jars that aren't mentioned keep theirs.
  assert.equal(await edit({}), 200); assert.equal(await edit({ rates: { save: 5, spend: 0.5 } }), 200); assert.equal((await jar(f.mom, 'Camp', 1)).status, 200); assert.equal((await jar(f.mom, 'Mowing', 10)).status, 200);
  assert.deepEqual(await rates(), { Spend: 0.5, Save: 5, Give: 0, Camp: 1, Clothes: 0, Mowing: 10 });
  const old = await S(); await jar(f.mom, 'Camp', 1.5); assert.equal((await f.mom.act('editChild', { child: f.m, seen: old.seen, name: 'Maya', allowance: 0, weekday: 6, monthly: false, split: old.split, rates: { [key.Camp]: 1 } })).status, 409); // another parent changed it
  // The jar's own form can't undo another parent's change either, or leave out what it started from.
  const form = { child: f.m, jar: key.Camp, name: 'Camp', color: 'green' }, seen = { name: 'Camp', color: 'green', rate: 1.5 };
  assert.equal((await f.mom.act('editJar', { ...form, rate: 5, seen })).status, 200); assert.equal((await f.mom.act('editJar', { ...form, rate: 3, seen })).status, 409); assert.equal((await f.mom.act('editJar', { ...form, name: 'Trip', seen })).status, 409); for (const o of [{ rate: 3 }, { name: 'Trip' }, {}]) assert.equal((await f.mom.act('editJar', { ...form, ...o, seen: undefined })).status, 409);
  for (const s of [undefined, seen]) assert.equal((await f.mom.act('closeJar', { child: f.m, jar: key.Camp, seen: s })).status, 409);
  assert.ok(key.Camp in (await S()).bal); assert.equal((await S()).jars.find((j) => j.key === key.Camp).name, 'Camp');
  assert.equal((await rates()).Camp, 5); assert.equal((await jar(f.mom, 'Camp', 1.5)).status, 200);
  // Forms left open from before the update are refused, not saved without their interest.
  const { rates: gone, ...before } = kid({ name: 'Ben', username: 'ben', rate: 3 }); assert.equal((await f.mom.act('addChild', before)).status, 409); assert.equal(await edit({ rate: 3 }), 409);
  for (const j of ['spend', 'save', 'give', key.Camp, key.Clothes, key.Mowing]) await f.mom.act('add', { child: f.m, amount: 10000, jar: j });
  const was = (await S()).bal; at(f, '2027-01-01T00:01:00'); f.app.tick(); f.app.tick(); const now = (await S()).bal;
  assert.deepEqual(Object.fromEntries(Object.entries(key).map(([n, k]) => [n, now[k] - was[k]])), { Spend: 50, Save: was.save * 0.05, Give: 0, Camp: 150, Clothes: 0, Mowing: 1000 });
  const h = (await S()).jars.find((j) => j.name === 'Mowing'); assert.deepEqual([h.came, h.went], [10000, 0]); // interest isn't what the side hustle made
  await f.app.close();
});

test('upgrading keeps what every jar earned', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bank-')), file = join(dir, 'bank.db'), old = openDb(file, 7);
  old.exec(`INSERT INTO users (id, name, username, role, pass) VALUES (1,'Pat','pat','parent','x'),(2,'Maya','maya','child','x'),(3,'Leo','leo','child','x');
    INSERT INTO plans (child, allowance, weekday, rate, next_allowance, next_interest) VALUES (2,500,6,1.25,'2027-01-02','2027-01-01'),(3,0,6,0,'2027-01-02','2027-01-01');
    INSERT INTO jars (child, key, name, color, kind, pct) VALUES (2,'spend','Spend','orange','spend',50),(2,'save','Save','blue','save',50),(2,'give','Give','pink','give',0),(2,'jar4','Camp','green','save',0),(2,'jar5','Clothes','green','spend',0),(3,'save','Save','blue','save',100)`);
  old.close(); const db = openDb(file);
  assert.deepEqual(db.prepare('SELECT child, key, rate FROM jars ORDER BY rowid').all().map((r) => [r.child, r.key, r.rate]), [[2, 'spend', 0], [2, 'save', 1.25], [2, 'give', 0], [2, 'jar4', 1.25], [2, 'jar5', 0], [3, 'save', 0]]);
  assert.deepEqual({ ...db.prepare('SELECT allowance, weekday, next_allowance, next_interest FROM plans WHERE child = 2').get() }, { allowance: 500, weekday: 6, next_allowance: '2027-01-02', next_interest: '2027-01-01' });
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); db.close(); rmSync(dir, { recursive: true, force: true });
});

test('everything the app sends is marked as its own', async () => {
  const f = await family(), cookie = await (async () => { const r = await fetch(f.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'pat', password: PW }) }); assert.equal(r.headers.get('x-dimbledime'), '1'); return r.headers.get('set-cookie').split(';')[0]; })();
  const post = (path, body) => fetch(f.base + path, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body });
  for (const r of [await fetch(f.base + '/api/state'), await fetch(f.base + '/api/history', { headers: { cookie } }), await fetch(f.base + '/api/nope'), await post('/api/act', '{}'), await post('/api/act', 'not json'), await post('/api/backup', JSON.stringify({ password: PW })), await post('/api/backup', JSON.stringify({ password: 'wrong' })), await fetch(f.base + '/oauth/authorize')]) { assert.equal(r.headers.get('x-dimbledime'), '1', r.url + ' ' + r.status); await r.arrayBuffer(); }
  await f.app.close();
});

test('a jar with a goal stays open, so a goal just added is never lost', async () => {
  const f = await family(); await f.mom.act('addJar', { child: f.m, name: 'Camp', kind: 'save', color: 'green' }); const k = async () => (await f.mom.state()).kids[0], key = (await k()).jars.at(-1).key, goals = async () => (await f.mom.state()).goals.filter((g) => g.child === f.m);
  const seen = { name: 'Camp', color: 'green', rate: 2 }; assert.equal((await f.maya.act('addGoal', { child: f.m, jar: key, name: 'Tent', target: 5000 })).status, 200);
  assert.equal((await f.mom.act('closeJar', { child: f.m, jar: key, seen })).status, 409); assert.equal((await goals()).length, 1); assert.ok((await k()).jars.some((j) => j.key === key));
  assert.equal((await f.maya.act('removeGoal', { id: (await goals())[0].id })).status, 200); assert.equal((await f.mom.act('closeJar', { child: f.m, jar: key, seen })).status, 200);
  await f.app.close();
});

// Runs the page's own call() against made-up answers.
test('the page accepts only real answers from the app', async () => {
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), code = src.slice(src.indexOf('// Server'), src.indexOf('// At most one automatic reload')), els = {}, $ = (i) => (els[i] ??= {}); let answer, asked;
  const call = new Function('$', 'S', 'fetch', 'load', 'typing', 'I', 'mayReload', 'location', 'people', code + '; return call;')($, {}, async (path, o) => { asked = o; return answer(path, o); }, () => {}, () => false, null, () => false, {}, 0);
  const r = (status, body, h = {}) => () => new Response(body, { status, headers: h }), own = { 'x-dimbledime': '1', 'content-type': 'application/json' }, attached = { ...own, 'content-disposition': 'attachment; filename="a.db"' };
  const save = (a) => { answer = a; return call('/api/act', { action: 'x' }); }, file = (a) => { answer = a; return call('/api/backup', {}, true); }, lost = /may not have been saved/;
  // Real ones.
  assert.deepEqual(await save(r(200, '{"ok":true}', own)), { ok: true }); assert.equal($('off').hidden, true); assert.equal(asked.redirect, 'error'); assert.equal(asked.method, 'POST');
  assert.equal((await file(r(200, 'data', attached))).name, 'a.db'); await assert.rejects(save(r(409, '{"error":"Changed"}', own)), /Changed/); await assert.rejects(file(r(403, '{"error":"Wrong password"}', own)), /Wrong password/); await assert.rejects(save(r(503, '{"error":"Busy"}', own)), /Busy/);
  // From something in front of the app, or the wrong kind of answer.
  for (const [s, b, h] of [[200, '{}'], [200, '{"ok":true}', { 'content-type': 'application/json' }], [200, '<h1>Maintenance</h1>', { 'content-type': 'text/html' }], [502, '{"error":"x"}'], [503, 'x'], [200, 'data', { 'content-disposition': attached['content-disposition'] }]]) for (const go of [save, file]) { await assert.rejects(go(r(s, b, h)), lost, `${s} ${b}`); assert.equal($('off').hidden, false); assert.match($('off').textContent, s > 500 ? /being updated or is off/ : /Can't reach/); }
  await assert.rejects(save(r(200, '{"ok":tr', own)), lost); await assert.rejects(save(r(200, 'data', attached)), lost); await assert.rejects(file(r(200, '{"ok":true}', own)), lost);
  for (const go of [save, file]) { await assert.rejects(go(r(503, 'data', attached))); await assert.rejects(go(r(503, '{"error":"Busy"}', attached)), /Busy/); await assert.rejects(go(() => { throw new TypeError('redirect'); }), lost); }
  // Cloudflare Access wants a new sign-in.
  await assert.rejects(save((path) => { if (path === '/health') return { type: 'opaqueredirect' }; throw new TypeError('redirect'); }), /sign-in expired/);
});

// Runs the page's own load() with one person after another signed in, as when another tab changes who it is.
test('the page drops everything the last person had open when someone else signs in', async () => {
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), part = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
  const els = {}, $ = (i) => (els[i] ??= { open: false, close() { this.open = false; } }); let now, drawn, tab;
  const page = new Function('$', 'call', 'draw', 'BroadcastChannel', `let S = null, J = null, I = null, only = 0, limit = 60, tab = 'home', submit = null, live = null; const unfolded = new Set(), newer = () => {}, listen = () => {}, fetchJar = async () => {};
    ${part('// Drop everything the last person had open', '// The server was updated while')}
    ${part('async function readFiles', 'function sortImport')} const parseCsv = (t) => t, readTable = () => ({ head: [], map: {}, body: [] }), sortImport = () => {};
    return { load, gone, readFiles, pick: () => { I = { step: 'pick' }; }, who: () => S?.me?.id, use: () => { J = { c: 1 }; I = {}; only = 2; limit = 260; tab = 'log'; submit = () => {}; unfolded.add('ai'); }, left: () => ({ J, I, only, limit, tab, submit, open: unfolded.size }) };`)($, () => now(), () => { drawn = true; }, class { constructor() { tab = this; } });
  const pat = { me: { id: 1, role: 'parent' } }, maya = { me: { id: 2, role: 'child' } }, fresh = { J: null, I: null, only: 0, limit: 60, tab: 'home', submit: null, open: 0 };
  const show = () => { page.use(); $('dlg').open = true; $('dt').textContent = 'Jeans'; $('fields').innerHTML = $('main').innerHTML = 'Leo, $18.99'; $('toast').textContent = 'Approved'; $('err').textContent = ''; };
  const kept = () => [$('dlg').open, $('dt').textContent, $('fields').innerHTML, $('main').innerHTML, $('toast').textContent];
  const as = (v) => { now = async () => v; }; as(pat); await page.load(); show(); await page.load(); assert.equal($('dlg').open, true); assert.equal(page.left().tab, 'log'); // the same person keeps their place
  for (const next of [maya, pat, { setup: false }, maya]) { as(next); drawn = false; await page.load(); assert.deepEqual(kept(), [false, '', '', '', '']); assert.deepEqual(page.left(), fresh); assert.ok(drawn); show(); }
  // Another tab changed the account, and the server can't be reached. Nothing of the last person's shows while waiting, or after.
  as(pat); await page.load(); show(); $('nav').innerHTML = 'Home'; $('hero').innerHTML = 'You owe the kids $40.00'; now = async () => { throw new Error("Can't reach it"); };
  tab.onmessage(); for (let i = 0; i < 3; i++) { assert.deepEqual(kept(), [false, '', '', '', '']); assert.deepEqual([$('nav').innerHTML, $('hero').innerHTML, page.who()], ['', '<h1>Dimbledime</h1>', undefined]); await page.load(); }
  // An answer for the last person that was already on its way is ignored.
  let late; now = () => new Promise((f) => { late = f; }); const waiting = page.load(); page.gone(); late(pat); await waiting; assert.equal(page.who(), undefined);
  // A file the last person picked finishes loading after someone else signed in, or after they closed the import.
  for (const leave of [async () => { as(maya); await page.load(); }, async () => page.pick()]) {
    as(pat); await page.load(); page.pick(); let done; const reading = page.readFiles([{ name: 'a.csv', size: 9, text: () => new Promise((f) => { done = f; }) }]); await leave(); const before = page.left().I; done('Leo,18.99'); assert.equal(await reading, false); assert.equal(page.left().I, before);
  }
  as(pat); await page.load(); page.pick(); assert.equal(await page.readFiles([{ name: 'a.csv', size: 9, text: async () => 'x' }]), true); assert.equal(page.left().I.step, 'match');
});

test('work one person started is never done or answered as the next', async () => {
  const f = await family(), cookie = async (username, password) => (await fetch(f.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) })).headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const pat = await cookie('pat', PW), id = (await f.mom.state()).me.id, go = (path, as, body) => fetch(f.base + path, { method: body ? 'POST' : 'GET', headers: { cookie: pat, 'content-type': 'application/json', ...(as && { 'x-dimbledime-user': String(as) }) }, body: body && JSON.stringify(body) });
  const add = { action: 'add', args: { child: f.m, amount: 100, jar: 'save' } }, had = (await f.mom.state()).kids[0].bal.save;
  for (const [path, body] of [['/api/act', add], ['/api/history'], [`/api/jar?child=${f.m}&jar=save`], ['/api/backup', { password: PW }], ['/api/password', { current: PW, password: 'another long one' }], ['/api/assistants/open', {}], ['/api/logout', {}]]) assert.equal((await go(path, f.m, body)).status, 412, path);
  assert.equal((await f.mom.state()).kids[0].bal.save, had); assert.equal((await go('/api/state', f.m)).status, 200); // who it is now can always be asked
  for (const as of [id, undefined]) assert.equal((await go('/api/act', as, add)).status, 200); assert.equal((await f.mom.state()).kids[0].bal.save, had + 200); assert.equal((await go('/api/history', id)).status, 200);
  await f.app.close();

  // The page's side: its own call(), act() and Approve all, when the person changes while an answer is on its way.
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), part = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert.ok(i >= 0 && j > i, a); return src.slice(i, j); };
  const els = {}, $ = (i) => (els[i] ??= {}), sent = []; let reply, run;
  const page = new Function('$', 'fetch', 'open', 'said', `let people = 0, S = { me: { id: 1 }, chores: [1, 2, 3].map((id) => ({ id, status: 'waiting', seen: 's', title: 't', child: 9, pay: 50 })) }; const say = (m) => said.push(m), load = async () => true, gone = () => { people++; S = null; }, kid = () => ({ name: 'Leo' }), esc = String, usd = String, money = () => '';
    ${part('// Server', '// At most one automatic reload')} ${part('const act = async', 'function say(')} const A = { ${part('  okall() {', '  async older()')} };
    return { call, act, A, next: (id) => { people++; S = { me: { id }, chores: [] }; }, people: () => people };`);
  const said = [], p = page($, async (path, o) => { sent.push([path, o.headers['X-Dimbledime-User']]); return reply(); }, (t, h, ok, fn) => { run = fn; }, said), ok = () => new Response('{"ok":true}', { headers: { 'x-dimbledime': '1', 'content-type': 'application/json' } });
  p.A.okall(); reply = () => { p.next(2); return ok(); }; await assert.rejects(run()); assert.deepEqual(sent, [['/api/act', 1]]); assert.deepEqual(said, []); // stopped after the one on its way
  await assert.rejects(p.act('add', {}, 'Money added')); assert.deepEqual(said, []);
  reply = () => { p.next(3); return new Response('date,note', { headers: { 'x-dimbledime': '1', 'content-disposition': 'attachment; filename="a.csv"' } }); }; await assert.rejects(p.call('/api/history', undefined, true)); // not saved
  reply = ok; sent.length = 0; await p.act('add', {}, 'Money added'); assert.deepEqual([sent, said], [[['/api/act', 3]], ['Money added']]);
  reply = () => new Response('{"error":"Someone else"}', { status: 412, headers: { 'x-dimbledime': '1' } }); const was = p.people(); await assert.rejects(p.call('/api/act', {})); assert.equal(p.people(), was + 1); // the server noticed first
});

test("What's new covers every version, newest first", async () => {
  const { NEWS } = await import('../public/news.js'), read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8'), log = [...read('CHANGELOG.md').matchAll(/^## (\S+) \((\d{4}-\d\d-\d\d)\)/gm)].map((m) => [m[1], m[2]]);
  assert.equal(NEWS[0].v, JSON.parse(read('package.json')).version); assert.equal(log[0][0], NEWS[0].v); // a new version can't ship without its line
  const at = NEWS.map((n) => log.findIndex(([v, d]) => v === n.v && d === n.day)); assert.ok(!at.includes(-1)); assert.deepEqual(at, [...at].sort((a, b) => a - b));
  for (const n of NEWS) { assert.ok(n.title && n.title.length <= 30, n.v); const is = [...(n.all ?? []), ...(n.parents ?? [])]; assert.ok(is.length && is.every((t) => t.length <= 100), n.v); }
});
