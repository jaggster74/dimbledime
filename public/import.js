// Reads a history file from another app. No screens here, so it can be tested on its own.

// Splits CSV text into rows, allowing quotes, line breaks inside quotes, and commas, semicolons or tabs.
export function parseCsv(input) {
  const s = input.replace(/^\uFEFF/, ''), first = s.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const sep = [',', ';', '\t'].map((c) => [first.split(c).length, c]).sort((a, b) => b[0] - a[0])[0][1];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c !== '"') cell += c; else if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
    else if (c === '"' && !cell.trim()) { q = true; cell = ''; }
    else if (c === sep) { row.push(cell.trim()); cell = ''; }
    else if (c === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  row.push(cell.trim()); rows.push(row);
  return rows.filter((r) => r.some(Boolean));
}

const NAMES = {
  date: [/^(transaction |post(ed)? |created |entry )?date$/, /date/, /^when$/, /^day$/],
  note: [/^description$/, /desc/, /memo|note|detail|comment|reason|payee|merchant/, /^name$/],
  amount: [/^(transaction )?amount( \(.*\))?$/, /^(?!.*declin).*amount/, /^value$/],
  credit: [/^credits?\b/, /deposit|money in|^in$/], debit: [/^debits?\b/, /withdraw|money out|^out$/],
  balance: [/^(running |ending |new )?balance$/, /balance/],
  account: [/^account( name)?$/, /account|card|jar|bucket/], person: [/^(family )?member( name)?$/, /member|child|kid|person|owner|user|cardholder/],
  type: [/^(transaction )?type$/, /type|credit\/debit|dr\/cr/],
  status: [/^(transaction )?status$/, /status/],
};
export const FIELDS = Object.keys(NAMES);

// Finds the heading row and guesses which column is which. Returns column numbers, or -1.
export function readTable(rows) {
  const score = (r) => r.filter((c) => c && c.length < 40 && Object.values(NAMES).some((l) => l.some((x) => x.test(c.toLowerCase())))).length;
  let at = 0; rows.slice(0, 25).forEach((r, i) => { if (score(r) > score(rows[at])) at = i; });
  const head = rows[at] ?? [], body = rows.slice(at + 1), low = head.map((h) => h.toLowerCase().trim()), used = new Set(), map = {};
  const has = (i, ok) => { const v = body.slice(0, 40).map((r) => r[i]).filter(Boolean); return !v.length || v.filter((x) => ok(x) !== null).length >= v.length * 0.6; };
  for (const f of ['date', 'credit', 'debit', 'balance', 'amount', 'person', 'account', 'type', 'status', 'note']) {
    const fits = (i) => !used.has(i) && (f === 'date' ? has(i, (x) => readDate(x) ?? readDate(x, true)) : ['amount', 'credit', 'debit', 'balance'].includes(f) ? has(i, readCents) : true);
    let i = -1; for (const x of NAMES[f]) { i = low.findIndex((h, n) => x.test(h) && fits(n)); if (i >= 0) break; }
    if (i >= 0) used.add(i); map[f] = i;
  }
  if ((map.credit < 0) !== (map.debit < 0)) { map.credit = map.debit = -1; }
  if (map.credit >= 0) map.amount = -1;
  return { head, body, map };
}

// "$1,234.56", "-5", "(5.00)", "5.00-", "+3" as whole cents. null if it isn't an amount.
export function readCents(v) {
  const t = String(v ?? '').replace(/[\s$£€]|USD/gi, ''), m = /^(\()?([+\-−–])?\$?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(-)?(\))?$/.exec(t);
  if (!m || !!m[1] !== !!m[5]) return null;
  const c = Math.round(Number(m[3].replaceAll(',', '')) * 100);
  return m[1] || (m[2] && m[2] !== '+') || m[4] ? -c || 0 : c;
}

const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Any usual way of writing a date, as YYYY-MM-DD. null if it isn't one.
export function readDate(v, dayFirst = false) {
  const t = String(v ?? '').trim(); let m, y, mo, d;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/.exec(t))) [, y, mo, d] = m;
  else if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(t))) { y = m[3]; [mo, d] = dayFirst ? [m[2], m[1]] : [m[1], m[2]]; }
  else if ((m = /^(?:[a-z]{3,9},?\s+)?([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(t))) [, mo, d, y] = m;
  else if ((m = /^(?:[a-z]{3,9},?\s+)?(\d{1,2})[\s-]([a-z]{3,9})\.?,?[\s-](\d{4}|\d{2})(?!\d)/i.exec(t))) [, d, mo, y] = m;
  else return null;
  if (/[a-z]/i.test(mo)) mo = MON.indexOf(mo.slice(0, 3).toLowerCase()) + 1;
  y = Number(y) + (String(y).length === 2 ? 2000 : 0); mo = Number(mo); d = Number(d);
  const x = new Date(Date.UTC(y, mo - 1, d));
  return mo && x.getUTCMonth() === mo - 1 && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : null;
}

// Long numbers are never kept: only the last four digits, plus a scramble of the rest so two still differ.
const scramble = (t) => { let h = 5381n; for (const c of t) h = (h * 1099511628211n + BigInt(c.codePointAt(0))) & 0xffffffffffffn; return h.toString(36); };
// What makes an account itself: its own words in the file and nothing else, so it's the same whichever files are loaded.
const accountId = (person, raw) => [person, raw].filter(Boolean).join(' / ').toLowerCase().replace(/\s+/g, ' ').trim().replace(/\d{5,}/g, (d) => `${d.slice(-4)}~${scramble(d)}`);
// FamZoo writes accounts as "Clothes [IOU] (Maya)" and "Maya's Card [***1234] (Maya)".
function accountName(raw) {
  const m = /^(.*?)\s*\[([^\]]*)\]\s*\(([^()]*)\)$/.exec(raw), short = (t) => t.replace(/\d*(\d{4})(?!\d)/g, (d, l) => (d.length > 4 ? `..${l}` : d));
  const card = /(?:\*+|[•]+|[xX]{2,})\s*\d{2,}/.test(m ? m[2] : raw), type = !m || /^iou$/i.test(m[2].trim()) ? '' : ` (${card ? 'card ..' + m[2].replace(/\D/g, '').slice(-4) : short(m[2].trim())})`;
  return { person: m ? m[3].trim() : '', name: m ? m[1].trim() + type : short(raw), card };
}
const clean = (s) => s.toLowerCase().trim();
const START = /^(start(ing)?|opening) balance$/i;

// Turns the table into entries grouped by account, oldest first. "bad" lists rows that couldn't be read,
// and "still" counts rows that moved no money, such as declined purchases. "files" names the file each row came from.
export function readEntries({ body, map, files }) {
  const get = (r, f) => (map[f] >= 0 ? r[map[f]] ?? '' : ''), dates = body.map((r) => get(r, 'date'));
  const dayFirst = dates.some((x) => readDate(x) === null && readDate(x, true) !== null) && !dates.some((x) => readDate(x, true) === null && readDate(x) !== null);
  const kinds = new Map();
  for (const r of body) {
    const p = get(r, 'person'), raw = get(r, 'account'), acc = accountName(raw), person = p || acc.person;
    kinds.set(JSON.stringify([p, raw]), { id: accountId(p, raw), person, card: acc.card, label: [person, acc.name].filter(Boolean).join(' / ') });
  }
  const accounts = new Map(), bad = []; let still = 0;
  // Trust the signs in the file. Only when nothing is negative can the type say which way money went.
  const unsigned = !body.some((r) => readCents(get(r, 'amount')) < 0);
  body.forEach((r, n) => {
    const day = readDate(get(r, 'date'), dayFirst), file = files?.[n] ?? ''; let c;
    if (map.credit >= 0) { const i = readCents(get(r, 'credit') || '0'), o = readCents(get(r, 'debit') || '0'); c = i === null || o === null ? null : Math.abs(i) - Math.abs(o); }
    else { c = readCents(get(r, 'amount')); if (unsigned && c > 0 && /debit|withdraw|purchase|charge|penalt|\bdr\b|\bout\b/i.test(get(r, 'type'))) c = -c; }
    if (!day || c === null) return void bad.push(r.join(', ').slice(0, 90));
    const who = kinds.get(JSON.stringify([get(r, 'person'), get(r, 'account')])), text = get(r, 'note').replace(/\s+/g, ' '), label = who.label || file || 'This file', id = who.id || `file:${file}`;
    const add = () => accounts.get(id) ?? accounts.set(id, { id, label, unnamed: !who.id, person: who.person, card: who.card, interest: false, start: null, files: new Map() }).get(id);
    // A starting balance isn't an entry. It says what was there before the first one. With several files, the earliest counts.
    if (START.test(get(r, 'type')) || START.test(text)) { const x = add(); if (!x.start || day < x.start.day) x.start = { day, c }; return; }
    if (!c || /declin|fail|void|cancel/i.test(get(r, 'status'))) return void still++;
    const x = add();
    // A move between one child's own accounts isn't money coming in or going out.
    const own = !!x.person && clean(/^Transfer (?:to|from) .+? for ([^:]+)(?::|$)/i.exec(text)?.[1] ?? '') === clean(x.person);
    if (/interest/i.test(get(r, 'type')) && c > 0) x.interest = true;
    if (!x.files.has(file)) x.files.set(file, []);
    x.files.get(file).push({ day, c, note: text.replace(/:\s*$/, '').slice(0, 200), own, bal: readCents(get(r, 'balance')) });
  });
  const chain = (l) => l.filter((x, i) => i && x.bal !== null && x.bal === l[i - 1].bal + x.c).length;
  for (const a of accounts.values()) {
    const seen = new Set(), all = [];
    for (const rows of a.files.values()) {
      const days = rows.map((x) => x.day), up = days.filter((x, i) => i && x > days[i - 1]).length, down = days.filter((x, i) => i && x < days[i - 1]).length;
      if (down > up || (down === up && chain([...rows].reverse()) > chain(rows))) rows.reverse();
      // The same entry in two overlapping files is one entry. Twins inside one file are two.
      const nth = new Map();
      for (const x of rows) { const k = JSON.stringify([x.day, x.c, x.note]), n = (nth.get(k) ?? 0) + 1; nth.set(k, n); if (!seen.has(k + n)) { seen.add(k + n); all.push(x); } }
    }
    delete a.files;
    a.rows = all.map((x, i) => [x, i]).sort((p, q) => (p[0].day < q[0].day ? -1 : p[0].day > q[0].day ? 1 : p[1] - q[1])).map(([x]) => x);
    a.sum = a.rows.reduce((s, x) => s + x.c, a.start?.c ?? 0);
    a.end = a.rows.at(-1)?.bal ?? (a.start ? a.sum : null);
    a.lines = a.rows.length < 2 || a.rows.some((x) => x.bal === null) ? null : chain(a.rows) === a.rows.length - 1;
  }
  // Names that look the same on screen are shown in full. This is only for reading; the id is what counts.
  const same = (l) => [...accounts.values()].filter((a) => a.label.toLowerCase() === l.toLowerCase()).length > 1;
  for (const a of [...accounts.values()].filter((x) => same(x.label))) a.full = a.id;
  for (const a of accounts.values()) if (a.full) { a.label = a.full; delete a.full; }
  return { accounts: [...accounts.values()].filter((a) => a.rows.length || a.start).sort((a, b) => a.label.localeCompare(b.label)), bad, still };
}

const words = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/['’]s\b/g, '').split(/[^a-z0-9]+/).filter(Boolean);
function distance(a, b) {
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) { const n = [i]; for (let j = 1; j <= b.length; j++) n[j] = Math.min(p[j] + 1, n[j - 1] + 1, p[j - 1] + (a[i - 1] !== b[j - 1])); p = n; }
  return p[b.length];
}
// 1 is the same, 0 is nothing alike. "Sam" and "Samuel" count as close, and so does a typo.
const alike = (a, b) => (a === b ? 1 : Math.min(a.length, b.length) >= 3 && (a.startsWith(b) || b.startsWith(a)) ? 0.85 : Math.min(a.length, b.length) >= 3 ? Math.max(0, 1 - distance(a, b) / Math.max(a.length, b.length)) : 0);

// Suggests a child and jar for an account name. The parent always has the last word.
export function suggest(label, kids) {
  const w = words(label), score = (k) => Math.max(...[...words(k.name), ...words(k.username)].map((n) => Math.max(0, ...w.map((x) => alike(x, n)))), 0);
  const best = kids.map((k) => [score(k), k]).sort((a, b) => b[0] - a[0]), ok = best[0]?.[0] >= 0.6 && best[0][0] > (best[1]?.[0] ?? 0), k = ok ? best[0][1] : null;
  if (!k) return { child: null, jar: null, name: '', sure: false };
  const names = [...words(k.name), ...words(k.username)], left = w.filter((x) => !names.some((n) => alike(x, n) >= 0.6) && !['account', 'iou', 'card', 'prepaid', 'the', 'jar', 'my', 'long', 'short', 'term', 'general', 'regular', 'main'].includes(x) && !/^\d+$/.test(x));
  const by = (key) => k.jars.find((j) => j.key === key)?.key, own = k.jars.find((j) => words(j.name).length && words(j.name).every((n) => left.some((x) => alike(x, n) >= 0.75)));
  const jar = own?.key ?? (left.some((x) => /^spend|^checking|^allowance$|^cash$|^fun$|^wallet$/.test(x)) || !left.length ? by('spend') : left.length === 1 && /^sav/.test(left[0]) ? by('save') : left.some((x) => /^giv|^charit|^donat|^tith|^church|^share|^sharing/.test(x)) ? by('give') : null);
  const name = left.map((x) => x[0].toUpperCase() + x.slice(1)).join(' ').slice(0, 24).trim();
  return { child: k.id, jar: jar ?? null, name, points: left.includes('points') || left.includes('point'), saving: left.some((x) => /^sav|^goal|camp|trip|college|vacation/.test(x)), hustle: left.some((x) => /hustle|business|mow|lawn|job|work|sales|shop|earn/.test(x)), sure: best[0][0] === 1 };
}
