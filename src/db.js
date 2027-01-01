// Database schema and migrations. Uses the SQLite built into Node, so there are no packages to install.
import { renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS = [
  `
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('parent','child')),
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    pass TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE plans (
    child INTEGER PRIMARY KEY REFERENCES users(id),
    allowance INTEGER NOT NULL CHECK (allowance >= 0),
    weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    spend INTEGER NOT NULL, save INTEGER NOT NULL, give INTEGER NOT NULL,
    rate REAL NOT NULL CHECK (rate BETWEEN 0 AND 100),
    next_allowance TEXT NOT NULL,
    next_interest TEXT NOT NULL,
    CHECK (spend >= 0 AND save >= 0 AND give >= 0 AND spend + save + give = 100)
  );
  CREATE TABLE ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    grp TEXT NOT NULL,
    child INTEGER NOT NULL REFERENCES users(id),
    jar TEXT NOT NULL CHECK (jar IN ('spend','save','give')),
    amount INTEGER NOT NULL CHECK (amount <> 0),
    note TEXT NOT NULL,
    day TEXT NOT NULL,
    by_user INTEGER REFERENCES users(id),
    reverses TEXT,
    schedule_key TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX ledger_child ON ledger(child, jar);
  CREATE INDEX ledger_grp ON ledger(grp);
  CREATE UNIQUE INDEX ledger_reverse_once ON ledger(reverses, jar) WHERE reverses IS NOT NULL;
  CREATE UNIQUE INDEX ledger_schedule_once ON ledger(schedule_key, jar) WHERE schedule_key IS NOT NULL;
  CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be changed'); END;
  CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be deleted'); END;
  CREATE TABLE chores (
    id INTEGER PRIMARY KEY,
    child INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    pay INTEGER NOT NULL CHECK (pay > 0),
    weekly INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','waiting','done')),
    back_on TEXT,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE goals (
    id INTEGER PRIMARY KEY,
    child INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    target INTEGER NOT NULL CHECK (target > 0)
  );
  CREATE TABLE requests (
    id INTEGER PRIMARY KEY,
    child INTEGER NOT NULL REFERENCES users(id),
    jar TEXT NOT NULL CHECK (jar IN ('spend','save','give')),
    amount INTEGER NOT NULL CHECK (amount > 0),
    note TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','declined'))
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user INTEGER NOT NULL REFERENCES users(id),
    expires INTEGER NOT NULL
  );
  `,
  // Failed sign-ins survive restarts. Only real accounts get a row, so the table can't be flooded.
  `
  CREATE TABLE lockouts (
    user INTEGER PRIMARY KEY REFERENCES users(id),
    fails INTEGER NOT NULL DEFAULT 0,
    locks INTEGER NOT NULL DEFAULT 0,
    until INTEGER NOT NULL DEFAULT 0,
    last INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE devices (
    token_hash TEXT NOT NULL,
    user INTEGER NOT NULL REFERENCES users(id),
    fails INTEGER NOT NULL DEFAULT 0,
    expires INTEGER NOT NULL,
    PRIMARY KEY (token_hash, user)
  );
  `,
  // Any number of jars per child, payments between children, more kinds of request, and missed chores.
  // The first three jars keep the keys spend, save and give. Ledger rows are copied unchanged.
  `
  CREATE TABLE jars (
    child INTEGER NOT NULL REFERENCES users(id),
    key TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('spend','save','give','hustle')),
    pct INTEGER NOT NULL DEFAULT 0 CHECK (pct BETWEEN 0 AND 100),
    active INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (child, key)
  );
  INSERT INTO jars (child, key, name, color, kind, pct) SELECT child, 'spend', 'Spend', 'orange', 'spend', spend FROM plans;
  INSERT INTO jars (child, key, name, color, kind, pct) SELECT child, 'save', 'Save', 'blue', 'save', save FROM plans;
  INSERT INTO jars (child, key, name, color, kind, pct) SELECT child, 'give', 'Give', 'pink', 'give', give FROM plans;

  CREATE TABLE plans_new (
    child INTEGER PRIMARY KEY REFERENCES users(id),
    allowance INTEGER NOT NULL CHECK (allowance >= 0),
    weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
    rate REAL NOT NULL CHECK (rate BETWEEN 0 AND 100),
    next_allowance TEXT NOT NULL,
    next_interest TEXT NOT NULL
  );
  INSERT INTO plans_new SELECT child, allowance, weekday, rate, next_allowance, next_interest FROM plans;
  DROP TABLE plans;
  ALTER TABLE plans_new RENAME TO plans;

  CREATE TABLE ledger_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    grp TEXT NOT NULL,
    child INTEGER NOT NULL REFERENCES users(id),
    jar TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount <> 0),
    note TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    by_user INTEGER REFERENCES users(id),
    reverses TEXT,
    schedule_key TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (child, jar) REFERENCES jars(child, key)
  );
  INSERT INTO ledger_new (id, grp, child, jar, amount, note, day, kind, by_user, reverses, schedule_key, created_at)
    SELECT id, grp, child, jar, amount, note, day, 'old', by_user, reverses, schedule_key, created_at FROM ledger ORDER BY id;
  DROP TABLE ledger;
  ALTER TABLE ledger_new RENAME TO ledger;
  CREATE INDEX ledger_child ON ledger(child, jar);
  CREATE INDEX ledger_grp ON ledger(grp);
  CREATE UNIQUE INDEX ledger_reverse_once ON ledger(reverses, child, jar) WHERE reverses IS NOT NULL;
  CREATE UNIQUE INDEX ledger_schedule_once ON ledger(schedule_key, jar) WHERE schedule_key IS NOT NULL;
  CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be changed'); END;
  CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger entries cannot be deleted'); END;

  CREATE TABLE requests_new (
    id INTEGER PRIMARY KEY,
    child INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('spend','send','back','earned')),
    jar TEXT NOT NULL,
    to_user INTEGER REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    note TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','approved','declined','cancelled')),
    paid INTEGER,
    reply TEXT,
    answered TEXT,
    FOREIGN KEY (child, jar) REFERENCES jars(child, key)
  );
  INSERT INTO requests_new (id, child, kind, jar, amount, note, status) SELECT id, child, 'spend', jar, amount, note, status FROM requests;
  DROP TABLE requests;
  ALTER TABLE requests_new RENAME TO requests;

  ALTER TABLE goals ADD COLUMN jar TEXT NOT NULL DEFAULT 'save';
  ALTER TABLE chores ADD COLUMN cost INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE chores ADD COLUMN missed INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE settings (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
  INSERT INTO settings VALUES ('free_send', 1000);
  `,
  // Imports from other apps, asking a brother or sister for money, and monthly allowances.
  `
  CREATE TABLE imports (
    id INTEGER PRIMARY KEY,
    file TEXT NOT NULL,
    day TEXT NOT NULL,
    by_user INTEGER NOT NULL REFERENCES users(id),
    entries INTEGER NOT NULL DEFAULT 0,
    undone INTEGER NOT NULL DEFAULT 0
  );
  -- Which accounts each import covered, and the balance the file gave on its last day, if any.
  CREATE TABLE import_accounts (
    batch INTEGER NOT NULL REFERENCES imports(id),
    account TEXT NOT NULL,
    day TEXT NOT NULL,
    balance INTEGER,
    child INTEGER NOT NULL REFERENCES users(id),
    jar TEXT NOT NULL,
    name TEXT,
    PRIMARY KEY (batch, account)
  );
  ALTER TABLE ledger ADD COLUMN batch INTEGER REFERENCES imports(id);
  ALTER TABLE ledger ADD COLUMN other INTEGER REFERENCES users(id);
  CREATE INDEX ledger_batch ON ledger(batch) WHERE batch IS NOT NULL;
  CREATE TABLE asks (
    id INTEGER PRIMARY KEY,
    asker INTEGER NOT NULL REFERENCES users(id),
    payer INTEGER NOT NULL REFERENCES users(id),
    amount INTEGER NOT NULL CHECK (amount > 0),
    note TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','checking','paid','declined','cancelled')),
    day TEXT NOT NULL,
    nudged TEXT,
    answered TEXT,
    CHECK (asker <> payer)
  );
  ALTER TABLE requests ADD COLUMN ask INTEGER REFERENCES asks(id);
  ALTER TABLE plans ADD COLUMN monthly INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE thanks (grp TEXT NOT NULL, user INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY (grp, user));
  `,
  // Chores become a plan (what, how often, which months, whose turn) plus one row for each turn.
  `
  CREATE TABLE chores_new (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    pay INTEGER NOT NULL CHECK (pay >= 0),
    cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
    every TEXT NOT NULL CHECK (every IN ('once','days','week','month','need')),
    days INTEGER NOT NULL DEFAULT 127 CHECK (days BETWEEN 1 AND 127),
    from_month INTEGER CHECK (from_month BETWEEN 1 AND 12),
    to_month INTEGER CHECK (to_month BETWEEN 1 AND 12),
    shift INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );
  INSERT INTO chores_new (id, title, pay, cost, every, active) SELECT id, title, pay, cost, CASE weekly WHEN 0 THEN 'once' ELSE 'week' END, active FROM chores;
  CREATE TABLE chore_kids_new (chore INTEGER NOT NULL, pos INTEGER NOT NULL, child INTEGER NOT NULL);
  INSERT INTO chore_kids_new SELECT id, 0, child FROM chores;
  CREATE TABLE turns_new (chore INTEGER, child INTEGER, status TEXT, day TEXT, title TEXT, pay INTEGER, cost INTEGER, every TEXT);
  -- A finished weekly chore came back seven days after it was approved, so back_on says when that was.
  INSERT INTO turns_new SELECT id, child, CASE WHEN status <> 'done' THEN status WHEN missed THEN 'missed' ELSE 'paid' END, CASE WHEN status = 'done' THEN COALESCE(date(back_on, '-7 days'), '') ELSE '' END, title, pay, cost, CASE weekly WHEN 0 THEN 'once' ELSE 'week' END FROM chores WHERE active = 1;
  DROP TABLE chores;
  ALTER TABLE chores_new RENAME TO chores;
  CREATE TABLE chore_kids (chore INTEGER NOT NULL REFERENCES chores(id), pos INTEGER NOT NULL, child INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY (chore, pos), UNIQUE (chore, child));
  INSERT INTO chore_kids SELECT chore, pos, child FROM chore_kids_new;
  DROP TABLE chore_kids_new;
  -- Ids are never used twice, so a form left open can't act on a different child's turn. The name, pay and cost are
  -- kept from when the turn started, so editing a chore can't change work that is already done.
  CREATE TABLE turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chore INTEGER NOT NULL REFERENCES chores(id),
    child INTEGER NOT NULL REFERENCES users(id),
    key TEXT NOT NULL,
    day TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','waiting','paid','missed','late')),
    title TEXT NOT NULL,
    pay INTEGER NOT NULL CHECK (pay >= 0),
    cost INTEGER NOT NULL CHECK (cost >= 0),
    every TEXT NOT NULL,
    extra TEXT, -- sent back by a parent: more time, up to but not including this day
    closed TEXT, -- the day it was marked late
    UNIQUE (chore, key)
  );
  -- A page left open during the upgrade still sends the chore's old id. The turn keeps that id, so it means the same
  -- child's work, and new turns start above every id that was ever used.
  INSERT INTO turns (id, chore, child, key, day, status, title, pay, cost, every) SELECT chore, chore, child, 'old', day, status, title, pay, cost, every FROM turns_new ORDER BY chore;
  DELETE FROM sqlite_sequence WHERE name = 'turns';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'turns', COALESCE(MAX(id), 0) FROM chores;
  DROP TABLE turns_new;
  INSERT INTO settings VALUES ('week_day', 1);
  -- When the weeks that chores follow start. From week n they run seven days at a time, up to the next row. Changing
  -- the day only adds rows for the future, so no week that has started, and no turn in it, is ever altered.
  CREATE TABLE turn_days (n INTEGER PRIMARY KEY, day TEXT NOT NULL UNIQUE);
  INSERT INTO turn_days VALUES (0, '1970-01-05');
  `,
  // How far below zero a child's Spend jar may go, in cents, and the monthly interest charged while it's there.
  `
  ALTER TABLE plans ADD COLUMN debt INTEGER NOT NULL DEFAULT 0 CHECK (debt >= 0);
  ALTER TABLE plans ADD COLUMN debt_rate REAL NOT NULL DEFAULT 0 CHECK (debt_rate BETWEEN 0 AND 100);
  -- rev counts every step of a turn, so a turn that was sent back and finished again never looks like it did before.
  -- loose marks earlier work that a new turn has taken the place of.
  ALTER TABLE turns ADD COLUMN rev INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE turns ADD COLUMN loose INTEGER NOT NULL DEFAULT 0;
  `,
  // AI assistants a parent has connected, and what each one did. Tokens are kept only as hashes.
  `
  CREATE TABLE assistants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    level TEXT NOT NULL CHECK (level IN ('read','write')),
    free INTEGER NOT NULL DEFAULT 0 CHECK (free >= 0), -- cents a day it may record without a parent's OK
    spent INTEGER NOT NULL DEFAULT 0,
    spent_day TEXT,
    site TEXT, -- where its sign-in goes back to. Blank for a key.
    client TEXT,
    by_user INTEGER NOT NULL REFERENCES users(id),
    day TEXT NOT NULL,
    used TEXT,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE assistant_kids (assistant INTEGER NOT NULL REFERENCES assistants(id), child INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY (assistant, child));
  CREATE TABLE assistant_tokens (
    token_hash TEXT PRIMARY KEY,
    assistant INTEGER NOT NULL REFERENCES assistants(id),
    use TEXT NOT NULL CHECK (use IN ('key','access','refresh')),
    expires INTEGER,
    spent INTEGER, -- when a refresh token was swapped for a new one
    swapped_from TEXT -- the refresh token this one came from
  );
  CREATE TABLE assistant_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, uris TEXT NOT NULL, secret_hash TEXT, at INTEGER NOT NULL);
  -- "assistant" is which one did it. "author" is which one chose the words, blank when a person did.
  ALTER TABLE ledger ADD COLUMN assistant INTEGER REFERENCES assistants(id);
  ALTER TABLE ledger ADD COLUMN author INTEGER REFERENCES assistants(id);
  ALTER TABLE requests ADD COLUMN assistant INTEGER REFERENCES assistants(id);
  ALTER TABLE turns ADD COLUMN assistant INTEGER REFERENCES assistants(id);
  ALTER TABLE chores ADD COLUMN assistant INTEGER REFERENCES assistants(id); -- who added it
  ALTER TABLE chores ADD COLUMN author INTEGER REFERENCES assistants(id);
  ALTER TABLE goals ADD COLUMN assistant INTEGER REFERENCES assistants(id);
  `,

  // Interest for each jar, instead of one rate for all of a child's savings jars. Every jar keeps earning what it did.
  `
  ALTER TABLE jars ADD COLUMN rate REAL NOT NULL DEFAULT 0 CHECK (rate BETWEEN 0 AND 100);
  UPDATE jars SET rate = COALESCE((SELECT p.rate FROM plans p WHERE p.child = jars.child), 0) WHERE kind = 'save';
  ALTER TABLE plans DROP COLUMN rate;
  `,
];

// Writes a complete, checked copy that can be restored. It leaves out who is signed in where, and every assistant's
// sign-in, so restoring one never brings back access that was ended since. Works on a database from any version.
export function cleanCopy(db, file) {
  const clear = () => { for (const end of ['', '-journal', '-wal', '-shm']) rmSync(file + end, { force: true }); };
  clear();
  try {
    db.prepare('VACUUM INTO ?').run(file);
    const copy = new DatabaseSync(file), has = (t) => copy.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    try {
      copy.exec('PRAGMA journal_mode = DELETE');
      for (const t of ['sessions', 'devices', 'lockouts', 'assistant_tokens', 'assistant_clients']) if (has(t)) copy.exec(`DELETE FROM ${t}`);
      if (has('assistants')) copy.exec("UPDATE assistants SET active = 0, client = NULL; UPDATE requests SET status = 'cancelled' WHERE status = 'waiting' AND assistant IS NOT NULL");
      copy.exec('VACUUM'); // so nothing is left in the file's unused space
      if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('The copy is damaged.');
    } finally { copy.close(); }
  } catch (e) { clear(); throw e; }
}

// Copies made by earlier versions still held sign-ins. This cleans one in place, or leaves it as it was if that fails.
export function cleanOldCopy(file) {
  const old = new DatabaseSync(file, { readOnly: true });
  try {
    const has = (t) => old.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) && old.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get();
    if (!['sessions', 'devices', 'assistant_tokens', 'assistant_clients'].some(has)) return false;
    cleanCopy(old, `${file}.tmp`);
  } finally { old.close(); }
  renameSync(`${file}.tmp`, file);
  return true;
}

// "target" is only for tests that need a database from an older version.
export function openDb(path, target = MIGRATIONS.length) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const have = db.prepare('PRAGMA user_version').get().user_version;
  if (have > MIGRATIONS.length) throw new Error(`This database is from a newer version of the app (schema ${have}). Upgrade the app or restore an older backup.`);
  if (have && have < target) {
    // Keep a copy from before the upgrade, so going back to the older version is possible.
    const beside = join(dirname(path), 'snapshots'), copy = join(statSync(beside, { throwIfNoEntry: false })?.isDirectory() ? beside : dirname(path), `before-upgrade-${have}-to-${target}.db`);
    cleanCopy(db, copy);
  }
  // All steps or none, so a failure leaves the older version's database as it was.
  if (have < target) tx(db, () => { for (let v = have; v < target; v++) db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${target}`); });
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
