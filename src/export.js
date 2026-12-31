// Lets a family take its records with it: a spreadsheet of the history, or a copy of everything.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanCopy } from './db.js';

const TYPES = { allowance: 'Allowance', interest: 'Interest', debt: 'Interest owed', add: 'Money in', spend: 'Spending', move: 'Move', send: 'Payment', chore: 'Chore', missed: 'Missed chore', import: 'Imported', 'import move': 'Imported move', old: 'Earlier entry' };
const HEAD = ['Date', 'Child', 'Jar', 'Description', 'Amount', 'Balance', 'Type', 'Entered by'];
// Spreadsheets run a cell that starts like a formula, and children type some of these. An apostrophe makes it plain text.
// Some set-ups split cells at semicolons, tabs or line breaks even inside quotes, so what follows one is treated the same.
const words = (v) => `"${String(v).replace(/(^|[;\t\r\n|])(?=[\s"']*[=+\-@＝＋－＠])/g, "$1'").replaceAll('"', '""')}"`;
const money = (c) => (c < 0 ? '-' : '') + Math.floor(Math.abs(c) / 100) + '.' + String(Math.abs(c) % 100).padStart(2, '0');

// The import tells accounts apart by these names, so two children, or a jar and a closed one before it, never share one.
function labels(db) {
  const taken = new Set(), kids = new Map(), jars = new Map(), plain = (...l) => l.map((x) => words(x).slice(1, -1)).join(' / ').toLowerCase().replace(/\s+/g, ' ');
  const pick = (base, extra, key) => { let t = base, n = 2; while (taken.has(key(t))) { t = n === 2 && extra ? `${base} (${extra})` : `${base} (${n})`; n++; } taken.add(key(t)); return t; };
  for (const u of db.prepare("SELECT id, name, username FROM users WHERE role = 'child' ORDER BY id").all()) kids.set(u.id, pick(u.name, u.username, (t) => plain(t)));
  for (const j of db.prepare('SELECT child, key, name FROM jars ORDER BY child, rowid').all()) jars.set(`${j.child}|${j.key}`, pick(j.name, null, (t) => plain(kids.get(j.child), t)));
  return { child: (r) => kids.get(r.child), jar: (r) => jars.get(`${r.child}|${r.jar}`) };
}

// Every entry in date order, with that jar's balance after it. A parent gets every child, archived ones too.
// A child gets only their own.
export function historyCsv(db, me) {
  const rows = db.prepare(`SELECT l.day, l.child, l.jar, l.note, l.amount, SUM(l.amount) OVER (PARTITION BY l.child, l.jar ORDER BY l.day, l.id) AS after, l.kind, l.reverses, b.name AS by, x.name AS assistant
    FROM ledger l LEFT JOIN users b ON b.id = l.by_user LEFT JOIN assistants x ON x.id = l.assistant WHERE (? OR l.child = ?) ORDER BY l.day, l.id`).all(me.role === 'parent' ? 1 : 0, me.id);
  const name = labels(db), lines = rows.map((r) => [r.day, words(name.child(r)), words(name.jar(r)), words(r.note), money(r.amount), money(r.after), words(r.reverses ? 'Undo' : TYPES[r.kind] ?? r.kind), words(r.assistant ? `${r.by}, through ${r.assistant}` : r.by ?? 'Automatic')]);
  return '\uFEFF' + [HEAD, ...lines].map((l) => l.join(',')).join('\r\n') + '\r\n'; // the first character tells Excel it's UTF-8
}

// The same kind of copy as the daily ones, for a parent to download. It's built in the system's temporary folder, which is
// memory in the container, so it still works when the data disk is full.
export function backupCopy(db) {
  const dir = mkdtempSync(join(tmpdir(), 'dimbledime-backup-')), file = join(dir, 'copy.db'); // only this account can open the folder
  try { cleanCopy(db, file); return readFileSync(file); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
