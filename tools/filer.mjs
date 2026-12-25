// Skriver filer.json (SHA-256 för varje fil) och versionen i data/adr.json. Kör efter varje ändring: node tools/filer.mjs
// Uppdatera-knappen, sw.js och Android-appen använder filer.json för att inte blanda gamla och nya filer.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), read = f => readFileSync(root + f);
const version = String(read('app.js')).match(/VERSION = '([^']+)'/)[1], sw = String(read('sw.js'));
if (sw.match(/fmadr-v([\d.]+)/)[1] !== version) throw new Error('VERSION i app.js och CACHE i sw.js är olika');

const adr = String(read('data/adr.json')), ny = adr.replace(/^\{("app":"[^"]*",)?/, `{"app":"${version}",`);
if (ny !== adr) writeFileSync(root + 'data/adr.json', ny);

const names = [...sw.match(/FILES = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './').concat('sw.js');
const files = Object.fromEntries(names.map(f => [f, createHash('sha256').update(read(f)).digest('hex')]));
writeFileSync(root + 'filer.json', JSON.stringify({ version, files }) + '\n');
console.log(`filer.json: ${version}, ${names.length} filer`);
