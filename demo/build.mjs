// Makes the public demo in demo/site: node demo/build.mjs
// It uses the app's own files, plus sql.js (SQLite for browsers, MIT license) from the npm registry, checked against the hash below.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const SQL = { version: '1.17.0', sha512: 'HNdo5+2eSTEm7iLcfXUd2mjZX3Oe+5mJ0uDgIpirS7gSLHhZIw9kWDWxNcDVeFGEIBxJlkgo525g0CZJoH8GgA==' };
const here = new URL('./', import.meta.url), at = (p) => new URL(p, here), read = (p) => readFileSync(at(p), 'utf8');
// Like replace, but it stops the build if the text is gone, so the demo can't quietly fall behind the app.
const swap = (text, a, b) => { if (!(a instanceof RegExp ? a.test(text) : text.includes(a))) throw new Error(`Not found: ${a}`); if (a instanceof RegExp) a.lastIndex = 0; return text.replaceAll(a, b); };

rmSync(at('site'), { recursive: true, force: true });
for (const d of ['site/src', 'site/fonts', 'cache']) mkdirSync(at(d), { recursive: true });

const tgz = at(`cache/sql.js-${SQL.version}.tgz`);
if (!existsSync(tgz)) {
  const r = await fetch(`https://registry.npmjs.org/sql.js/-/sql.js-${SQL.version}.tgz`);
  if (!r.ok) throw new Error(`The npm registry answered ${r.status}.`);
  writeFileSync(tgz, Buffer.from(await r.arrayBuffer()));
}
if (createHash('sha512').update(readFileSync(tgz)).digest('base64') !== SQL.sha512) { rmSync(tgz); throw new Error("sql.js doesn't match its hash."); }
execFileSync('tar', ['-xzf', fileURLToPath(tgz), '-C', fileURLToPath(at('cache')), 'package/dist/sql-asm.js', 'package/package.json', 'package/LICENSE']);
cpSync(at('cache/package/dist/sql-asm.js'), at('site/sql-asm.js'));
cpSync(at('cache/package/LICENSE'), at('site/LICENSE-sql.js.txt'));

// The app's rules, with Node's parts swapped for the stand-ins.
for (const f of ['bank', 'db']) writeFileSync(at(`site/src/${f}.js`), swap(read(`../src/${f}.js`), /from '(node:\w+|\.\/auth\.js)'/g, "from '../node.js'"));
for (const f of ['demo.js', 'family.js', 'node.js']) cpSync(at(f), at(`site/${f}`));
// The app's own pages, without the part that keeps a copy on the device.
writeFileSync(at('site/app.js'), swap(read('../public/app.js'), /^if \(window\.isSecureContext\).*$/gm, ''));
for (const f of ['choices.js', 'import.js', 'news.js', 'favicon-48.png', 'icon-192.png']) cpSync(at(`../public/${f}`), at(`site/${f}`));
cpSync(at('../public/fonts'), at('site/fonts'), { recursive: true });
writeFileSync(at('site/style.css'), swap(read('../public/style.css'), 'url(/fonts/', 'url(fonts/'));
const html = read('../public/index.html'), body = html.slice(html.indexOf('<body>') + 6, html.indexOf('<script src'));
if (!body.includes('id="main"')) throw new Error('The page has changed shape.');
writeFileSync(at('site/index.html'), read('page.html').replace('<!-- app -->', () => body));

// Fill the jars once here too, so a change to the app that breaks the demo stops the build.
const { useSql } = await import(at('site/node.js')), { family } = await import(at('site/family.js'));
useSql(await createRequire(import.meta.url)('./cache/package/dist/sql-asm.js')());
const { bank, people } = family();
if (bank.state(people[0]).kids.length !== 3) throw new Error("The demo family didn't load.");
console.log('Made demo/site');
