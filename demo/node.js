// Stand-ins for the parts of Node that the app's code uses. Nothing is written to a disk or sent anywhere.
export const randomUUID = () => crypto.randomUUID();
export const existsSync = () => false, rmSync = () => {}, renameSync = () => {}, statSync = () => ({ size: 0 }), dirname = () => '', join = () => '';
export const clearGuard = () => {}, endAllSessions = () => {}, endAssistants = () => {};
// The app's database calls, answered by sql.js, which is SQLite running in the page.
let SQL;
export const useSql = (s) => { SQL = s; };
export class DatabaseSync {
  constructor() { this.db = new SQL.Database(); }
  exec(sql) { this.db.exec(sql); }
  prepare(sql) {
    const { db } = this, all = (...a) => { const s = db.prepare(sql), out = []; try { s.bind(a); while (s.step()) out.push(s.getAsObject()); } finally { s.free(); } return out; };
    return { all, get: (...a) => all(...a)[0], run: (...a) => { db.run(sql, a); return { changes: db.getRowsModified(), lastInsertRowid: db.exec('SELECT last_insert_rowid()')[0].values[0][0] }; } };
  }
}
