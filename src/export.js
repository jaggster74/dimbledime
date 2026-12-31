// Lets a family take its records with it: a spreadsheet of the history, or a copy of everything.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanCopy } from './db.js';

const TYPES = { allowance: 'Allowance', interest: 'Interest', debt: 'Interest owed', add: 'Money in', spend: 'Spending', move: 'Move', send: 'Payment', chore: 'Chore', missed: 'Missed chore', import: 'Imported', 'import move': 'Imported move', old: 'Earlier entry' };
const HEAD = ['Date', 'Child', 'Jar', 'Description', 'Amount', 'Balance', 'Type', 'Entered by'];
// Spreadsheets run a cell that starts like a formula, and children type some of these. An apostrophe makes it plain text.
// Some set-ups split cells at semicolons, tabs or line breaks even inside quotes, so what follows one is treated the same.
const words = (v) => `"${String(v).replace(/(^|[;\t\r\n|])(?=\s*[=+\-@＝＋－＠])/g, "$1'").replaceAll('"', '""')}"`;
const money = (c) => (c < 0 ? '-' : '') + Math.floor(Math.abs(c) / 100) + '.' + String(Math.abs(c) % 100).padStart(2, '0');

// Every entry in date order, with that jar's balance after it. A parent gets every child, archived ones too.
// A child gets only their own.
export function historyCsv(db, me) {
  const rows = db.prepare(`SELECT l.day, u.name AS child, j.name AS jar, l.note, l.amount, SUM(l.amount) OVER (PARTITION BY l.child, l.jar ORDER BY l.day, l.id) AS after, l.kind, l.reverses, b.name AS by, x.name AS assistant
    FROM ledger l JOIN users u ON u.id = l.child JOIN jars j ON j.child = l.child AND j.key = l.jar LEFT JOIN users b ON b.id = l.by_user LEFT JOIN assistants x ON x.id = l.assistant WHERE (? OR l.child = ?) ORDER BY l.day, l.id`).all(me.role === 'parent' ? 1 : 0, me.id);
  const lines = rows.map((r) => [r.day, words(r.child), words(r.jar), words(r.note), money(r.amount), money(r.after), words(r.reverses ? 'Undo' : TYPES[r.kind] ?? r.kind), words(r.assistant ? `${r.by}, through ${r.assistant}` : r.by ?? 'Automatic')]);
  return '\uFEFF' + [HEAD, ...lines].map((l) => l.join(',')).join('\r\n') + '\r\n'; // the first character tells Excel it's UTF-8
}

// The same kind of copy as the daily ones, for a parent to download. It's built in the system's temporary folder, which is
// memory in the container, so it still works when the data disk is full.
export function backupCopy(db) {
  const dir = mkdtempSync(join(tmpdir(), 'dimbledime-backup-')), file = join(dir, 'copy.db'); // only this account can open the folder
  try { cleanCopy(db, file); return readFileSync(file); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
