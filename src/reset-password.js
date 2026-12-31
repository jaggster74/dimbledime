// Usage: docker compose exec dimbledime node src/reset-password.js USERNAME
// Prints a new random password, clears any sign-in lock, signs that person out everywhere and
// disconnects any AI assistants they connected.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { openDb, tx } from './db.js';
import { hashPassword, endAllSessions, endAssistants, clearGuard } from './auth.js';
const name = process.argv[2];
const db = openDb(join(process.env.DATA_DIR || './data', 'dimbledime.db'));
const u = name && db.prepare('SELECT id FROM users WHERE username = ? AND active = 1').get(name);
if (!u) { console.error(name ? `No user called ${name}.` : 'Give a username.'); process.exit(1); }
const pw = randomBytes(9).toString('base64url'), hash = await hashPassword(pw);
tx(db, () => { db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hash, u.id); endAllSessions(db, u.id); endAssistants(db, { user: u.id }); clearGuard(db, u.id); });
console.log(`New password for ${name}: ${pw}\nSign in with it, then change it in Settings.`);
db.close();
