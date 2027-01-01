import { createServer } from 'node:http';
import { readFileSync, readdirSync, mkdirSync, renameSync, rmSync, existsSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { openDb, cleanCopy, cleanOldCopy, tx } from './db.js';
import { Bank, Problem, SETS_PASSWORD, plus } from './bank.js';
import { historyCsv, backupCopy } from './export.js';
import { Assistants, OAuthError, describe, mcp } from './assistants.js';
import { hashPassword, checkPassword, newSession, newToken, endSession, endAllSessions, sessionUser, endAssistants, clearGuard, addressOf, Guard, Gate, Rate } from './auth.js';

const VERSION = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8')).version;
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const HEADERS = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  'X-Dimbledime': '1', // how the app's pages know an answer is ours, and not from a proxy in front of us
};

function loadFiles(dir = PUBLIC, base = '/') {
  const m = new Map();
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    if (f.isDirectory()) for (const [k, v] of loadFiles(join(dir, f.name), base + f.name + '/')) m.set(k, v);
    else { const body = readFileSync(join(dir, f.name)); m.set(base + f.name, { body, type: TYPES[extname(f.name)] || 'application/octet-stream', tag: `"${createHash('sha256').update(body).digest('hex').slice(0, 16)}"` }); }
  }
  return m;
}

// Gives each file an address that changes with its contents, such as /app.js?v=1a2b3c. Browsers and proxies may keep
// files for hours whatever we ask, so this is what makes an update show up. Files that mention others go last.
function stamp(files) {
  const tag = (b) => createHash('sha256').update(b).digest('hex').slice(0, 16);
  for (const name of ['/import.js', '/choices.js', '/style.css', '/app.js', '/connect.js', '/manifest.webmanifest', '/index.html', '/connect.html']) {
    const f = files.get(name);
    const text = f.body.toString().replace('content="__VERSION__"', `content="${VERSION}"`).replace(/(["'(])(\.?)(\/[\w./-]+\.(?:js|css|png|webmanifest|woff2))(?=["')])/g, (all, q, dot, path) => (files.has(path) && path !== '/sw.js' ? `${q}${dot}${path}?v=${files.get(path).tag.slice(1, 11)}` : all));
    f.body = Buffer.from(text); f.tag = `"${tag(f.body)}"`;
  }
  return files;
}

export function createApp({ dataDir, clock, log = console.log, publicUrl = '', setupCode: ownCode = '', addressHeader = '' }) {
  addressHeader = addressHeader.trim(); // a stray space must not skip the check below
  const site = publicUrl ? new URL(publicUrl) : null;
  if (addressHeader.toLowerCase() === 'cf-connecting-ip' && site?.protocol !== 'https:') throw new Error('With CLIENT_IP_HEADER=CF-Connecting-IP, set PUBLIC_URL to your https:// address.');
  if (ownCode && ownCode.length < 10) throw new Error('SETUP_CODE needs at least 10 characters.');
  mkdirSync(dataDir, { recursive: true });
  try { mkdirSync(join(dataDir, 'snapshots'), { recursive: true }); } catch (e) { log("Couldn't make the folder for daily copies:", e.message); } // parents are warned in the app
  const db = openDb(join(dataDir, 'dimbledime.db'));
  const bank = new Bank(db, clock), guard = new Guard(db, () => bank.clock().getTime()), gate = new Gate(), strangersGate = new Gate(1, 10), setupRate = new Rate(10, 15 * 60_000), pwRates = new Map(), files = stamp(loadFiles()), streams = new Set();
  const helpers = new Assistants(db, bank, log);
  const empty = () => !db.prepare('SELECT 1 FROM users LIMIT 1').get();
  // Whoever can read the server's log proves they own it, so nobody else on the network can claim a new install.
  const setupCode = empty() ? ownCode || randomBytes(5).toString('hex') : null;
  if (setupCode) log(ownCode ? 'Waiting for setup. Use the SETUP_CODE you configured.' : `\n  First-time setup code: ${setupCode}\n`);

  // A page that was closed abruptly can still be on the list for a moment.
  const tell = (text) => { for (const s of streams) if (!s.res.writableEnded && !s.res.destroyed) s.res.write(text); };
  const changed = () => tell('data: changed\n\n');
  const dropStreams = () => { for (const s of streams) if (!sessionUser(db, s.token)) s.res.end(); };

  function snapshot() {
    const dir = join(dataDir, 'snapshots'), name = `dimbledime-${bank.today()}.db`;
    if (existsSync(join(dir, name))) return;
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, 'partial.tmp');
    cleanCopy(db, tmp);
    renameSync(tmp, join(dir, name));
    for (const old of readdirSync(dir).filter((f) => /^dimbledime-.*\.db$/.test(f)).sort().slice(0, -7)) rmSync(join(dir, old));
  }
  function cleanOldCopies() {
    let found = []; const dir = join(dataDir, 'snapshots'); try { found = readdirSync(dir); } catch { return; }
    for (const f of found.filter((x) => /^(dimbledime|before-upgrade)-.*\.db$/.test(x))) try { if (cleanOldCopy(join(dir, f))) log(`Took old sign-ins out of ${f}.`); } catch (e) { log(`Couldn't clean ${f}:`, e.message); }
  }
  // For parents: the newest daily copy, whether it's overdue, and when a parent last downloaded a backup.
  function copies() {
    const today = bank.today(); let found = [];
    try { found = readdirSync(join(dataDir, 'snapshots')); } catch (e) { log("Couldn't look at the daily copies:", e.message); } // the warning matters most when this fails
    const last = found.map((f) => /^dimbledime-(\d{4}-\d\d-\d\d)\.db$/.exec(f)?.[1]).filter((d) => d && d <= today).sort().at(-1) ?? null;
    const n = db.prepare("SELECT value FROM settings WHERE key = 'last_download'").get()?.value;
    return { last, late: !last || last < plus(today, -1), saved: n ? String(n).replace(/(\d{4})(\d\d)(\d\d)/, '$1-$2-$3') : null };
  }
  function tick() {
    try { if (bank.catchUp()) changed(); } catch (e) { log('Scheduled payments failed:', e); }
    try { snapshot(); } catch (e) { log('Snapshot failed:', e.message); }
  }

  const password = (v, kind) => {
    const min = kind === 'parent' ? 10 : 6;
    if (typeof v !== 'string' || v.length < min || v.length > 200) throw new Problem(kind === 'parent' ? 'Parent passwords need at least 10 characters.' : "A child's PIN or password needs at least 6 characters.");
    if (/^(.+?)\1+$/.test(v) || '01234567890'.includes(v) || '09876543210'.includes(v)) throw new Problem("That one is too easy to guess. Avoid repeating patterns and counting digits.");
    return v;
  };
  // Browsers accept a __Host- cookie only from this exact site over https, so a neighbouring subdomain can't plant one.
  const cookieName = (req, name) => (secure(req) ? '__Host-' : '') + name;
  const cookie = (req, name = 'dimbledime') => new RegExp(`(?:^|;\\s*)${cookieName(req, name)}=([\\w-]+)`).exec(req.headers.cookie || '')?.[1];
  // With PUBLIC_URL=https://... cookies are always Secure. Otherwise the proxy's header decides. Its first value is what
  // the visitor used, and a visitor who makes one up only changes their own cookie.
  const secure = (req) => (site ? site.protocol === 'https:' : String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https');
  const setCookie = (req, res, v, age, name = 'dimbledime') => res.appendHeader('Set-Cookie', `${cookieName(req, name)}=${v}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure(req) ? '; Secure' : ''}`);
  const send = (res, status, data) => { res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
  const baseOf = (req) => site?.origin ?? `${secure(req) ? 'https' : 'http'}://${req.headers.host}`;
  const sendFile = (res, name, type, data) => { const b = Buffer.from(data); res.writeHead(200, { ...HEADERS, 'Content-Type': type, 'Content-Length': b.length, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' }); res.end(b); };
  async function read(req, max = 16384) {
    const parts = []; let n = 0;
    for await (const c of req) { if ((n += c.length) > max) throw new Problem('Too much data.', 413); parts.push(c); }
    return Buffer.concat(parts).toString();
  }
  async function body(req, max = 16384) {
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) throw new Problem('Send JSON.', 415);
    const o = req.headers.origin;
    if (o) { let h; try { h = new URL(o).host; } catch {} if (!h || (h !== req.headers.host && h !== site?.host)) throw new Problem('Request came from another site.', 403); }
    const text = await read(req, max);
    let v; try { v = JSON.parse(text); } catch { throw new Problem('Send JSON.'); }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Problem('Send JSON.');
    return v;
  }
  const locked = (m) => { if (m) throw new Problem(`Too many tries. Wait ${m > 90 ? `about ${Math.round(m / 60)} hours` : `${m} minute${m > 1 ? 's' : ''}`} and try again.`, 429); };
  // Unknown browsers wait in their own line, so a flood of them can't hold up everyone else.
  const busy = () => { throw new Problem('The server is busy. Try again in a moment.', 503); };
  const slow = async (fn, g = gate) => { const r = await g.run(fn); if (!r) busy(); return r.value; };
  // Someone already signed in types their password again. Both places that ask share one limit on tries.
  const ownTry = (me) => { if (!pwRates.has(me.id)) pwRates.set(me.id, new Rate(5, 15 * 60_000)); if (gate.full) busy(); locked(pwRates.get(me.id).ok() ? 0 : 15); };
  // Only wrong ones count, so connecting several assistants in a row isn't stopped.
  const checkOwn = async (me, pw) => { const right = await checkPassword(String(pw ?? '').slice(0, 200), db.prepare('SELECT pass FROM users WHERE id = ?').get(me.id).pass); if (right) pwRates.delete(me.id); return right; };
  // Starts a session and remembers this browser for this account. After a password change the browser
  // gets a new device cookie, so a copy of the old one is worthless.
  function signIn(req, res, user, trusted, fresh = false) {
    const s = newSession(db, user), old = cookie(req, 'dimbledime_device'), device = !fresh && old?.length === 43 ? old : newToken();
    guard.passed(user, device, trusted);
    setCookie(req, res, s.token, s.maxAge); setCookie(req, res, device, 365 * 86400, 'dimbledime_device');
  }

  async function api(req, res, url) {
    const token = cookie(req), me = sessionUser(db, token), route = `${req.method} ${url.pathname}`;
    if (route === 'GET /api/state') return send(res, 200, me ? { ...bank.state(me, url.searchParams.get('limit')), ...(me.role === 'parent' && { copies: copies(), assistants: { ...helpers.state(me), address: `${baseOf(req)}/mcp` } }), version: VERSION } : { setup: empty() });
    if (route === 'POST /api/setup') {
      const a = await body(req);
      if (!empty()) throw new Problem('This app is already set up.', 409);
      if (gate.full) busy();
      locked(setupRate.ok() ? 0 : 15);
      const give = createHash('sha256').update(String(a.code ?? '').trim()).digest(), want = createHash('sha256').update(setupCode).digest();
      if (!timingSafeEqual(give, want)) throw new Problem("That setup code isn't right. It's in the server's log.", 403);
      const chosen = password(a.password, 'parent'), pass = await slow(() => hashPassword(chosen));
      const id = tx(db, () => { if (!empty()) throw new Problem('This app is already set up.', 409); return bank.addUser('parent', a, pass); });
      signIn(req, res, id, false);
      return send(res, 200, { ok: true });
    }
    if (route === 'POST /api/login') {
      const a = await body(req), name = String(a.username ?? '').trim().slice(0, 40), pw = String(a.password ?? '').slice(0, 200);
      const u = db.prepare('SELECT id, pass FROM users WHERE username = ? AND active = 1').get(name);
      const device = cookie(req, 'dimbledime_device'), line = guard.knows(u?.id, device) ? gate : strangersGate;
      if (line.full) busy(); // before counting the try: no password gets checked, so it isn't a wrong one
      const { wait, trusted } = guard.take(u?.id, name.toLowerCase(), device, addressOf(req, addressHeader));
      locked(wait);
      if (!(await slow(() => checkPassword(pw, u?.pass), line))) throw new Problem("That username and password don't match.", 401);
      // The password may have been reset, or the account archived, while the hash was running.
      if (db.prepare('SELECT pass FROM users WHERE id = ? AND active = 1').get(u.id)?.pass !== u.pass) throw new Problem("That username and password don't match.", 401);
      signIn(req, res, u.id, trusted);
      return send(res, 200, { ok: true });
    }
    if (!me) throw new Problem('Please sign in.', 401);
    // The page says who it's showing. If another tab has signed someone else in since, what the first person
    // started must not be done, or answered, as the second.
    const as = req.headers['x-dimbledime-user'];
    if (as && as !== String(me.id)) throw new Problem('Someone else is signed in now. Nothing was changed.', 412);
    if (route === 'GET /api/events') {
      res.writeHead(200, { ...HEADERS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.write('data: hello\n\n');
      const s = { res, token, user: me.id }; streams.add(s);
      const theirs = [...streams].filter((x) => x.user === me.id); if (theirs.length > 10) theirs[0].res.end(); res.on('close', () => streams.delete(s));
      return;
    }
    if (route === 'POST /api/logout') { await body(req); endSession(db, token); dropStreams(); setCookie(req, res, '', 0); return send(res, 200, { ok: true }); }
    if (route === 'POST /api/password') {
      const a = await body(req), next = password(a.password, me.role);
      ownTry(me);
      // Both hashes in one turn, so a server that gets busy in between can't use up a try for nothing.
      const pass = await slow(async () => (await checkOwn(me, a.current)) && hashPassword(next));
      if (!pass) throw new Problem("Your current password isn't right.", 403);
      if (!sessionUser(db, token)) throw new Problem('Please sign in.', 401);
      tx(db, () => { db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(pass, me.id); endAllSessions(db, me.id); endAssistants(db, { user: me.id }); clearGuard(db, me.id); }); if (me.role === 'parent') helpers.close();
      signIn(req, res, me.id, false, true); dropStreams();
      return send(res, 200, { ok: true });
    }
    if (route === 'GET /api/jar') {
      bank.catchUp();
      const q = Object.fromEntries(url.searchParams);
      return send(res, 200, bank.jarLog(me, { ...q, child: Number(q.child) }));
    }
    if (route === 'GET /api/history') {
      bank.catchUp();
      return sendFile(res, `dimbledime-history-${bank.today()}.csv`, 'text/csv; charset=utf-8', historyCsv(db, me));
    }
    // The file holds the whole family's records and scrambled passwords, so being signed in isn't enough.
    if (route === 'POST /api/backup') {
      if (me.role !== 'parent') throw new Problem('Only a parent can do that.', 403);
      const a = await body(req);
      ownTry(me);
      if (!(await slow(() => checkOwn(me, a.password)))) throw new Problem("That password isn't right.", 403);
      if (!sessionUser(db, token)) throw new Problem('Please sign in.', 401);
      return sendFile(res, `dimbledime-${bank.today()}.db`, 'application/vnd.sqlite3', backupCopy(db));
    }
    // The page says so once it has the whole file, so a download that was cut off never counts.
    if (route === 'POST /api/backup/received') {
      if (me.role !== 'parent') throw new Problem('Only a parent can do that.', 403);
      await body(req);
      if (!sessionUser(db, token)) throw new Problem('Please sign in.', 401);
      db.prepare("INSERT INTO settings VALUES ('last_download', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(Number(bank.today().replaceAll('-', '')));
      changed();
      return send(res, 200, { ok: true });
    }
    // Connecting and changing AI assistants. Parents only, and anything that gives access asks for the password again.
    if (url.pathname.startsWith('/api/assistants/')) {
      if (me.role !== 'parent') throw new Problem('Only a parent can do that.', 403);
      if (route === 'GET /api/assistants/ask') { const x = helpers.asked(Object.fromEntries(url.searchParams), baseOf(req)); return send(res, 200, { name: x.name, known: x.known, here: x.here, app: x.app, site: x.site, kids: bank.state(me, 1).kids.map((k) => ({ id: k.id, name: k.name })), me: me.name }); }
      const a = await body(req), gives = ['key', 'approve', 'change'].includes(url.pathname.slice(16)); let out = {};
      if (gives) { ownTry(me); if (!(await slow(() => checkOwn(me, a.password)))) throw new Problem("That password isn't right.", 403); }
      if (!sessionUser(db, token)) throw new Problem('Please sign in.', 401);
      if (route === 'POST /api/assistants/open') helpers.open();
      else if (route === 'POST /api/assistants/close') helpers.close();
      else if (route === 'POST /api/assistants/key') out = { key: helpers.key(me, a) };
      else if (route === 'POST /api/assistants/change') helpers.change(a.id, a);
      else if (route === 'POST /api/assistants/end') helpers.end(a.id);
      else if (route === 'POST /api/assistants/approve') out = { to: helpers.approve(me, a.asked ?? {}, a, baseOf(req)) };
      else if (route === 'POST /api/assistants/refuse') out = { to: helpers.refused(a.asked ?? {}, baseOf(req)) };
      else throw new Problem('Not found.', 404);
      changed();
      return send(res, 200, { ok: true, ...out });
    }
    if (route === 'POST /api/import') {
      if (me.role !== 'parent') throw new Problem('Only a parent can do that.', 403);
      const a = await body(req, 5_000_000), still = sessionUser(db, token);
      if (!still) throw new Problem('Please sign in.', 401);
      bank.catchUp();
      const result = bank.importRows(still, a, a.dry !== false);
      if (a.dry === false) changed();
      return send(res, 200, { ok: true, ...result });
    }
    if (route === 'POST /api/act') {
      const { action, args = {} } = await body(req), kind = me.role === 'parent' && Object.hasOwn(SETS_PASSWORD, action) && SETS_PASSWORD[action];
      if (!args || typeof args !== 'object') throw new Problem('Send JSON.');
      const chosen = kind && !(kind === 'maybe' && !args.password) ? password(args.password, kind) : undefined, pass = chosen && await slow(() => hashPassword(chosen));
      // Reading the request and hashing take time. Someone archived or signed out meanwhile stops here,
      // and nothing below waits, so it can't change again before the action runs.
      const still = sessionUser(db, token);
      if (!still) throw new Problem('Please sign in.', 401);
      if (bank.catchUp()) changed(); // even if the action is then refused
      const result = bank.act(still, action, args, pass);
      dropStreams(); changed();
      return send(res, 200, { ok: true, ...result });
    }
    throw new Problem('Not found.', 404);
  }

  // The addresses AI assistants use. Until a parent connects one, they don't exist.
  async function assistant(req, res, url) {
    const base = baseOf(req), path = url.pathname.replace(/\/$/, ''), docs = describe(base), plain = (status, data, more = {}) => { res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...more }); res.end(req.method === 'HEAD' || data === undefined ? undefined : JSON.stringify(data)); };
    if (!helpers.inUse) throw new Problem('Not found.', 404);
    const get = req.method === 'GET' || req.method === 'HEAD';
    if (path === '/mcp') {
      if (!helpers.trusts(req.headers.origin, [base, `http://${req.headers.host}`])) return plain(403, { error: 'Request came from another site.' });
      const t = /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1] ?? req.headers['x-api-key'], bot = helpers.who(t);
      if (!bot) return plain(401, { error: 'Sign in first.' }, { 'WWW-Authenticate': `Bearer ${t ? 'error="invalid_token", ' : ''}resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="read"` });
      if (req.method !== 'POST') return plain(405, { error: 'Use POST.' }, { Allow: 'POST' });
      if (!helpers.allowed(bot.id)) return plain(429, { error: 'Too many calls. Wait a minute.' }, { 'Retry-After': '60' });
      if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return plain(415, { error: 'Send JSON.' });
      let m; const text = await read(req); try { m = JSON.parse(text); } catch { return plain(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Send JSON.' } }); }
      const still = helpers.who(t); if (!still) return plain(401, { error: 'Sign in first.' }); // it may have been disconnected while the message arrived
      if (bank.catchUp()) changed();
      const out = mcp(helpers, still, m, req.headers, VERSION, changed);
      return plain(out.status, out.body);
    }
    if (get && /^\/\.well-known\/oauth-protected-resource(\/mcp)?$/.test(path)) return plain(200, docs.resource);
    if (get && /^\/\.well-known\/oauth-authorization-server(\/mcp)?$/.test(path)) return plain(200, docs.server);
    if (get && path === '/oauth/authorize') { const f = files.get('/connect.html'); res.writeHead(200, { ...HEADERS, 'Content-Type': f.type, 'Cache-Control': 'no-store' }); return res.end(req.method === 'HEAD' ? undefined : f.body); }
    if (req.method === 'POST' && ['/oauth/register', '/oauth/token'].includes(path)) {
      try {
        const text = await read(req);
        if (path === '/oauth/register') { let a; try { a = JSON.parse(text); } catch {} if (!a || typeof a !== 'object') throw new OAuthError('invalid_client_metadata', 'Send JSON.'); return plain(201, helpers.register(a, addressOf(req, addressHeader))); }
        let basic; const h = /^Basic ([\w+/=]+)$/i.exec(req.headers.authorization || ''); if (h) { const s = Buffer.from(h[1], 'base64').toString(), i = s.indexOf(':'); if (i < 0) throw new OAuthError('invalid_client', 'The sign-in could not be read.', 401); try { basic = [decodeURIComponent(s.slice(0, i)), decodeURIComponent(s.slice(i + 1))]; } catch { throw new OAuthError('invalid_client', 'The sign-in could not be read.', 401); } }
        const out = helpers.exchange(Object.fromEntries(new URLSearchParams(text)), basic, base); changed(); return plain(200, out);
      } catch (e) { if (!(e instanceof OAuthError)) throw e; return plain(e.status, { error: e.code, error_description: e.message }); }
    }
    throw new Problem('Not found.', 404);
  }

  const server = createServer({ connectionsCheckingInterval: 5_000 }, async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      // Browsers send a tidy address. One that means something else once tidied, such as /mcp/../api, could slip past a
      // proxy that lets a few addresses through without its sign-in.
      if (req.url.split('?')[0] !== url.pathname) throw new Problem('Not found.', 404);
      if (url.pathname === '/health') { db.prepare('SELECT 1').get(); return send(res, 200, { ok: true }); }
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (/^\/(mcp|oauth|\.well-known)(\/|$)/.test(url.pathname)) return await assistant(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Problem('Not found.', 404);
      const f = files.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!f) throw new Problem('Not found.', 404);
      const h = { ...HEADERS, 'Content-Type': f.type, ETag: f.tag, 'Cache-Control': 'no-cache' };
      if (req.headers['if-none-match'] === f.tag) { res.writeHead(304, h); return res.end(); }
      res.writeHead(200, { ...h, 'Content-Length': f.body.length }); res.end(req.method === 'HEAD' ? undefined : f.body);
    } catch (e) {
      if (!(e instanceof Problem)) log('Request failed:', e);
      if (res.headersSent) return res.end();
      send(res, e instanceof Problem ? e.status : 500, { error: e instanceof Problem ? e.message : 'Something went wrong on the server.' });
    }
  });
  server.requestTimeout = 15_000; // for a whole request to arrive, checked every 5 seconds; live updates aren't affected
  server.headersTimeout = 10_000;
  cleanOldCopies(); tick();
  const timers = [setInterval(tick, 60_000), setInterval(() => { dropStreams(); tell(': ping\n\n'); }, 25_000)];
  const close = () => new Promise((done) => { timers.forEach(clearInterval); for (const s of streams) s.res.end(); server.close(() => { db.close(); done(); }); server.closeAllConnections(); });
  return { server, bank, db, tick, close, setupCode };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8420);
  const app = createApp({ dataDir: process.env.DATA_DIR || './data', publicUrl: process.env.PUBLIC_URL, setupCode: process.env.SETUP_CODE, addressHeader: process.env.CLIENT_IP_HEADER });
  app.server.listen(port, () => console.log(`Dimbledime is listening on port ${port} (time zone ${Intl.DateTimeFormat().resolvedOptions().timeZone})`));
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => app.close().then(() => process.exit(0)));
}
