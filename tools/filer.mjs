// Skriver filer.json (SHA-256 för varje fil) och versionen i data/adr.json. Kör efter varje ändring: node tools/filer.mjs
// Uppdatera-knappen, sw.js och Android-appen använder filer.json för att inte blanda gamla och nya filer.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), read = f => readFileSync(root + f);
const version = String(read('app.js')).match(/VERSION = '([^']+)'/)[1], sw = String(read('sw.js')), sha = b => createHash('sha256').update(b).digest('hex');
if (sw.match(/fmadr-v([\d.]+)/)[1] !== version) throw new Error('VERSION i app.js och CACHE i sw.js är olika');
if (String(read('app.js')).match(/HISTORIK = \[\s*\{ v: '([^']+)'/)?.[1] !== version) throw new Error(`Versionshistoriken saknar v${version}. Lägg en rad överst i HISTORIK i app.js`);

const adr = String(read('data/adr.json')), ny = adr.replace(/^\{("app":"[^"]*",)?/, `{"app":"${version}",`);
if (ny !== adr) writeFileSync(root + 'data/adr.json', ny);

const names = [...sw.match(/FILES = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './');
const sum = sha(names.map(f => f + sha(read(f))).join('\n')).slice(0, 8);
writeFileSync(root + 'sw.js', sw.replace(/'fmadr-v[^']+'/, `'fmadr-v${version}-${sum}'`));
const files = Object.fromEntries([...names, 'sw.js'].map(f => [f, sha(read(f))]));
writeFileSync(root + 'filer.json', JSON.stringify({ version, files }) + '\n');
console.log(`filer.json: ${version}, ${names.length + 1} filer, ${sum}`);
