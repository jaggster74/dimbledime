// All money rules live here. Amounts are whole cents. A balance is always the sum of its ledger entries.
import { randomUUID } from 'node:crypto';
import { tx } from './db.js';
import { clearGuard, endAllSessions, endAssistants } from './auth.js';

const FIRST = [['spend', 'Spend', 'orange'], ['save', 'Save', 'blue'], ['give', 'Give', 'pink']];
export const COLORS = ['orange', 'blue', 'pink', 'green', 'purple', 'teal', 'gold', 'red'];
const MAX_JARS = 12;
const MAX = 10_000_000;

export class Problem extends Error { constructor(m, status = 400) { super(m); this.status = status; } }
const no = (m, s) => { throw new Problem(m, s); };
const usd = (c) => (c < 0 ? '-' : '') + '$' + (Math.abs(c) / 100).toFixed(2);

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const plus = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
export const nextWeekday = (s, w) => { let d = plus(s, 1); while (parse(d).getDay() !== w) d = plus(d, 1); return d; };
export const nextMonth = (s) => { const d = parse(s); return iso(new Date(d.getFullYear(), d.getMonth() + 1, 1)); };

// What a page was showing when a button was drawn or a form was opened. Every chore action sends it back, so nothing
// is ever done to a turn or a plan that has changed since.
const seenTurn = (x) => JSON.stringify([x.child, x.status, x.title, x.pay, x.cost, x.day, x.extra, x.rev]);
const CHANGED = 'This chore changed since you opened it. Close anything that is open, then look at it again.';
// What a turn becomes when its time runs out. With a cost, a parent decides. An as-needed one is never late.
const OVER = "CASE WHEN cost > 0 AND every <> 'need' THEN 'late' ELSE 'missed' END";
// A percentage of an amount, to the nearest cent, without losing half a cent to how computers store decimals.
const percent = (c, rate) => Math.round(Number((c * rate).toFixed(6)) / 100);
// Days since 1970, free of daylight saving.
const dayNo = (s) => Date.parse(s + 'T00:00:00Z') / 864e5;
const inSeason = (c, s) => { const m = Number(s.slice(5, 7)), a = c.from_month, b = c.to_month; return !a || (a <= b ? m >= a && m <= b : m >= a || m <= b); };
// The next payday after a date: the 1st of the month, or a day of the week.
const nextPay = (s, p) => (p.monthly ? nextMonth(s) : nextWeekday(s, p.weekday));
const cents = (v, min = 1) => (Number.isSafeInteger(v) && v >= min && v <= MAX ? v : no(min ? 'Enter an amount above $0.' : 'Enter an amount of $0 or more.'));
const text = (v, what, max = 80) => { const t = typeof v === 'string' ? v.trim() : ''; if (!t) no(`${what} is missing.`); return t.length > max ? no(`${what} is too long.`) : t; };
const wholeCents = (v) => (Number.isSafeInteger(v) && Math.abs(v) <= MAX ? v : no('An amount in the file is too big or could not be read.'));
const color = (v) => (COLORS.includes(v) ? v : no('Pick a color.'));
const note = (v, or, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : or);
const id = (v) => (Number.isSafeInteger(v) ? v : no('Not found.', 404));

export class Bank {
  via = null; // the assistant acting right now, so what it does can be labeled
  constructor(db, clock = () => new Date()) { this.db = db; this.clock = clock; }
  today() { return iso(this.clock()); }
  one(sql, ...a) { return this.db.prepare(sql).get(...a); }
  all(sql, ...a) { return this.db.prepare(sql).all(...a); }
  run(sql, ...a) { return this.db.prepare(sql).run(...a); }

  child(v) { return this.one("SELECT u.id, u.name, u.username, p.* FROM users u JOIN plans p ON p.child = u.id WHERE u.id = ? AND u.role = 'child' AND u.active = 1", id(v)) || no('Child not found.', 404); }
  balance(child, j) { return this.one('SELECT COALESCE(SUM(amount),0) AS b FROM ledger WHERE child = ? AND jar = ?', child, j).b; }
  jars(child) { return this.all("SELECT key, name, color, kind, pct, rate FROM jars WHERE child = ? AND active = 1 ORDER BY rowid", child); }
  jar(child, key) { return (typeof key === 'string' && this.one('SELECT key, name, color, kind, pct, rate FROM jars WHERE child = ? AND key = ? AND active = 1', child, key)) || no('Pick a jar.'); }
  // Only Spend can go below zero, and only as far as a parent allows. Moving money to another jar never borrows,
  // or a child could earn savings interest on money they owe.
  // An undo can always go back to where the jar was before the entry, so a mistake can be fixed even when the child owes
  // money. Past that, the usual limit holds, and when the money goes back into another jar it can't be borrowed.
  // For anything imported, "before" means before that whole import, because a file can list its entries in any order.
  canUndo(child, j, c, { id: first, batch }, back) {
    if (batch) first = this.one('SELECT MIN(id) AS id FROM ledger WHERE batch = ?', batch).id;
    const left = this.balance(child, j) - c, was = this.one('SELECT COALESCE(SUM(amount),0) AS s FROM ledger WHERE child = ? AND jar = ? AND id < ?', child, j, first).s;
    if (left < Math.min(was, back ? 0 : -this.room(child, j))) no(`Some of that money has already been used. Undoing this would take the ${this.one('SELECT name FROM jars WHERE child = ? AND key = ?', child, j).name} jar to ${usd(left)}. Undo the later spending first.`, 409);
  }
  room(child, j) { return j === 'spend' ? this.one('SELECT debt FROM plans WHERE child = ?', child).debt : 0; }
  covers(child, j, c, borrow = true) {
    const b = this.balance(child, j), room = borrow ? this.room(child, j) : 0;
    if (b + room >= c) return;
    const name = this.one('SELECT name FROM jars WHERE child = ? AND key = ?', child, j).name;
    no(room ? `The ${name} jar has ${usd(b)} and can't go below ${usd(-room)}.` : b < 0 ? `The ${name} jar is below zero, so there is nothing to take from it.` : `The ${name} jar only has ${usd(b)}.`, 409);
  }
  pcts(child) { return Object.fromEntries(this.jars(child).map((j) => [j.key, j.pct])); }
  // Rounds each share to a cent. Whatever is left goes to Spend, or to the biggest share if Spend gets none.
  split(p, c) {
    const out = { spend: 0 }; let left = c;
    for (const [k, v] of Object.entries(p)) if (k !== 'spend') left -= out[k] = Math.min(left, Math.round(c * v / 100));
    out[p.spend === 0 ? Object.keys(p).reduce((a, k) => (p[k] > p[a] ? k : a)) : 'spend'] += left;
    return out;
  }
  post(child, parts, why, kind, { by = null, day = this.today(), reverses = null, key = null, grp = randomUUID(), batch = null, other = null, assistant = this.via, author = null } = {}) {
    for (const [j, c] of Object.entries(parts)) if (c) this.run('INSERT INTO ledger (grp, child, jar, amount, note, day, kind, by_user, reverses, schedule_key, batch, other, assistant, author) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', grp, child, j, c, why, day, kind, by, reverses, key, batch, other, assistant, author);
  }
  // Money from one child to a brother, sister or parent. Both sides share one group, so Undo reverses both.
  // Parents hold the real money, so paying a parent only takes it out of the child's jar.
  pay(from, jar, to, c, kind, out, into, by, toJar = 'spend') {
    if (to.id === from.id) no('Pick someone else.');
    this.covers(from.id, jar, c);
    const grp = randomUUID();
    this.post(from.id, { [jar]: -c }, out, kind, { by, grp, other: to.id });
    if (to.role === 'child') this.post(to.id, { [this.jar(to.id, toJar).key]: c }, into, kind, { by, grp, other: from.id });
  }
  person(v) { return this.one('SELECT id, name, role FROM users WHERE id = ? AND active = 1', id(v)) || no('Pick who gets it.', 404); }
  // A parent's note to everyone, until it's a day old. Kept as JSON text, so a note that is only digits stays as typed.
  notice() { const v = this.one("SELECT value FROM settings WHERE key = 'notice'")?.value, n = v && JSON.parse(v); return n && n.until > this.clock().getTime() ? { text: n.text, by: n.by } : null; }
  setting(k) { return this.one('SELECT value FROM settings WHERE key = ?', k).value; }

  // Pays everything due up to today, oldest first, so a server that was off catches up exactly once.
  catchUp() {
    const today = this.today();
    return tx(this.db, () => {
      let n = 0;
      for (const { child } of this.all('SELECT p.child FROM plans p JOIN users u ON u.id = p.child WHERE u.active = 1 AND (next_allowance <= ? OR next_interest <= ?)', today, today)) {
        for (;;) {
          const p = this.one('SELECT * FROM plans WHERE child = ?', child);
          const interest = p.next_interest <= p.next_allowance, day = interest ? p.next_interest : p.next_allowance;
          if (day > today) break;
          if (interest) {
            const parts = Object.fromEntries(this.jars(child).map((j) => [j.key, percent(Math.max(0, this.balance(child, j.key)), j.rate)]));
            this.post(child, parts, 'Interest from parents', 'interest', { day, key: `interest:${child}:${day}` });
            // Charged on what is owed that day. It can go past the limit, which only stops new spending.
            this.post(child, { spend: -percent(Math.max(0, -this.balance(child, 'spend')), p.debt_rate) }, 'Interest on money owed', 'debt', { day, key: `debt:${child}:${day}` });
            this.run('UPDATE plans SET next_interest = ? WHERE child = ?', nextMonth(day), child);
          } else {
            if (p.allowance) this.post(child, this.split(this.pcts(child), p.allowance), p.monthly ? 'Monthly allowance' : 'Weekly allowance', 'allowance', { day, key: `allowance:${child}:${day}` });
            this.run('UPDATE plans SET next_allowance = ? WHERE child = ?', nextPay(day, p), child);
          }
          n++;
        }
      }
      n += this.deal();
      return n;
    });
  }

  // Chores. A plan says what, how often, in which months and who takes turns. Each turn is its own row, so a chore
  // that is waiting for approval stays with the child who did it when the next child's turn starts.
  week(s = this.today()) {
    const r = this.one('SELECT * FROM turn_days WHERE day <= ? ORDER BY n DESC LIMIT 1', s), next = this.one('SELECT * FROM turn_days WHERE n > ? ORDER BY n LIMIT 1', r.n);
    const k = Math.min(Math.floor((dayNo(s) - dayNo(r.day)) / 7), next ? next.n - r.n - 1 : Infinity), n = r.n + k, start = plus(r.day, 7 * k);
    return { n, start, end: next?.n === n + 1 ? next.day : plus(start, 7) };
  }
  // Counts weeks (or months, for a monthly chore), which is what decides whose turn it is.
  count(c, s) { return c.every === 'month' ? Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7)) : this.week(s).n; }
  choreKids(c) { return this.all("SELECT k.child FROM chore_kids k JOIN users u ON u.id = k.child AND u.active = 1 WHERE k.chore = ? ORDER BY k.pos", c.id).map((x) => x.child); }
  whose(c, s, kids = this.choreKids(c)) { const n = kids.length; return n ? kids[(((this.count(c, s) + c.shift) % n) + n) % n] : null; }
  // Today, or the next day the chore is due in its season. Turns are counted from there, so whoever was picked goes first.
  opens(c, s = this.today()) { for (let d = s, i = 0; i < 400; i++, d = plus(d, 1)) if (inSeason(c, d) && (c.every !== 'days' || this.period(c, d))) return d; return s; }
  // The turn a date falls in. null when the chore isn't due that day.
  period(c, s) {
    if (c.every === 'once') return { key: 'once', day: s };
    if (c.every === 'days') return c.days & (1 << parse(s).getDay()) ? { key: 'd' + s, day: s } : null;
    if (c.every === 'week') { const d = this.week(s).start; return { key: 'w' + d, day: d }; }
    return { key: 'm' + s.slice(0, 7), day: s.slice(0, 8) + '01' };
  }
  // When the chore next starts after this turn, looking at most a year ahead for its season.
  nextStart(c, s) {
    if (c.every === 'once' || c.every === 'need') return null;
    for (let d = plus(s, 1), i = 0; i < 400; i++, d = plus(d, 1)) if (inSeason(c, d) && (c.every === 'days' ? this.period(c, d) : c.every === 'week' ? this.week(d).start === d || !inSeason(c, plus(d, -1)) : d.endsWith('-01'))) return d;
    return null;
  }
  // Starts the turns due today and closes the ones that ran out. Nothing here moves money: a turn that wasn't done
  // is only marked late, and a parent decides. Turns missed while the server was off are never made up.
  deal() {
    const t = this.today(); let n = 0; const go = (...a) => { n += Number(this.run(...a).changes); };
    // Checked first, because even an ignored insert uses up a number and writes to the disk.
    const start = (c, child, key, day) => this.one('SELECT 1 FROM turns WHERE chore = ? AND key = ?', c.id, key) || go('INSERT OR IGNORE INTO turns (chore, child, key, day, title, pay, cost, every) VALUES (?,?,?,?,?,?,?,?)', c.id, child, key, day, c.title, c.pay, c.cost, c.every);
    for (const c of this.all('SELECT * FROM chores WHERE active = 1')) {
      const kids = this.choreKids(c); if (!kids.length) continue;
      const on = inSeason(c, t), who = this.whose(c, t, kids);
      if (c.every === 'need') {
        // It moves on when the week does. The next child gets a new turn, never this one handed over, so an open form
        // can't reach the wrong child.
        const from = this.week(t).start;
        go(`UPDATE turns SET status = ${OVER}, closed = ? WHERE chore = ? AND status = 'todo' AND every <> 'need' AND (extra IS NULL OR extra <= ?)`, t, c.id, t);
        // Work sent back from an earlier week ends with its extra time.
        go("DELETE FROM turns WHERE chore = ? AND status = 'todo' AND every = 'need' AND (extra IS NULL OR extra <= ?) AND (? OR (day < ? AND (child <> ? OR extra IS NOT NULL)) OR loose = 1 OR (extra IS NOT NULL AND EXISTS (SELECT 1 FROM turns y WHERE y.chore = turns.chore AND y.id <> turns.id AND y.every = 'need' AND y.status IN ('todo','waiting') AND y.loose = 0 AND (y.extra IS NULL OR y.status = 'waiting' OR y.id > turns.id) AND y.day >= ?)))", c.id, t, on ? 0 : 1, from, who, from);
        go("UPDATE turns SET day = ? WHERE chore = ? AND status = 'todo' AND every = 'need' AND extra IS NULL AND day < ?", from, c.id, from);
        go("UPDATE turns SET extra = NULL, title = ?, pay = ?, cost = ? WHERE chore = ? AND status = 'todo' AND every = 'need' AND extra <= ?", c.title, c.pay, c.cost, c.id, t);
        // Work that is waiting or was sent back holds the chore for the rest of its own week, never into the next one.
        if (on && !this.one("SELECT 1 FROM turns x JOIN users u ON u.id = x.child AND u.active = 1 WHERE x.chore = ? AND x.every = 'need' AND x.status IN ('todo','waiting') AND x.loose = 0 AND x.day >= ?", c.id, from)) start(c, who, 'n' + (this.one('SELECT COALESCE(MAX(id),0) + 1 AS n FROM turns').n), t);
        continue;
      }
      const p = this.period(c, t);
      const old = this.one("SELECT * FROM turns WHERE chore = ? AND key = 'old'", c.id); // from before 0.7.0
      if (old) { const q = this.period(c, old.day || t) ?? { key: 'before', day: t }; go('UPDATE turns SET key = ?, day = ? WHERE id = ?', q.key, q.day, old.id); }
      go(`UPDATE turns SET status = ${OVER}, closed = ? WHERE chore = ? AND status = 'todo' AND key <> ? AND (extra IS NULL OR extra <= ?)`, t, c.id, p?.key ?? '', t);
      // Sent back earlier in this same turn, and the extra time is up: it's an ordinary turn again.
      if (p) go("UPDATE turns SET extra = NULL, title = ?, pay = ?, cost = ? WHERE chore = ? AND status = 'todo' AND key = ? AND extra <= ?", c.title, c.pay, c.cost, c.id, p.key, t);
      if (c.every === 'once' && this.one("SELECT 1 FROM turns WHERE chore = ? AND key = 'once' AND status IN ('paid','missed') AND COALESCE(closed, day) <= ?", c.id, plus(t, -7))) { go('UPDATE chores SET active = 0 WHERE id = ?', c.id); continue; }
      // Work an archived child finished waits for them to come back. It doesn't hold up whoever is next.
      if (p) go("UPDATE turns SET key = key || '-' || id, loose = 1 WHERE chore = ? AND key = ? AND status = 'waiting' AND child IN (SELECT id FROM users WHERE active = 0)", c.id, p.key);
      if (p && on) start(c, who, p.key, p.day);
    }
    // Parents get three weeks from the day it was marked, however long the chore itself runs.
    go("UPDATE turns SET status = 'missed' WHERE status = 'late' AND closed <= ?", plus(t, -21));
    go(`UPDATE turns SET status = ${OVER}, closed = ? WHERE status = 'todo' AND extra <= ? AND chore IN (SELECT id FROM chores WHERE active = 0)`, t, t);
    this.run("DELETE FROM turns WHERE status IN ('paid','missed') AND day < ? AND chore IN (SELECT id FROM chores WHERE every <> 'once' OR active = 0)", plus(t, -60));
    return n;
  }
  // The day after a turn's time runs out. A one-time chore has no end unless it was sent back.
  ends(x, more) {
    const d = x.every === 'once' ? null : x.every === 'month' ? nextMonth(x.day) : x.every === 'days' ? plus(x.day, 1) : this.week(x.day).end;
    return x.extra && (x.loose || (more && !(d > x.extra))) ? x.extra : d;
  }
  turnsFor(me) {
    const parent = me.role === 'parent', t = this.today();
    return this.all(`SELECT x.*, c.active AS live, (SELECT name FROM assistants WHERE id = c.assistant) AS added, c.every AS plan, c.days, c.from_month, c.to_month, c.shift FROM turns x JOIN chores c ON c.id = x.chore JOIN users u ON u.id = x.child AND u.active = 1 WHERE (c.active = 1 OR x.status IN ('waiting','todo','late'))${parent ? '' : ' AND x.child = ' + Number(me.id)} ORDER BY x.chore, x.id`)
      .filter((x) => ['todo', 'waiting', 'late'].includes(x.status) || (x.every === 'need' ? x.closed === t : x.key === this.period({ ...x, every: x.plan }, t)?.key))
      .map((x) => {
        const c = { ...x, id: x.chore, every: x.plan }, more = x.extra > t, next = x.live ? this.nextStart(c, t) : null, done = ['paid', 'missed'].includes(x.status);
        return { id: x.id, seen: seenTurn(x), chore: x.chore, child: x.child, title: x.title, pay: x.pay, cost: x.cost, every: x.every, day: x.day, added: x.added, assistant: x.status === 'waiting' && x.assistant ? this.one('SELECT name FROM assistants WHERE id = ?', x.assistant).name : null, more, ends: this.ends(x, more), status: done ? 'done' : x.status, missed: x.status === 'missed' ? 1 : 0, next, mine: next ? this.whose(c, next) === x.child : false };
      });
  }
  // Who has the turn to do now. It can differ from whose() for the rest of a week when a child was archived or restored.
  holder(c, kids) { const k = this.one("SELECT child FROM turns WHERE chore = ? AND status = 'todo' AND extra IS NULL ORDER BY id DESC LIMIT 1", c.id)?.child; return kids.includes(k) ? k : null; }
  // Every chore plan, for parents.
  plans() {
    const t = this.today();
    return this.all('SELECT * FROM chores WHERE active = 1 ORDER BY id').map((c) => {
      const all = this.choreKids(c), on = inSeason(c, t), first = this.opens(c), at = all.indexOf(this.holder(c, all) ?? this.whose(c, first, all)), next = !on ? first : c.every === 'once' || all.length < 2 ? null : c.every === 'month' ? nextMonth(t) : this.week(first).end;
      const kids = [...all.slice(at), ...all.slice(0, at)];
      // seen: what the edit form was filled in from, so a form left open can be told that the chore has changed since.
      return { id: c.id, title: c.title, pay: c.pay, cost: c.cost, every: c.every, days: c.days, from: c.from_month, to: c.to_month, on, assistant: c.assistant ? this.one('SELECT name FROM assistants WHERE id = ?', c.assistant).name : null, kids, turns: next, seen: JSON.stringify([c.title, c.pay, c.cost, c.every, c.days, c.from_month, c.to_month, kids]) };
    });
  }
  // What a child will have when turns next change.
  coming(child) {
    const t = this.today();
    return this.all('SELECT * FROM chores WHERE active = 1 ORDER BY id').flatMap((c) => {
      if (this.choreKids(c).length < 2 || c.every === 'once') return [];
      const from = !inSeason(c, t) ? t : c.every === 'month' ? nextMonth(t) : this.week(t).end, d = this.opens(c, from);
      return dayNo(d) - dayNo(from) <= 7 && this.whose(c, d) === child ? [{ id: c.id, title: c.title, day: d }] : [];
    });
  }

  // What one signed-in person may see. Children only ever get their own records.
  state(me, limit = 60) {
    const parent = me.role === 'parent', mine = parent ? '' : ' AND x.child = ' + Number(me.id);
    const kids = this.all(`SELECT u.id, u.name, u.username, x.allowance, x.weekday, x.monthly, x.debt, x.debt_rate AS debtRate, x.next_allowance AS next FROM users u JOIN plans x ON x.child = u.id WHERE u.active = 1${mine} ORDER BY u.id`)
      .map((k) => {
        const jars = this.jars(k.id).map((j) => (j.kind === 'hustle' ? { ...j, ...this.hustle(k.id, j.key) } : j));
        return { ...k, ...(parent && { seen: this.seenChild(k.id) }), jars, split: Object.fromEntries(jars.filter((j) => j.kind !== 'hustle').map((j) => [j.key, j.pct])), bal: Object.fromEntries(jars.map((j) => [j.key, this.balance(k.id, j.key)])) };
      });
    const live = ' JOIN users u ON u.id = x.child AND u.active = 1';
    const n = Math.min(2000, Math.max(1, Math.trunc(Number(limit)) || 60));
    const groups = this.all(`SELECT x.grp, MIN(x.id) AS first, MIN(x.day) AS day, MIN(x.note) AS note, x.child, MIN(x.kind) AS kind, MIN(x.other) AS other, MIN(x.by_user) AS by, MIN(x.assistant) AS assistant, MAX(x.reverses) AS reverses, (EXISTS (SELECT 1 FROM ledger r WHERE r.reverses = x.grp) OR (MAX(x.reverses) IS NULL AND EXISTS (SELECT 1 FROM imports i WHERE i.id = x.batch AND i.undone))) AS undone FROM ledger x${live} WHERE 1=1${mine} GROUP BY x.grp, x.child ORDER BY day DESC, first DESC LIMIT ?`, n + 1);
    const log = groups.slice(0, n).map(({ first, ...g }) => ({ ...g, assistant: g.assistant ? this.one('SELECT name FROM assistants WHERE id = ?', g.assistant).name : null, undone: !!g.undone, thanks: this.all('SELECT u.id, u.name FROM thanks t JOIN users u ON u.id = t.user WHERE t.grp = ?', g.grp), parts: this.all('SELECT j.name AS jar, l.amount FROM ledger l JOIN jars j ON j.child = l.child AND j.key = l.jar WHERE l.grp = ? AND l.child = ? ORDER BY l.id', g.grp, g.child) }));
    return {
      me, today: this.today(), kids, log, more: groups.length > n,
      chores: this.turnsFor(me), plans: parent ? this.plans() : [], coming: parent ? [] : this.coming(me.id).map(({ id, ...x }) => x), weekDay: this.setting('week_day'),
      goals: this.all(`SELECT x.id, x.child, x.jar, x.name, x.target, (SELECT name FROM assistants WHERE id = x.assistant) AS assistant FROM goals x${live} WHERE 1=1${mine} ORDER BY x.id`),
      requests: this.all(`SELECT x.id, x.child, x.kind, x.jar, x.to_user AS "to", x.amount, x.note, (SELECT name FROM assistants WHERE id = x.assistant) AS assistant FROM requests x${live} WHERE x.status = 'waiting'${mine} ORDER BY x.id`),
      answers: parent ? [] : this.all("SELECT id, kind, amount, paid, note, reply, status, answered FROM requests WHERE child = ? AND assistant IS NULL AND status IN ('approved','declined') AND answered >= ? ORDER BY answered DESC, id DESC LIMIT 5", me.id, plus(this.today(), -14)),
      // Names only, so children can pick who to pay. Never a brother's or sister's username, jars or balance.
      family: this.all('SELECT id, name, role FROM users WHERE active = 1 AND id <> ? ORDER BY role, id', me.id),
      freeSend: this.setting('free_send'), notice: this.notice(),
      // Who has asked whom for money. Parents also see what children ask each other.
      asks: this.all(`SELECT q.id, q.asker, q.payer, q.amount, q.note, q.status, q.day, q.nudged, q.answered FROM asks q JOIN users a ON a.id = q.asker AND a.active = 1 JOIN users p ON p.id = q.payer AND p.active = 1
        WHERE (q.asker = ? OR q.payer = ? OR ?) AND (q.status IN ('waiting','checking') OR (q.asker = ? AND q.status IN ('paid','declined') AND q.answered >= ?)) ORDER BY q.id`, me.id, me.id, parent ? 1 : 0, me.id, plus(this.today(), -7)),
      // Where each account went last time, so the next import starts with the same choices.
      linked: parent ? this.all('SELECT a.name, a.child, a.jar FROM import_accounts a JOIN imports i ON i.id = a.batch AND i.undone = 0 JOIN users u ON u.id = a.child AND u.active = 1 JOIN jars j ON j.child = a.child AND j.key = a.jar AND j.active = 1 WHERE a.name IS NOT NULL ORDER BY a.batch') : [],
      imports: parent ? this.all('SELECT id, file, day, entries, undone FROM imports ORDER BY id DESC LIMIT 10') : [],
      parents: parent ? this.all("SELECT id, name, username FROM users WHERE role = 'parent' AND active = 1 ORDER BY id") : [],
      archived: parent ? this.all('SELECT id, name, username, role FROM users WHERE active = 0 ORDER BY id') : [],
    };
  }

  // What the Edit form for a child was filled in from.
  seenChild(c) { return JSON.stringify([this.one('SELECT u.name, p.allowance, p.weekday, p.monthly, p.debt, p.debt_rate FROM users u JOIN plans p ON p.child = u.id WHERE u.id = ?', c), this.jars(c).map((j) => [j.key, j.pct, j.rate])]); }

  // Everything that went in or out of one jar, newest first, with the balance after each entry.
  jarLog(me, a) {
    const k = own(this, me, a.child), { pct, ...jar } = this.jar(k.id, a.jar), today = this.today(), show = ['in', 'out'].includes(a.show) ? a.show : 'all';
    const n = Math.min(2000, Math.max(1, Math.trunc(Number(a.limit)) || 60));
    const undone = '(EXISTS (SELECT 1 FROM ledger r WHERE r.reverses = l.grp) OR (l.reverses IS NULL AND EXISTS (SELECT 1 FROM imports i WHERE i.id = l.batch AND i.undone)))';
    const rows = this.all(`SELECT * FROM (SELECT l.id, l.day, l.note, l.amount, SUM(l.amount) OVER (ORDER BY l.day, l.id) AS after, ${undone} AS undone FROM ledger l WHERE l.child = ? AND l.jar = ?) ${show === 'all' ? '' : `WHERE amount ${show === 'in' ? '>' : '<'} 0`} ORDER BY day DESC, id DESC LIMIT ?`, k.id, jar.key, n + 1);
    const m = this.one(`SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount END),0) AS came, COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END),0) AS went FROM ledger l WHERE child = ? AND jar = ? AND day >= ? AND day <= ? AND reverses IS NULL AND NOT ${undone}`, k.id, jar.key, today.slice(0, 8) + '01', today);
    return { child: k.id, jar, show, balance: this.balance(k.id, jar.key), month: { came: m.came, went: m.went }, rows: rows.slice(0, n).map((r) => ({ ...r, undone: !!r.undone })), more: rows.length > n };
  }

  // A side-hustle jar's own totals. Moves between jars, interest and undone entries don't count.
  hustle(child, key) {
    const r = this.one("SELECT COALESCE(SUM(CASE WHEN amount > 0 THEN amount END),0) AS came, COALESCE(SUM(CASE WHEN amount < 0 THEN -amount END),0) AS went FROM ledger l WHERE child = ? AND jar = ? AND kind NOT IN ('move', 'import move', 'interest') AND reverses IS NULL AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses = l.grp) AND NOT EXISTS (SELECT 1 FROM imports i WHERE i.id = l.batch AND i.undone)", child, key);
    return { came: r.came, went: r.went };
  }

  // Brings in history from another app. A dry run does everything and then takes it back, so the preview is exactly
  // what the real import will do. Each entry carries a key made from its own details, so a repeat is skipped.
  importRows(me, a, dry) {
    if (me.role !== 'parent') no('Only a parent can do that.', 403);
    const { accounts, rows } = a, today = this.today();
    if (!Array.isArray(accounts) || !accounts.length || accounts.length > 100) no('Pick at least one account to import.');
    if (!Array.isArray(rows)) no('There is nothing to import.');
    if (rows.length > 20_000) no('That is too many entries for one import. Split the file by date.');
    const day = (v) => {
      if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v) || iso(parse(v)) !== v || v < '1990-01-01') no('One of the dates could not be read.');
      return v > today ? no(`An entry is dated in the future: ${v}.`) : v;
    };
    const undo = new Error('dry run'); let out;
    try {
      tx(this.db, () => {
        const batch = Number(this.run('INSERT INTO imports (file, day, by_user) VALUES (?,?,?)', note(a.file, 'a file'), today, me.id).lastInsertRowid);
        const made = new Map(), before = new Map(), names = new Set();
        const accs = accounts.map((x) => {
          const k = this.child(x?.child); let key = x.jar;
          if (x.newJar) {
            const id = `${k.id}|${String(x.newJar.name).trim().toLowerCase()}`;
            if (!made.has(id)) {
              const color = COLORS.find((c) => !this.jars(k.id).some((j) => j.color === c)) ?? COLORS[made.size % COLORS.length];
              ACTIONS.addJar.run(this, me, { child: k.id, name: x.newJar.name, kind: x.newJar.kind, color });
              made.set(id, this.jars(k.id).at(-1).key);
            }
            key = made.get(id);
          }
          const j = this.jar(k.id, key), at = `${k.id}|${j.key}`;
          // An account is known by its child and its own name in the file, so two children can both have "Savings".
          // A file that doesn't name its accounts is known by the jar it goes into. Its file name can change.
          const name = x.unnamed ? null : text(x.label, 'Account name', 200).toLowerCase(), label = name === null ? `${k.id}:${j.key}` : `${k.id}/${name.replaceAll('%', '%25').replaceAll('|', '%7c')}`;
          if (names.has(label)) no('Two accounts in this file look the same, or go into the same jar without a name. Import them one at a time.');
          names.add(label);
          if (!before.has(at)) before.set(at, { child: k.id, name: j.name, key: j.key, isNew: !!x.newJar, before: this.balance(k.id, j.key), file: 0 });
          const end = x.end == null ? null : wholeCents(x.end), spot = before.get(at); spot.file = end === null || spot.file === null ? null : spot.file + end;
          return { k, j, label, name, end, first: x.from == null ? null : day(x.from), last: x.from ?? null, mine: new Set(), added: 0, skipped: 0, opening: 0 };
        });
        for (const r of rows) {
          const x = Array.isArray(r) && accs[r[0]]; if (!x) no('The file could not be read.');
          day(r[1]); if (!wholeCents(r[2])) no('An entry has no amount.');
          if (!x.first || r[1] < x.first) x.first = r[1];
          if (!x.last || r[1] > x.last) x.last = r[1];
        }
        const seen = new Map();
        for (const [i, d, c, why, own] of rows) {
          const x = accs[i], n = note(why, 'Imported entry', 200), same = `imp:${x.label}|${d}|${c}|${n}`, nth = (seen.get(same) ?? 0) + 1, base = `${same}|${nth}`;
          seen.set(same, nth); x.mine.add(base);
          if (this.imported(base)) { x.skipped++; continue; }
          this.post(x.k.id, { [x.j.key]: c }, n, own ? 'import move' : 'import', { by: me.id, day: d, batch, key: this.freshKey(base) }); x.added++;
        }
        for (const x of accs) if (x.first) {
          const fix = (c, d, why) => { if (c) { this.post(x.k.id, { [x.j.key]: wholeCents(c) }, why, 'import', { by: me.id, day: d, batch, key: this.freshKey(`imp:${x.label}|opening`) }); x.opening += c; } };
          // The newest balance we already hold for this account, from an earlier import still in effect.
          const old = this.one('SELECT a.day, a.balance FROM import_accounts a JOIN imports i ON i.id = a.batch AND i.undone = 0 WHERE a.account = ? AND a.balance IS NOT NULL ORDER BY a.day DESC, a.batch DESC LIMIT 1', x.label);
          const live = this.account(x.label), later = live.filter((r) => r.day > x.last || (r.day === x.last && !x.mine.has(r.base) && !r.fix));
          const sum = (l) => l.reduce((s, r) => s + r.amount, 0), upTo = sum(live) - sum(later);
          // Whatever the entries don't explain happened before the file starts.
          if (x.end !== null) fix(x.end - upTo, x.first, old ? 'Balance correction' : 'Balance before this history');
          // Adding older history must not move a newer balance that is already right.
          if (old && later.length && (old.day > x.last || old.day === x.last)) fix(old.balance - sum(this.account(x.label).filter((r) => r.day <= old.day)), later.reduce((m, r) => (r.day < m ? r.day : m), old.day), 'Balance correction');
          // If we already hold later entries from the file's last day, the file was downloaded earlier that day. Its balance isn't the newest.
          const stale = old && old.day === x.last && later.some((r) => r.day === x.last);
          this.run('INSERT INTO import_accounts (batch, account, day, balance, child, jar, name) VALUES (?,?,?,?,?,?,?)', batch, x.label, x.last, stale ? old.balance : x.end, x.k.id, x.j.key, x.name);
        }
        const added = this.one('SELECT COUNT(*) AS n FROM ledger WHERE batch = ?', batch).n;
        if (!dry && !added) no(rows.length ? 'Everything in this file has already been imported.' : 'There is nothing to import.', rows.length ? 409 : 400);
        this.run('UPDATE imports SET entries = ? WHERE id = ?', added, batch);
        out = { added, accounts: accs.map((x) => ({ added: x.added, skipped: x.skipped, opening: x.opening, end: x.end, after: this.balance(x.k.id, x.j.key) })), jars: [...before.values()].map((x) => { const after = this.balance(x.child, x.key), moved = this.one("SELECT COALESCE(SUM(amount),0) AS s FROM ledger WHERE batch = ? AND child = ? AND jar = ? AND kind = 'import move'", batch, x.child, x.key).s;
          // Money moved to another jar can't be borrowed, here or anywhere else.
          const floor = moved < 0 ? 0 : -this.room(x.child, x.key); return { ...x, after, floor, low: after < floor && after < x.before, moved: moved < 0 }; }) };
        // The same limits as everywhere else. The preview shows which jar it is.
        const low = out.jars.find((x) => x.low);
        if (!dry && low) no(`This would leave ${this.child(low.child).name}'s ${low.name} jar at ${usd(low.after)}. ${low.floor ? `It can't go below ${usd(low.floor)}.` : low.moved ? "Money moved to another jar can't be borrowed." : "It can't go below zero."}`, 409);
        if (dry) throw undo;
      });
    } catch (e) { if (e !== undo) throw e; }
    return out;
  }
  // Is an imported entry with this key still in effect?
  imported(base) {
    return !!this.one('SELECT 1 FROM ledger l JOIN imports i ON i.id = l.batch AND i.undone = 0 WHERE l.schedule_key >= ? AND l.schedule_key < ? AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses = l.grp) LIMIT 1', base + '#', base + '$');
  }
  // Every imported entry still in effect for one account in the other app.
  account(label) {
    const start = `imp:${label}|`;
    return this.all('SELECT l.day, l.amount, l.schedule_key AS k FROM ledger l JOIN imports i ON i.id = l.batch AND i.undone = 0 WHERE l.schedule_key >= ? AND l.schedule_key < ? AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses = l.grp)', start, `imp:${label}}`)
      .map((r) => ({ day: r.day, amount: r.amount, base: r.k.slice(0, r.k.lastIndexOf('#')), fix: r.k.startsWith(start + 'opening#') }));
  }
  // Keys are never reused, even after an undo, so number each attempt.
  freshKey(base) { return `${base}#${this.one('SELECT COUNT(*) AS n FROM ledger WHERE schedule_key >= ? AND schedule_key < ?', base + '#', base + '$').n + 1}`; }

  shares(a, keys) {
    const s = a.split && typeof a.split === 'object' ? a.split : {}, v = keys.map((k) => (Object.hasOwn(s, k) ? s[k] : 0));
    if (Object.keys(s).some((k) => !keys.includes(k)) || v.some((n) => !Number.isInteger(n) || n < 0) || v.reduce((x, y) => x + y, 0) !== 100) no('The jars must add up to 100%.');
    return v;
  }
  // Monthly interest for some or all of a child's jars. Any that aren't mentioned stay as they are.
  setRates(child, rates = {}) {
    const keys = this.jars(child).map((j) => j.key);
    if (!rates || typeof rates !== 'object') no('Interest must be between 0 and 100%.');
    for (const [key, r] of Object.entries(rates)) {
      if (!keys.includes(key)) no('Pick a jar.');
      if (typeof r !== 'number' || !(r >= 0 && r <= 100)) no('Interest must be between 0 and 100%.');
      this.run('UPDATE jars SET rate = ? WHERE child = ? AND key = ?', r, child, key);
    }
  }
  plan(a) {
    // Forms from before each jar had its own interest. Saving one would lose what was typed.
    if (a.rate !== undefined) no('Dimbledime was updated while this was open. Close it, reload the page and try again.', 409);
    if (!Number.isInteger(a.weekday) || a.weekday < 0 || a.weekday > 6) no('Pick a day.');
    const debt = a.debt ?? 0, debtRate = a.debtRate ?? 0;
    if (typeof debtRate !== 'number' || !(debtRate >= 0 && debtRate <= 100)) no('Interest on money owed must be between 0 and 100%.');
    return [cents(a.allowance, 0), a.weekday, a.monthly ? 1 : 0, cents(debt, 0), debtRate];
  }
  addUser(role, a, pass) {
    const username = text(a.username, 'Username', 40);
    if (!/^[\w.-]+$/.test(username)) no('Usernames can use letters, numbers, dots, dashes and underscores.');
    if (this.one('SELECT 1 FROM users WHERE username = ?', username)) no('That username is taken.', 409);
    return Number(this.run('INSERT INTO users (role, username, name, pass) VALUES (?,?,?,?)', role, username, text(a.name, 'Name', 40), pass).lastInsertRowid);
  }

  archive(user) { this.run('UPDATE users SET active = 0 WHERE id = ?', user); endAllSessions(this.db, user); endAssistants(this.db, { user }); clearGuard(this.db, user); }

  act(me, action, a = {}, pass) {
    const rule = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : no('Unknown action.', 404);
    if (!rule.who.includes(me.role)) no('Only a parent can do that.', 403);
    this.catchUp();
    return tx(this.db, () => rule.run(this, me, a, pass));
  }
}

// A child may only act on their own records.
const own = (b, me, v) => { const k = b.child(v); if (me.role === 'child' && k.id !== me.id) no('Child not found.', 404); return k; };
const P = ['parent'], C = ['child'], BOTH = ['parent', 'child'];
// One turn at a chore, with the chore's details.
const turn = (b, a, st) => {
  const c = b.one('SELECT * FROM turns WHERE id = ?', id(a.id)) || no('Chore not found.', 404);
  if (!st.includes(c.status)) no('Someone already handled that.', 409);
  if (a.seen !== seenTurn(c)) no(CHANGED, 409);
  return c;
};
const plan = (b, v) => b.one('SELECT * FROM chores WHERE id = ? AND active = 1', id(v)) || no('Chore not found.', 404);
const turnIs = (b, c, status) => { b.run('UPDATE turns SET status = ?, closed = ?, rev = rev + 1 WHERE id = ?', status, ['paid', 'missed'].includes(status) ? b.today() : null, c.id); b.deal(); };
const month = (v) => (v === null || v === undefined ? null : Number.isInteger(v) && v >= 1 && v <= 12 ? v : no('Pick a month.'));
// Checks what a parent entered for a chore. "kids" starts with whoever has it now.
const chorePlan = (b, a) => {
  const every = a.every ?? (a.weekly ? 'week' : 'once'), kids = [...new Set(Array.isArray(a.kids) ? a.kids : [a.child])];
  if (!['once', 'days', 'week', 'month', 'need'].includes(every)) no('Pick how often.');
  if (!kids.length || kids.length > 12) no('Pick who does it.');
  kids.forEach((k) => b.child(k));
  if (every === 'once' && kids.length > 1) no('A one-time chore is for one child.');
  const days = every === 'days' ? a.days : 127, from = month(a.from), to = month(a.to);
  if (!Number.isInteger(days) || days < 1 || days > 127) no('Pick at least one day.');
  if ((from === null) !== (to === null)) no('Pick both months.');
  const c = { every, days, shift: 0, from_month: from, to_month: to };
  return { v: [text(a.title, 'Chore name'), cents(a.pay ?? 0, 0), cents(a.cost ?? 0, 0), every, days, from, to, every === 'once' ? 0 : -b.count(c, b.opens(c))], kids };
};
const setKids = (b, c, kids) => { b.run('DELETE FROM chore_kids WHERE chore = ?', c); kids.forEach((k, i) => b.run('INSERT INTO chore_kids (chore, pos, child) VALUES (?,?,?)', c, i, k)); };
const request = (b, v) => { const r = b.one('SELECT * FROM requests WHERE id = ?', id(v)); if (!r) no('Request not found.', 404); if (r.status !== 'waiting') no('Someone already handled that.', 409); b.child(r.child); return r; };
const answer = (b, r, status, paid, reply) => b.run('UPDATE requests SET status = ?, paid = ?, reply = ?, answered = ? WHERE id = ?', status, paid, note(reply, null), b.today(), r.id);
const ask = (b, v, st) => { const q = b.one('SELECT * FROM asks WHERE id = ?', id(v)) || no('Not found.', 404); if (!st.includes(q.status)) no('Someone already handled that.', 409); return q; };
const askEnds = (b, i, status) => b.run('UPDATE asks SET status = ?, answered = ? WHERE id = ?', status, b.today(), i);
// A jar's form says what it started from, so it can't undo a change someone made meanwhile.
const unchanged = (j, seen) => { if (['name', 'color', 'rate'].some((x) => seen?.[x] !== j[x])) no(`${j.name} changed since you opened this. Close it, reload the page and try again.`, 409); };
const sentToday = (b, k) => b.one("SELECT COALESCE(-SUM(amount),0) AS c FROM ledger WHERE child = ? AND by_user = ? AND kind = 'send' AND amount < 0 AND reverses IS NULL AND day = ?", k, k, b.today()).c;
// A child paying someone: at once if it's within the daily limit, otherwise a parent decides.
const childPays = (b, k, to, c, why, jar, askId = null) => {
  b.covers(k.id, jar, c);
  if (sentToday(b, k.id) + c <= b.setting('free_send')) { sent(b, k, to, c, why, jar, k.id); return { sent: true }; }
  b.run("INSERT INTO requests (child, kind, jar, to_user, amount, note, ask) VALUES (?,'send',?,?,?,?,?)", k.id, jar, to.id, c, why, askId);
  return { waiting: true };
};
const sent = (b, from, to, c, why, jar, by) => b.pay(from, jar, to, c, 'send', `To ${to.name}: ${why}`, `From ${from.name}: ${why}`, by);

const ACTIONS = {
  add: { who: P, run(b, me, a) { const k = b.child(a.child), c = cents(a.amount); b.post(k.id, a.jar === 'split' ? b.split(b.pcts(k.id), c) : { [b.jar(k.id, a.jar).key]: c }, note(a.note, 'Added money'), 'add', { by: me.id }); } },
  spend: { who: P, run(b, me, a) { const k = b.child(a.child), c = cents(a.amount), j = b.jar(k.id, a.jar).key; b.covers(k.id, j, c); b.post(k.id, { [j]: -c }, note(a.note, 'Spending'), 'spend', { by: me.id }); } },
  move: { who: BOTH, run(b, me, a) { const k = own(b, me, a.child), c = cents(a.amount), f = b.jar(k.id, a.from), t = b.jar(k.id, a.to); if (f.key === t.key) no('Pick two different jars.'); b.covers(k.id, f.key, c, false); b.post(k.id, { [f.key]: -c, [t.key]: c }, `Moved from ${f.name} to ${t.name}`, 'move', { by: me.id }); } },

  // Jars. Children can make, rename and close their own; only parents change the first three.
  addJar: { who: BOTH, run(b, me, a) {
    const k = own(b, me, a.child), name = text(a.name, 'Jar name', 24), have = b.jars(k.id);
    if (have.length >= MAX_JARS) no(`That's the most jars you can have (${MAX_JARS}). Close one first.`, 409);
    if (have.some((j) => j.name.toLowerCase() === name.toLowerCase())) no('There is already a jar with that name.', 409);
    if (!['save', 'spend', 'hustle'].includes(a.kind)) no('Pick what the jar is for.');
    const n = b.one('SELECT COUNT(*) AS n FROM jars WHERE child = ?', k.id).n;
    if (n >= 200) no('Too many jars have been made.', 409);
    // A new savings jar starts with what Save earns. Others start with none. Only a parent can choose.
    if (a.rate !== undefined && me.role !== 'parent') no('Only a parent can set interest.', 403);
    const key = 'jar' + (n + 1);
    b.run('INSERT INTO jars (child, key, name, color, kind, rate) VALUES (?,?,?,?,?,?)', k.id, key, name, color(a.color), a.kind, a.kind === 'save' ? have.find((j) => j.key === 'save').rate : 0);
    if (a.rate !== undefined) b.setRates(k.id, { [key]: a.rate });
  } },
  editJar: { who: BOTH, run(b, me, a) {
    const k = own(b, me, a.child), j = b.jar(k.id, a.jar), name = text(a.name, 'Jar name', 24);
    if (me.role === 'child' && FIRST.some(([key]) => key === j.key)) no('Only a parent can change that jar.', 403);
    if (b.jars(k.id).some((x) => x.key !== j.key && x.name.toLowerCase() === name.toLowerCase())) no('There is already a jar with that name.', 409);
    if (a.rate !== undefined && me.role !== 'parent') no('Only a parent can set interest.', 403);
    unchanged(j, a.seen);
    b.run('UPDATE jars SET name = ?, color = ? WHERE child = ? AND key = ?', name, color(a.color), k.id, j.key);
    if (a.rate !== undefined) b.setRates(k.id, { [j.key]: a.rate });
  } },
  closeJar: { who: BOTH, run(b, me, a) {
    const k = own(b, me, a.child), j = b.jar(k.id, a.jar);
    if (FIRST.some(([key]) => key === j.key)) no("The first three jars can't be closed.");
    if (b.balance(k.id, j.key)) no('Move the money out first.', 409);
    if (j.pct) no('A parent needs to take this jar out of the allowance split first.', 409);
    if (b.one("SELECT 1 FROM requests WHERE child = ? AND jar = ? AND status = 'waiting'", k.id, j.key)) no('A request for this jar is still waiting.', 409);
    if (b.one('SELECT 1 FROM goals WHERE child = ? AND jar = ?', k.id, j.key)) no('This jar still has a goal. Remove the goal first.', 409); // maybe added since the form was opened
    unchanged(j, a.seen);
    b.run('UPDATE jars SET active = 0 WHERE child = ? AND key = ?', k.id, j.key);
  } },

  // Payments between family members. Up to the family's daily limit they go straight through; above it, a parent decides.
  send: { who: C, run(b, me, a) {
    const k = b.child(me.id), to = b.person(a.to), c = cents(a.amount), j = b.jar(k.id, a.jar).key, why = text(a.note, 'What it is for');
    if (to.id === k.id) no('Pick someone else.');
    return childPays(b, k, to, c, why, j);
  } },
  // Asking someone for money, alone or as a split. A parent can ask children; children can ask anyone.
  askFor: { who: BOTH, run(b, me, a) {
    const ids = Array.isArray(a.people) ? [...new Set(a.people)] : [], why = text(a.note, 'What it is for'), c = cents(a.amount);
    if (!ids.length || ids.length > 12) no('Pick who to ask.');
    const people = ids.map((v) => b.person(v));
    if (people.some((p) => p.id === me.id)) no('Pick someone else.');
    if (me.role === 'parent' && people.some((p) => p.role === 'parent')) no('Pick a child.');
    if (b.one("SELECT COUNT(*) AS n FROM asks WHERE asker = ? AND status IN ('waiting','checking')", me.id).n + people.length > 20) no('You have asked for a lot already. Wait for some answers first.', 409);
    const n = people.length + (a.includeMe ? 1 : 0), share = a.split ? Math.floor(c / n) : c, spare = a.split && !a.includeMe ? c - share * n : 0; // when I'm in, I cover the odd cents
    if (share < 1) no('That is too small to split.');
    people.forEach((p, i) => b.run('INSERT INTO asks (asker, payer, amount, note, day) VALUES (?,?,?,?,?)', me.id, p.id, share + (i < spare ? 1 : 0), why, b.today()));
  } },
  payAsk: { who: BOTH, run(b, me, a) {
    const q = ask(b, a.id, ['waiting']); if (q.payer !== me.id) no('Not found.', 404);
    const to = b.person(q.asker); let r = { sent: true };
    if (me.role === 'child') r = childPays(b, b.child(me.id), to, q.amount, q.note, b.jar(me.id, a.jar).key, q.id);
    else b.post(b.child(to.id).id, { spend: q.amount }, `From ${me.name}: ${q.note}`, 'send', { by: me.id, other: me.id });
    if (r.waiting) b.run("UPDATE asks SET status = 'checking' WHERE id = ?", q.id); else askEnds(b, q.id, 'paid');
    return r;
  } },
  declineAsk: { who: BOTH, run(b, me, a) { const q = ask(b, a.id, ['waiting']); if (q.payer !== me.id) no('Not found.', 404); askEnds(b, q.id, 'declined'); } },
  cancelAsk: { who: BOTH, run(b, me, a) { const q = ask(b, a.id, ['waiting']); if (q.asker !== me.id && me.role !== 'parent') no('Not found.', 404); askEnds(b, q.id, 'cancelled'); } },
  nudge: { who: BOTH, run(b, me, a) { const q = ask(b, a.id, ['waiting']), t = b.today(); if (q.asker !== me.id) no('Not found.', 404); if (q.day === t || q.nudged === t) no('You can send one reminder a day, starting tomorrow.', 409); b.run('UPDATE asks SET nudged = ? WHERE id = ?', t, q.id); } },
  thank: { who: C, run(b, me, a) {
    const r = b.one("SELECT * FROM ledger WHERE grp = ? AND child = ? AND amount > 0 AND kind IN ('send','add') AND reverses IS NULL AND by_user IS NOT NULL LIMIT 1", String(a.grp), me.id) || no('Entry not found.', 404);
    b.run('INSERT OR IGNORE INTO thanks (grp, user) VALUES (?,?)', r.grp, me.id);
  } },
  transfer: { who: P, run(b, me, a) { const k = b.child(a.child), to = b.child(a.to); b.pay({ id: k.id }, b.jar(k.id, a.jar).key, { id: to.id, role: 'child' }, cents(a.amount), 'send', `To ${to.name}: ${note(a.note, 'transfer')}`, `From ${k.name}: ${note(a.note, 'transfer')}`, me.id); } },
  setNotice: { who: P, run(b, me, a) { b.run("INSERT INTO settings VALUES ('notice', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", JSON.stringify({ text: text(a.text, 'Note', 140), by: me.name, until: b.clock().getTime() + 86_400_000 })); } },
  clearNotice: { who: P, run(b) { b.run("DELETE FROM settings WHERE key = 'notice'"); } },
  setFreeSend: { who: P, run(b, me, a) { b.run("UPDATE settings SET value = ? WHERE key = 'free_send'", cents(a.amount, 0)); } },

  // Requests: spend my money, pay me back, or add money I earned and handed over.
  request: { who: C, run(b, me, a) {
    const kind = a.kind ?? 'spend', c = cents(a.amount), j = b.jar(me.id, a.jar).key, n = text(a.note, 'What it is');
    if (!['spend', 'back', 'earned'].includes(kind)) no('Pick what you are asking for.');
    if (kind === 'spend') b.covers(me.id, j, c);
    if (b.one("SELECT COUNT(*) AS n FROM requests WHERE child = ? AND status = 'waiting'", me.id).n >= 20) no('You have a lot waiting already. Ask a parent to look first.', 409);
    b.run('INSERT INTO requests (child, kind, jar, amount, note) VALUES (?,?,?,?,?)', me.id, kind, j, c, n);
  } },
  cancelRequest: { who: C, run(b, me, a) { const r = request(b, a.id); if (r.child !== me.id) no('Request not found.', 404); if (r.assistant) no('Only a parent can answer this one.', 403); b.run("UPDATE requests SET status = 'cancelled' WHERE id = ?", r.id); if (r.ask) b.run("UPDATE asks SET status = 'waiting' WHERE id = ?", r.ask); } },
  approveRequest: { who: P, run(b, me, a) {
    const r = request(b, a.id), c = a.amount === undefined ? r.amount : cents(a.amount);
    if (c > r.amount) no(`They asked for ${usd(r.amount)}. You can approve that much or less.`);
    if (r.kind === 'send') sent(b, b.child(r.child), b.person(r.to_user), c, r.note, r.jar, me.id);
    else if (r.kind === 'spend') { b.covers(r.child, r.jar, c); b.post(r.child, { [r.jar]: -c }, r.note, 'spend', { by: me.id, assistant: r.assistant, author: r.assistant }); }
    else b.post(r.child, { [r.jar]: c }, (r.assistant ? '' : r.kind === 'back' ? 'Paid back: ' : 'Earned: ') + r.note, 'add', { by: me.id, assistant: r.assistant, author: r.assistant });
    answer(b, r, 'approved', c, a.reply); if (r.ask) askEnds(b, r.ask, 'paid');
  } },
  declineRequest: { who: P, run(b, me, a) { const r = request(b, a.id); answer(b, r, 'declined', null, a.reply); if (r.ask) askEnds(b, r.ask, 'declined'); } },

  addChore: { who: P, run(b, me, a) {
    const { v, kids } = chorePlan(b, a);
    const c = Number(b.run('INSERT INTO chores (title, pay, cost, every, days, from_month, to_month, shift, assistant, author) VALUES (?,?,?,?,?,?,?,?,?,?)', ...v, b.via, b.via).lastInsertRowid);
    setKids(b, c, kids); b.deal();
  } },
  // The turn to do now follows the new plan. Work that is waiting, finished or late stays as it
  // was. So does work a parent just sent back, unless that child was taken off the chore.
  editChore: { who: P, run(b, me, a) {
    const c = plan(b, a.id), now = b.plans().find((x) => x.id === c.id);
    // Turns moved on, a child was archived or restored, or another parent saved first.
    if (a.seen !== now.seen) no(CHANGED, 409);
    const { v, kids } = chorePlan(b, a);
    if ([now.title, now.pay, now.cost, now.every, now.days, now.from, now.to, ...now.kids].join('\n') === [...v.slice(0, 7), ...kids].join('\n')) return; // nothing changed
    if (v[0] !== c.title) b.run('UPDATE chores SET author = NULL WHERE id = ?', c.id); // the name is a parent's words now, not an assistant's
    // Only the name, pay or cost: the rotation and whose turn it is stay exactly as they are.
    if ([now.every, now.days, now.from, now.to, ...now.kids].join() === [...v.slice(3, 7), ...kids].join()) {
      b.run('UPDATE chores SET title = ?, pay = ?, cost = ? WHERE id = ?', ...v.slice(0, 3), c.id);
      b.run("UPDATE turns SET title = ?, pay = ?, cost = ? WHERE chore = ? AND status = 'todo' AND extra IS NULL", ...v.slice(0, 3), c.id);
      return;
    }
    // Made one-time again after being something else, it's a new job, whatever was finished before.
    if (v[3] !== c.every) b.run("UPDATE turns SET key = key || '-' || id, loose = 1 WHERE chore = ? AND key = 'once' AND status <> 'todo'", c.id);
    b.run('UPDATE chores SET title=?, pay=?, cost=?, every=?, days=?, from_month=?, to_month=?, shift=? WHERE id=?', ...v, c.id);
    // An archived child isn't on the form. They keep their place if the order is the same, and go last if it isn't.
    const all = b.all('SELECT k.child, u.active FROM chore_kids k JOIN users u ON u.id = k.child WHERE k.chore = ? ORDER BY k.pos', c.id), i = all.findIndex((x) => x.child === kids[0]), turned = [...all.slice(i), ...all.slice(0, i)];
    const same = i >= 0 && turned.filter((x) => x.active).map((x) => x.child).join() === kids.join();
    setKids(b, c.id, v[3] === 'once' ? kids : same ? turned.map((x) => x.child) : [...kids, ...all.filter((x) => !x.active).map((x) => x.child)]);
    b.run("DELETE FROM turns WHERE chore = ? AND status = 'todo' AND (extra IS NULL OR extra <= ?)", c.id, b.today());
    for (const k of now.kids) if (!kids.includes(k)) b.run("DELETE FROM turns WHERE chore = ? AND status = 'todo' AND child = ?", c.id, k);
    // Whoever was picked has it now, even if someone else already did this week's or was sent back to finish it.
    const t = b.today(), n = plan(b, c.id), key = n.every === 'need' ? null : b.period(n, t)?.key, from = b.week(t).start;
    // Given back to a child who already did this one, their work counts again, so fixing a slip asks nobody to do it twice.
    if (key) {
      b.run("UPDATE turns SET key = key || '-' || id, loose = 1 WHERE chore = ? AND key = ? AND child <> ?", c.id, key, kids[0]);
      if (n.every === c.every) b.run("UPDATE OR IGNORE turns SET key = ?, loose = 0 WHERE id = (SELECT MAX(id) FROM turns WHERE chore = ? AND child = ? AND title = ? AND key = ? || '-' || id)", key, c.id, kids[0], n.title, key);
    }
    if (n.every === 'need') {
      b.run("UPDATE turns SET loose = 1 WHERE chore = ? AND every = 'need' AND status IN ('todo','waiting') AND child <> ? AND day >= ?", c.id, kids[0], from);
      b.run("UPDATE turns SET loose = 0 WHERE id = (SELECT MAX(id) FROM turns WHERE chore = ? AND every = 'need' AND status IN ('todo','waiting') AND child = ? AND title = ? AND day >= ?)", c.id, kids[0], n.title, from);
    }
    b.deal();
  } },
  removeChore: { who: P, run(b, me, a) { const c = plan(b, a.id); if (a.seen !== b.plans().find((x) => x.id === c.id).seen) no(CHANGED, 409); b.run('UPDATE chores SET active = 0 WHERE id = ?', c.id); b.run("DELETE FROM turns WHERE chore = ? AND status = 'todo' AND extra IS NULL", c.id); } },
  // The turns going on now end when they were going to. The next ones run 7 to 13 days, to land on the new day. Never
  // under a week, or a chore done on certain days could have none of them in it, and that child would miss their turn.
  setWeekDay: { who: P, run(b, me, a) {
    if (!Number.isInteger(a.day) || a.day < 0 || a.day > 6) no('Pick a day.');
    // Out of season, what has to stay the same is who goes first when it opens.
    const { n, end } = b.week(), all = b.all('SELECT * FROM chores WHERE active = 1').map((c) => ({ c, was: b.count(c, b.opens(c)) }));
    b.run("UPDATE settings SET value = ? WHERE key = 'week_day'", a.day);
    let d = plus(end, 7); while (parse(d).getDay() !== a.day) d = plus(d, 1);
    b.run('DELETE FROM turn_days WHERE n > ?', n); b.run('INSERT INTO turn_days VALUES (?,?), (?,?)', n + 1, end, n + 2, d);
    for (const { c, was } of all) b.run('UPDATE chores SET shift = shift + ? WHERE id = ?', was - b.count(c, b.opens(c)), c.id);
  } },
  finishChore: { who: C, run(b, me, a) { if (b.one('SELECT child FROM turns WHERE id = ?', id(a.id))?.child !== me.id) no('Chore not found.', 404); turnIs(b, turn(b, a, ['todo']), 'waiting'); b.run('UPDATE turns SET assistant = ? WHERE id = ?', b.via, a.id); } },
  // Sent back, the same child has through tomorrow to finish it, even if its time has run out or turns have changed.
  redoChore: { who: P, run(b, me, a) { const c = turn(b, a, ['waiting']); b.child(c.child); b.run('UPDATE turns SET extra = ? WHERE id = ?', plus(b.today(), 2), c.id); turnIs(b, c, 'todo'); } },
  approveChore: { who: P, run(b, me, a) { const c = turn(b, a, ['waiting']), from = b.one('SELECT assistant, author FROM chores WHERE id = ?', c.chore); b.post(c.child, b.split(b.pcts(b.child(c.child).id), c.pay), 'Chore: ' + c.title, 'chore', { by: me.id, assistant: c.assistant ?? from.assistant, author: from.author }); turnIs(b, c, 'paid'); } },
  // The child pays whoever did it instead: a brother or sister, or a parent. $0 just marks it missed.
  missChore: { who: P, run(b, me, a) {
    const c = turn(b, a, ['todo', 'waiting', 'late']), k = b.child(c.child), amount = cents(a.amount, 0), to = a.to ? b.child(a.to) : null;
    if (to?.id === k.id) no('Pick someone else.');
    if (amount) b.pay(k, b.jar(k.id, a.jar).key, to ? { id: to.id, role: 'child' } : { id: me.id, role: 'parent' }, amount, 'missed', 'Missed chore: ' + c.title, `Did ${k.name}'s chore: ${c.title}`, me.id);
    turnIs(b, c, 'missed');
  } },

  addGoal: { who: BOTH, run(b, me, a) { const k = own(b, me, a.child), j = b.jar(k.id, a.jar ?? 'save'); b.run('INSERT INTO goals (child, jar, name, target, assistant) VALUES (?,?,?,?,?)', k.id, j.key, text(a.name, 'Goal name'), cents(a.target), b.via); } },
  removeGoal: { who: BOTH, run(b, me, a) { const g = b.one('SELECT * FROM goals WHERE id = ?', id(a.id)) || no('Goal not found.', 404); own(b, me, g.child); b.run('DELETE FROM goals WHERE id = ?', g.id); } },
  undo: { who: P, run(b, me, a) {
    const rows = b.all('SELECT * FROM ledger WHERE grp = ? ORDER BY id', String(a.grp));
    if (!rows.length) no('Entry not found.', 404);
    const kids = [...new Set(rows.map((r) => r.child))], grp = randomUUID();
    kids.forEach((k) => b.child(k));
    if (rows[0].reverses) no("An undo can't be undone. Add a new entry instead.");
    if (b.one('SELECT 1 FROM ledger WHERE reverses = ?', rows[0].grp)) no('That was already undone.', 409);
    if (rows[0].batch && b.one('SELECT undone FROM imports WHERE id = ?', rows[0].batch).undone) no('That whole import was already undone.', 409);
    if (rows[0].kind === 'import move') no('This is one side of a move between two jars, so undoing it alone would change the total. Use Move to put the money where it belongs, or undo the whole import.', 409);
    for (const r of rows) if (r.amount > 0) b.canUndo(r.child, r.jar, r.amount, r, rows.some((x) => x.child === r.child && x.amount < 0));
    for (const k of kids) {
      const theirs = rows.filter((r) => r.child === k);
      for (const r of theirs) b.run('UPDATE jars SET active = 1 WHERE child = ? AND key = ?', k, r.jar); // money can't land in a closed jar
      b.post(k, Object.fromEntries(theirs.map((r) => [r.jar, -r.amount])), 'Undo: ' + theirs[0].note, theirs[0].kind, { by: me.id, reverses: rows[0].grp, grp, author: theirs[0].author });
    }
  } },
  // Takes back a whole import with one opposite entry per jar.
  undoImport: { who: P, run(b, me, a) {
    const m = b.one('SELECT * FROM imports WHERE id = ?', id(a.id)) || no('Import not found.', 404), grp = randomUUID();
    if (m.undone) no('That was already undone.', 409);
    // A later import of the same account was worked out on top of this one.
    const newer = b.one('SELECT i.file FROM import_accounts a JOIN import_accounts z ON z.account = a.account AND z.batch > a.batch JOIN imports i ON i.id = z.batch AND i.undone = 0 WHERE a.batch = ? ORDER BY i.id DESC LIMIT 1', m.id);
    if (newer) no(`Undo the newer import first: ${newer.file}.`, 409);
    const sums = b.all('SELECT child, jar, SUM(amount) AS c FROM ledger l WHERE batch = ? AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses = l.grp) GROUP BY child, jar', m.id);
    for (const s of sums) if (s.c > 0) b.canUndo(s.child, s.jar, s.c, { batch: m.id }, sums.some((x) => x.child === s.child && x.c < 0));
    for (const s of sums) if (s.c) { b.run('UPDATE jars SET active = 1 WHERE child = ? AND key = ?', s.child, s.jar); b.post(s.child, { [s.jar]: -s.c }, 'Undo: import of ' + m.file, 'import', { by: me.id, reverses: 'import:' + m.id, grp, batch: m.id }); }
    b.run('UPDATE imports SET undone = 1 WHERE id = ?', m.id);
  } },
  addChild: { who: P, run(b, me, a, pass) { 
    const p = b.plan(a), s = b.shares(a, FIRST.map(([k]) => k)), c = b.addUser('child', a, pass), t = b.today();
    b.run('INSERT INTO plans (child, allowance, weekday, monthly, debt, debt_rate, next_allowance, next_interest) VALUES (?,?,?,?,?,?,?,?)', c, ...p, nextPay(t, a), nextMonth(t));
    FIRST.forEach(([key, name, col], i) => b.run('INSERT INTO jars (child, key, name, color, kind, pct) VALUES (?,?,?,?,?,?)', c, key, name, col, key, s[i]));
    b.setRates(c, a.rates);
  } },
  editChild: { who: P, run(b, me, a, pass) {
    const k = b.child(a.child);
    if (a.seen !== b.seenChild(k.id)) no(`${k.name}'s settings changed since you opened this. Close it and open it again.`, 409);
    const p = b.plan(a), keys = b.jars(k.id).filter((j) => j.kind !== 'hustle').map((j) => j.key), s = b.shares(a, keys);
    b.run('UPDATE users SET name = ? WHERE id = ?', text(a.name, 'Name', 40), k.id);
    b.run('UPDATE plans SET allowance=?, weekday=?, monthly=?, debt=?, debt_rate=?, next_allowance=? WHERE child=?', ...p, p[2] === k.monthly && (p[2] || a.weekday === k.weekday) ? k.next_allowance : nextPay(b.today(), a), k.id);
    keys.forEach((key, i) => b.run('UPDATE jars SET pct = ? WHERE child = ? AND key = ?', s[i], k.id, key));
    b.setRates(k.id, a.rates);
    if (pass) { b.run('UPDATE users SET pass = ? WHERE id = ?', pass, k.id); endAllSessions(b.db, k.id); clearGuard(b.db, k.id); }
  } },
  // Their unfinished turns go to the next child, or wait for them to come back. Nothing late follows them. Finished
  // work a parent hasn't approved is kept for when they return, and doesn't hold up the others.
  archiveChild: { who: P, run(b, me, a) {
    const k = b.child(a.child).id; b.archive(k);
    b.run("DELETE FROM turns WHERE child = ? AND status = 'todo'", k); b.run("UPDATE turns SET status = 'missed' WHERE child = ? AND status = 'late'", k); b.deal();
  } },
  archiveParent: { who: P, run(b, me, a) {
    if (id(a.id) === me.id) no("You can't archive yourself. Ask another parent.");
    b.archive((b.one("SELECT id FROM users WHERE id = ? AND role = 'parent' AND active = 1", a.id) || no('Parent not found.', 404)).id);
  } },
  // Allowance starts again from today. Weeks spent archived aren't paid.
  restore: { who: P, run(b, me, a) {
    const u = b.one('SELECT id, role FROM users WHERE id = ? AND active = 0', id(a.id)) || no('Not found.', 404), t = b.today();
    b.run('UPDATE users SET active = 1 WHERE id = ?', u.id); b.deal();
    if (u.role === 'child') b.run('UPDATE plans SET next_allowance = ?, next_interest = ? WHERE child = ?', nextPay(t, b.child(u.id)), nextMonth(t), u.id);
  } },
  addParent: { who: P, run(b, me, a, pass) { b.addUser('parent', a, pass); } },
};
// Actions that set someone's password; "maybe" means only when one was typed.
export const SETS_PASSWORD = { addChild: 'child', editChild: 'maybe', addParent: 'parent' };
