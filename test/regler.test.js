// Test av poäng, samlastning och godsdeklaration. Kör: node --test
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');

async function app() {
  const mem = {}, el = () => ({ style: {}, classList: { add() {}, remove() {}, contains() {}, toggle() {} }, remove() {}, innerHTML: '' }), els = {};
  const ctx = vm.createContext({
    console, setTimeout: () => 0, clearTimeout() {}, navigator: { userAgent: 'test' }, location: {}, window: { scrollTo() {} },
    localStorage: { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = String(v); } },
    document: { body: { ...el(), appendChild() {} }, querySelector: s => (els[s] ??= el()), querySelectorAll: () => [], createElement: el, addEventListener() {} },
    fetch: async f => ({ ok: true, json: async () => JSON.parse(read(f)), text: async () => read(f) }),
  });
  vm.runInContext(read('app.js'), ctx);
  const run = code => vm.runInContext(code, ctx);
  while (!run('DB && DB.en')) await new Promise(r => setImmediate(r));
  run(`function last(mode, level, rows) { S.mode = mode; S.level = level; S.tank = false; S.veh = 'truck';
    S.items = rows.map(([un, v, qty, x]) => ({ id: DB.rows.find(e => e.un === un && (!v || e.cl === v || e.pg === v)).id, qty, name: '', pcs: 0, kgpc: 0, ...x })); return calc(); }
    const formText = () => dgForm('sv').flat().map(o => o.t).filter(Boolean).join('|');`);
  return run;
}

test('SäkI 13 bilaga 3: exemplen ger 350 och under 1000', async () => {
  const run = await app();
  assert.equal(run(`last('MIL','VALUE',[['0254','',2],['1170','II',50],['2208','III',100]]).points`), 350);
  assert.equal(run(`last('MIL','VALUE',[['1001','',50],['1170','II',50],['1203','',150]]).over`), false);
});
test('Gränsen 1000', async () => {
  const run = await app();
  assert.equal(run(`last('CIV','VALUE',[['1202','',1000]]).over`), false);
  assert.equal(run(`last('CIV','VALUE',[['1202','',1000.01]]).over`), true);
  assert.equal(run(`last('MIL','VALUE',[['0004','',20]]).over`), false);
  assert.equal(run(`last('CIV','VALUE',Array(10).fill(['1202','',0.1])).points`), 1);
});
test('Civil: × 20 för ämnen i fotnot a (ADR-S 1.1.3.6.4)', async () => {
  const run = await app();
  for (const un of ['0081', '0082', '0084', '0241', '0331', '0332', '0482', '1005', '1017']) assert.equal(run(`last('CIV','VALUE',[['${un}','',50]]).points`), 1000, un);
  assert.equal(run(`last('MIL','VALUE',[['0081','',20]]).points`), 1000);
  assert.match(run(`last('CIV','VALUE',[['0081','',10],['0004','',1]]); formText()`), /10 × 20 = 200/);
});
test('Små vikter visas och räknas rätt', async () => {
  const run = await app();
  assert.equal(run('fmt(0.0435)'), '0,0435'); assert.equal(run('fmt(0.0001)'), '0,0001'); assert.equal(run('fmt(2.5)'), '2,5'); assert.equal(run('fmt(100)'), '100'); assert.equal(run('fmt(0)'), '0');
  assert.match(run(`last('MIL','VALUE',[['0339','',0.0435]]); formText()`), /0,0435 kg/);
  assert.match(run('viewRakna()'), /data-act="setqty" data-i="0" value="0.0435"/);
});
test('Artikel utan vikt: mängden är tom och lasten är inte klar', async () => {
  const run = await app();
  run(`S.items = []; S.mode = 'MIL'; S.level = 'VALUE'; { const o = AMKAT.find(a => a.fbet === 'F0999-000654'), m = adrFor(o); addOwn(o, m.sure.id, m.cl); }`);
  assert.equal(run('S.items[0].qty'), 0); assert.equal(run('calc().over'), true); assert.match(run('calc().stop'), /Mängd saknas/);
  assert.equal(run(`AMKAT.find(a => a.fbet === 'F0999-000696').kg`), 0);
});
test('Artikel med klass som inte finns i tabell A väljs aldrig automatiskt', async () => {
  const run = await app();
  assert.equal(run(`(m => m.mismatch && !m.sure)(adrFor(AMKAT.find(a => a.fbet === 'M4005-109830')))`), true);
  assert.equal(run(`S.items = []; { const o = AMKAT.find(a => a.fbet === 'M4005-109830'); addOwn(o, adrFor(o).rows[0].id); } calc().warn.some(w => /listan anger 1.3C/.test(w.t))`), true);
});
test('UN 0190 får klass från artikeln', async () => {
  const run = await app();
  assert.equal(run(`S.items = []; S.mode = 'MIL'; S.level = 'FULL'; { const o = AMKAT.find(a => a.fbet === 'F0999-000680'), m = adrFor(o); addOwn(o, m.sure.id, m.cl); } calc().placards.join()`), '1.1D');
});
test('Militär: UN 2810 och 2927 stoppas. Civil: kategori enligt ADR-S', async () => {
  const run = await app();
  for (const un of ['2810', '2927']) { assert.equal(run(`last('MIL','VALUE',[['${un}','II',1]]).over`), true); assert.equal(run(`last('CIV','VALUE',[['${un}','II',1]]).over`), false); }
});
test('Förbjudet gods stoppas på alla nivåer', async () => {
  const run = await app();
  for (const l of ['VALUE', 'FULL']) assert.match(run(`last('MIL','${l}',[['0020','',1]]).stop`), /förbjudet/);
});
test('Krav vid värdeberäknad mängd, Militär', async () => {
  const run = await app(), t = run(`last('MIL','VALUE',[['0012','',1]]).req.map(r => r.t).join('|')`);
  assert.match(t, /Skriftliga instruktioner/); assert.match(t, /FM FG 1000/); assert.match(t, /Övervaka/);
});
test('Storetikett: inte för 1.4S, farligaste riskgruppen annars', async () => {
  const run = await app();
  assert.equal(run(`last('MIL','FULL',[['0012','',1]]).placards.length`), 0);
  assert.equal(run(`last('MIL','FULL',[['0081','',1],['0012','',1]]).placards.join()`), '1.1');
});
test('Samlastning (ADR-S 7.5.2)', async () => {
  const run = await app(), bad = r => run(`last('CIV','FULL',${JSON.stringify(r)}).warn.some(w => /^FÖRBJUDET/.test(w.t))`);
  assert.equal(bad([['0081', '', 1], ['1203', '', 1]]), true);
  assert.equal(bad([['0012', '', 1], ['1203', '', 1]]), false);
  assert.equal(bad([['0012', '', 1], ['3221', '', 1]]), true);
  assert.equal(bad([['1202', '', 1], ['1203', '', 1]]), false);
});
test('Underskriften tas bort när lasten eller uppgifterna ändras', async () => {
  const run = await app(), sign = () => run(`store.set('dgsig', { s22: [[[0,0],[1,1]]], d_s22: '2026-01-02', key: sigKey() })`);
  run(`last('MIL','VALUE',[['1202','',10]])`); sign();
  assert.ok(run('!!sigs().s22')); assert.match(run('formText()'), /2026-01-02/);
  run('S.items[0].qty = 500'); assert.ok(!run('!!sigs().s22'));
  sign(); run(`store.set('dg', { to: 'Ny' })`); assert.ok(!run('!!sigs().s22'));
});
test('Regelversion och slutdatum kommer från datafilen', async () => {
  const run = await app();
  assert.match(run('DB.rules'), /^ADR-S \d{4}$/); assert.match(run('DB.validTo || "2099-01-01"'), /^\d{4}-\d\d-\d\d$/);
  run(`DB.validTo = '2000-01-01'`); assert.match(run('viewSearch()'), /gäller inte längre/);
  run(`DB.validTo = '2999-01-01'`); assert.doesNotMatch(run('viewSearch()'), /gäller inte längre/);
});
test('Version är samma i app.js och sw.js', () => {
  assert.equal(read('app.js').match(/VERSION = '([^']+)'/)[1], read('sw.js').match(/fmadr-v([\d.]+)/)[1]);
});
test('ADR-S 2027: nya och ändrade UN-nummer', async () => {
  const run = await app(), row = (un, pg) => JSON.parse(run(`JSON.stringify(DB.rows.find(e => e.un === '${un}' && e.pg === '${pg}') || null)`));
  assert.equal(run('DB.rules'), 'ADR-S 2027');
  for (const [un, pg, lab, cat] of [['3561', 'II', '8 +6.1', 2], ['3562', 'II', '8', 2], ['3563', '', '9', 2], ['3564', '', '9', 2], ['2348', 'II', '3', 2], ['1727', 'II', '8 +6.1', 2], ['2372', 'II', '3 +6.1 +8', 2], ['1041', '', '2.1 +8', 2]]) {
    const r = row(un, pg); assert.equal(r.lab, lab, un); assert.equal(r.cat, cat, un);
  }
  assert.equal(row('2941', 'III'), null);
  assert.equal(run('DB.rows.every(e => DB.en[e.id])'), true);
  assert.equal(run('new Set(DB.rows.map(e => e.id)).size === DB.rows.length'), true);
});
test('× 20 slutar 2030-12-31 (ADR-S 1.6.1.61)', async () => {
  const run = await app(), pts = d => run(`(() => { const D = Date; Date = class extends D { constructor() { super('${d}T12:00:00'); } }; try { return last('CIV','VALUE',[['0081','',20]]).points; } finally { Date = D; } })()`);
  assert.equal(pts('2030-12-31'), 400); assert.equal(pts('2031-01-01'), 1000);
});
test('Batterier i lastbärare: orange skylt på sidorna (ADR-S 5.3.2.1.4)', async () => {
  const run = await app(), has = l => run(`last('CIV','${l}',[['3563','',1]]).req.some(r => /lastbärarens båda sidor/.test(r.t))`);
  assert.equal(has('FULL'), true); assert.equal(has('VALUE'), false);
});
test('APK: filen i apk.json finns och är rätt', async () => {
  const run = await app();
  await run('loadApk()');
  const j = JSON.parse(read('apk/apk.json')), f = fs.readFileSync(path.join(root, 'apk', j.file));
  assert.equal(f.length, j.bytes);
  assert.equal(require('crypto').createHash('sha256').update(f).digest('hex'), j.sha256);
  assert.ok(run('apkBox()').includes(`href="apk/FM-ADR-v${j.version}.apk"`));
  assert.ok(!run('APK = null; apkBox()').includes('href='));
});
