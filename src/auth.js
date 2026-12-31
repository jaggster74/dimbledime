// Passwords, sessions and sign-in throttling.
import { scrypt, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
const kdf = promisify(scrypt);
const COST = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DAYS = 90;

export async function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await kdf(pw, salt, 32, COST)).toString('hex')}`;
}
const DUMMY = `${'00'.repeat(16)}:${'00'.repeat(32)}`;
// Unknown users still cost one hash, so timing doesn't reveal which usernames exist.
export async function checkPassword(pw, stored) {
  const [salt, want] = (stored || DUMMY).split(':').map((h) => Buffer.from(h, 'hex'));
  return timingSafeEqual(await kdf(pw, salt, 32, COST), want) && !!stored;
}

const sha = (t) => createHash('sha256').update(t).digest('hex');
export function newSession(db, user) {
  const token = randomBytes(32).toString('base64url');
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(sha(token), user, Date.now() + DAYS * 864e5);
  return { token, maxAge: DAYS * 86400 };
}
export const endSession = (db, token) => db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
export const endAllSessions = (db, user) => db.prepare('DELETE FROM sessions WHERE user = ?').run(user);
export const sessionUser = (db, token) => token
  ? db.prepare('SELECT u.id, u.role, u.name, u.username FROM sessions s JOIN users u ON u.id = s.user WHERE s.token_hash = ? AND s.expires > ? AND u.active = 1').get(sha(token), Date.now())
  : undefined;

// Ends every assistant a parent connected, or one of them. Whatever it asked for and nobody has answered is dropped.
export function endAssistants(db, { user = null, id = null }) {
  for (const a of db.prepare('SELECT id FROM assistants WHERE active = 1 AND (id = ? OR by_user = ?)').all(id, user)) {
    db.prepare('UPDATE assistants SET active = 0 WHERE id = ?').run(a.id); db.prepare('DELETE FROM assistant_tokens WHERE assistant = ?').run(a.id);
    db.prepare("UPDATE requests SET status = 'cancelled' WHERE assistant = ? AND status = 'waiting'").run(a.id);
  }
}

export const newToken = () => randomBytes(32).toString('base64url');

const MIN = 60_000, STEPS = [15 * MIN, 60 * MIN, 240 * MIN, 1440 * MIN], WEEK = 7 * 1440 * MIN;

// At most `max` events per `span` milliseconds.
export class Rate {
  #t = [];
  constructor(max, span, now = Date.now) { this.max = max; this.span = span; this.now = now; }
  ok() {
    const n = this.now();
    while (this.#t.length && this.#t[0] <= n - this.span) this.#t.shift();
    if (this.#t.length >= this.max) return false;
    this.#t.push(n); return true;
  }
}

// A separate Rate for each address. Dropping the oldest address only matters to someone with
// thousands of addresses, and account locks don't depend on this.
export class RatePerAddress {
  #m = new Map();
  constructor(max, span, now) { Object.assign(this, { max, span, now }); }
  ok(address) {
    const r = this.#m.get(address) || new Rate(this.max, this.span, this.now);
    this.#m.delete(address); this.#m.set(address, r);
    if (this.#m.size > 5000) this.#m.delete(this.#m.keys().next().value);
    return r.ok();
  }
}

// The address to count sign-in tries against. `header` is set only when a trusted proxy is the only
// way in. The last value is the one that proxy added; earlier ones can be made up by the visitor.
export function addressOf(req, header) {
  const given = header && String(req.headers[header.toLowerCase()] || '').split(',').at(-1).trim();
  const ip = (given && isIP(given) ? given : req.socket.remoteAddress || '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIP(ip) !== 6) return ip;
  // Private and link-local ranges can hold many unrelated devices in one /64, so count those singly.
  if (/^(f[cd]|fe[89ab])/i.test(ip)) return ip.split('%')[0].toLowerCase();
  // One home usually has a whole public IPv6 /64, so count it as one address.
  const [head, tail] = ip.split('%')[0].toLowerCase().split('::').map((p) => (p ? p.split(':') : []));
  const all = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

// Runs a few slow hashes at a time and turns the rest away once a short queue is full.
export class Gate {
  #busy = 0; #wait = [];
  constructor(max = 2, queue = 20) { this.max = max; this.queue = queue; }
  get full() { return this.#busy >= this.max && this.#wait.length >= this.queue; }
  async run(fn) {
    if (this.#busy >= this.max) {
      if (this.full) return undefined;
      await new Promise((r) => this.#wait.push(r));
    } else this.#busy++;
    try { return { value: await fn() }; }
    finally { const next = this.#wait.shift(); if (next) next(); else this.#busy--; }
  }
}

// Five wrong tries lock an account: 15 minutes, then 1, 4 and 24 hours. Tries are counted before the
// slow hash runs, so sending many at once doesn't help. A browser that has signed in to the account
// before is counted separately, so a stranger's guesses can't lock the family out of their own phones.
export class Guard {
  #strangers = new Map();
  constructor(db, now = Date.now) { this.db = db; this.now = now; this.rate = new RatePerAddress(20, MIN, now); }

  // Has this browser signed in to this account before, with tries left?
  knows(user, device) {
    return !!(user && device && this.db.prepare('SELECT 1 FROM devices WHERE token_hash = ? AND user = ? AND expires > ? AND fails < 5').get(sha(device), user, this.now()));
  }

  // Returns { trusted } to go ahead, or { wait: minutes } to refuse.
  take(user, name, device, address = '') {
    const now = this.now();
    if (user && device) {
      const r = this.db.prepare('UPDATE devices SET fails = fails + 1 WHERE token_hash = ? AND user = ? AND expires > ? AND fails < 5').run(sha(device), user, now);
      if (r.changes) return { trusted: true };
    }
    const e = (user ? this.db.prepare('SELECT * FROM lockouts WHERE user = ?').get(user) : this.#strangers.get(name)) || { fails: 0, locks: 0, until: 0, last: 0 };
    if (e.until > now) return { wait: Math.ceil((e.until - now) / MIN) };
    if (!this.rate.ok(address)) return { wait: 1 }; // after the lock check, so tries on a locked name don't use up the limit
    if (now - e.last > WEEK) { e.fails = 0; e.locks = 0; }
    e.last = now;
    if (++e.fails >= 5) { e.until = now + STEPS[Math.min(e.locks, STEPS.length - 1)]; e.locks++; e.fails = 0; }
    if (user) this.db.prepare('INSERT INTO lockouts (user, fails, locks, until, last) VALUES (?,?,?,?,?) ON CONFLICT(user) DO UPDATE SET fails=excluded.fails, locks=excluded.locks, until=excluded.until, last=excluded.last').run(user, e.fails, e.locks, e.until, e.last);
    else {
      // Made-up names act like real ones, so a lock doesn't reveal which names exist. This list only
      // ever holds names with no account, so dropping the oldest is harmless.
      this.#strangers.delete(name); this.#strangers.set(name, e);
      if (this.#strangers.size > 2000) this.#strangers.delete(this.#strangers.keys().next().value);
    }
    return { trusted: false };
  }
  // Signing in from a known browser doesn't clear a stranger's failed tries.
  passed(user, device, trusted) {
    if (!trusted) this.db.prepare('DELETE FROM lockouts WHERE user = ?').run(user);
    this.db.prepare('DELETE FROM devices WHERE expires < ?').run(this.now());
    this.db.prepare('INSERT INTO devices VALUES (?,?,0,?) ON CONFLICT DO UPDATE SET fails = 0, expires = excluded.expires').run(sha(device), user, this.now() + 365 * 864e5);
  }
}
// After a password reset: no lock, and no browser is remembered.
export function clearGuard(db, user) {
  db.prepare('DELETE FROM lockouts WHERE user = ?').run(user);
  db.prepare('DELETE FROM devices WHERE user = ?').run(user);
}
