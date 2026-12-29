// Test av poäng, samlastning och godsdeklaration. Kör: node --test
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const root = path.join(__dirname, '..'), read = f => fs.readFileSync(path.join(root, f), 'utf8');

async function app() {
  const mem = {}, el = () => ({ style: {}, classList: { add() {}, remove() {}, contains() {}, toggle() {} }, remove() {}, innerHTML: '' }), els = {};
  const ctx = vm.createContext({
    console, TextDecoder, setTimeout: () => 0, clearTimeout() {}, navigator: { userAgent: 'test' }, location: {}, window: { scrollTo() {} },
    localStorage: { getItem: k => mem[k] ?? null, setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; }, key: i => Object.keys(mem)[i] ?? null, get length() { return Object.keys(mem).length; } },
    document: { body: { ...el(), appendChild() {} }, querySelector: s => (els[s] ??= el()), querySelectorAll: () => [], createElement: el, addEventListener() {} },
    fetch: async f => ({ ok: true, json: async () => JSON.parse(read(f)), text: async () => read(f) }),
  });
  vm.runInContext(read('app.js'), ctx);
  const run = code => vm.runInContext(code, ctx);
  while (!run('DB && DB.en')) await new Promise(r => setImmediate(r));
  run(`function last(mode, level, rows) { S.mode = mode; S.level = level; S.veh = 'truck';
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
test('Versionshistorik: varje version har en rad, nyast först', async () => {
  const run = await app(), h = JSON.parse(run('JSON.stringify(HISTORIK)')), num = v => v.split('.').reduce((a, x) => a * 1000 + +x, 0);
  assert.equal(h[0].v, run('VERSION'), 'Lägg en rad överst i HISTORIK i app.js');
  h.forEach((x, i) => {
    assert.match(x.d, /^\d{4}-\d\d-\d\d$/); assert.ok([...(x.ny || []), ...(x.fix || [])].length, x.v);
    if (i) { assert.ok(num(x.v) < num(h[i - 1].v), x.v); assert.ok(x.d <= h[i - 1].d, x.v); }
  });
  assert.match(run('viewSearch()'), /data-act="hist"/);
  run('histSheet()'); const html = run(`$('#sheet-body').innerHTML`);
  for (const x of h) assert.ok(html.includes(`v${x.v} <span`), x.v);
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

// ---------- Fordonssidan ----------
const DIESEL = "['1202','',5000]", BENSIN = "['1203','',5000]";
const onVeh = (run, v, rows, mode = 'MIL', level = 'FULL') => JSON.parse(run(`(() => { last('${mode}','${level}',[${rows}]); S.veh = '${v}'; const r = calc(), m = marking(r); return JSON.stringify({ over: r.over, stop: r.stop, k: r.block && r.block.k, warn: r.warn.map(w => w.t).join('|'), req: r.req.map(w => w.t).join('|'), m, txt: m.txt.map(x => x[0]).join('|'), html: viewSummary(), svg: vehSvg(m) }); })()`));
const btn = (html, v) => html.match(new RegExp(`data-v="${v}" class="([^"]*)"`))[1];
test('Tank: ammunition är förbjuden, röd knapp, röd bild och ingen PDF (ADR-S 7.4.1)', async () => {
  const run = await app();
  for (const mode of ['MIL', 'CIV']) for (const v of ['tank', 'tankc', 'fobu']) {
    const x = onVeh(run, v, "['0007','',10]", mode);
    assert.equal(x.k, 'tank'); assert.ok(x.over); assert.ok(x.stop); assert.match(x.txt, /^FÖRBJUDET/); assert.match(x.svg, /#b91c1c/); assert.doesNotMatch(x.svg, /\?</);
    for (const b of ['tank', 'tankc', 'fobu']) assert.match(btn(x.html, b), /forb/);
    for (const b of ['van', 'truck', 'trailer', 'hook']) assert.doesNotMatch(btn(x.html, b), /forb/);
  }
  assert.equal(onVeh(run, 'truck', "['0007','',10]").k, null);
  assert.equal(onVeh(run, 'tank', DIESEL).k, null);
});
test('Tank: tankkod för tankbil, tankkod eller UN-tank för tankcontainer', async () => {
  const run = await app();
  assert.equal(onVeh(run, 'tank', "['0332','',10]", 'CIV').k, 'tank'); assert.equal(onVeh(run, 'tankc', "['0332','',10]", 'CIV').k, null);
  assert.equal(onVeh(run, 'tank', "['0331','',10]", 'CIV').k, null);
  assert.equal(onVeh(run, 'tankc', "['1040','',10]", 'CIV').k, 'tank'); // bara MEG-container
  assert.equal(run(`DB.rows.filter(e => !/[AU]/.test(e.tk || '')).length`), 760);
  assert.equal(run(`DB.rows.filter(e => e.c === '1' && /[AU]/.test(e.tk || '')).map(e => e.un).join()`), '0331,0332');
});
test('FoBu: skylt utan siffror, UN och etikett på varje IBC, inga storetiketter (SäkI 13 mom 120, 123)', async () => {
  const run = await app(), x = onVeh(run, 'fobu', DIESEL);
  assert.equal(x.k, null); assert.equal(x.m.front.length, 0); assert.equal(x.m.plc.length, 0); assert.deepEqual(x.m.ibc, [{ un: '1202', l: ['3', 'M'] }]);
  assert.match(x.svg, /UN 1202/); assert.match(x.req, /behörighet för tank/);
  assert.deepEqual(onVeh(run, 'fobu', "['1170','II',5]").m.ibc[0].l, ['3']);
});
test('Orange skylt på tank (ADR-S 5.3.2.1.3, 5.3.2.1.6)', async () => {
  const run = await app();
  assert.deepEqual(onVeh(run, 'tank', DIESEL).m.front, ['30', '1202']);
  assert.deepEqual(onVeh(run, 'tank', DIESEL + ',' + BENSIN).m.front, ['33', '1203']);
  assert.deepEqual(onVeh(run, 'tank', BENSIN + ",['3475','',10]").m.front, ['33', '3475']);
  assert.match(onVeh(run, 'tank', DIESEL + ',' + BENSIN).txt, /facket bredvid/);
  const x = onVeh(run, 'tank', DIESEL + ",['1170','II',10]"); assert.equal(x.m.front.length, 0); assert.deepEqual(x.m.side, [['30', '1202'], ['33', '1170']]);
  // Samma UN-nummer med två farlighetsnummer är inte "ett enda" (5.3.2.1.6)
  assert.equal(onVeh(run, 'tank', "['1170','II',10],['1170','III',10]").m.side.length, 2);
});
test('Alla skyltar och storetiketter ritas', async () => {
  const run = await app();
  const x = onVeh(run, 'tankc', "['1170','II',9],['1202','',9],['1789','II',9],['1824','II',9],['2794','',9]".replace(",['2794','',9]", ''));
  for (const un of ['1170', '1202', '1789', '1824']) assert.ok(x.svg.includes(`>${un}<`), un);
  assert.match(onVeh(run, 'hook', "['1203','',9],['1789','II',9],['1845','',9],['3480','',9],['1075','',9]").svg, /scale/);
});
test('Miljömärke (ADR-S 5.3.6.1, SäkI 13 mom 124)', async () => {
  const run = await app();
  assert.ok(onVeh(run, 'tank', BENSIN).m.plc.includes('M')); assert.ok(!onVeh(run, 'tank', "['1170','II',5]").m.plc.includes('M'));
  assert.ok(onVeh(run, 'tank', "['1170','II',5000,{env:true}]").m.plc.includes('M'));
  assert.ok(onVeh(run, 'hook', "['3082','',5]").m.plc.includes('M'));
  assert.ok(!onVeh(run, 'truck', BENSIN).m.plc.includes('M')); // ingen storetikett, inget märke på fordonet
  run(`last('MIL','FULL',[['1203','',5]])`); assert.match(run('formText()'), /MILJÖFARLIGT/);
  run(`last('MIL','FULL',[['1202','',5]])`); assert.match(run('formText()'), /MILJÖFARLIGT/); run(`last('MIL','FULL',[['1170','II',5]])`); assert.doesNotMatch(run('formText()'), /MILJÖFARLIGT/);
});
test('Storetikett 9 och 7D (ADR-S 5.3.1.1.3, 5.3.1.1.4), sekundärfara i klass 1', async () => {
  const run = await app();
  assert.deepEqual(onVeh(run, 'hook', "['3480','',5]").m.plc, ['9']);
  assert.deepEqual(onVeh(run, 'truck', "['2915','',5]").m.plc, ['7D']);
  assert.deepEqual(onVeh(run, 'truck', "['3327','',5]").m.plc, ['7D']);
  assert.deepEqual(onVeh(run, 'truck', "['2908','',5]").m.plc, []);
  run(`last('MIL','FULL',[['0015','',5]]); S.items[0].id = DB.rows.find(e => e.un === '0015' && e.lab === '1 +8').id`);
  assert.deepEqual(JSON.parse(run('JSON.stringify(marking(calc()).plc)')).slice(1), ['8']);
});
test('Förbjuden samlastning och för mycket explosivt: rött och ingen PDF', async () => {
  const run = await app();
  for (const v of ['van', 'truck', 'hook']) { const x = onVeh(run, v, "['0007','',5],['1202','',50]"); assert.equal(x.k, 'mix'); assert.ok(x.over); assert.ok(x.stop); assert.match(btn(x.html, v), /forb/); assert.doesNotMatch(btn(x.html, 'trailer'), /forb/); }
  const y = onVeh(run, 'trailer', "['0004','',16001]"); assert.equal(y.k, 'ex'); assert.ok(y.stop); assert.ok(y.over);
  assert.equal(onVeh(run, 'trailer', "['0004','',16000]").k, null);
});
test('Bil + släp: lasten delas (SäkI 13 mom 54, ADR-S 7.5.2.1), en godsdeklaration per fordon (5.4.1.4.2)', async () => {
  const run = await app(), x = onVeh(run, 'trailer', "['0007','',5],['1202','',50]");
  assert.equal(x.k, null); assert.equal(x.stop, ''); assert.match(x.warn, /Dela lasten.*Bil: UN 0007\. Släp: UN 1202/); assert.doesNotMatch(x.warn, /FÖRBJUDET/);
  assert.deepEqual(x.m.parts, [['1.2F'], []]);
  const pages = JSON.parse(run(`JSON.stringify(dgForm('sv').map(p => p.map(o => o.t).filter(Boolean).join('|')))`));
  assert.equal(pages.length, 2); assert.match(pages[0], /UN 0007/); assert.doesNotMatch(pages[0], /UN 1202/); assert.match(pages[1], /UN 1202/); assert.doesNotMatch(pages[1], /UN 0007/);
  // Tre grupper som alla är förbjudna med varandra går inte att dela på två fordon
  assert.equal(onVeh(run, 'trailer', "['0007','',5],['0004','',5],['1202','',50]").k, 'mix');
});
test('Fel nivå: inget påstående om att skyltar inte behövs', async () => {
  const run = await app();
  for (const v of ['tank', 'tankc', 'fobu']) { const x = onVeh(run, v, DIESEL.replace('5000', '100'), 'MIL', 'VALUE'); assert.ok(x.over); assert.doesNotMatch(x.txt + x.req, /Inga orange skyltar/); assert.match(x.txt, /Välj ADR fullt/); }
  assert.match(onVeh(run, 'truck', "['1202','',100]", 'MIL', 'VALUE').txt, /Inga orange skyltar/);
});

test('A1: fordon och 7,5 t sparas', async () => {
  const run = await app();
  run(`S.veh = 'tank'; S.heavy = true; save()`); assert.equal(run(`store.get('veh') + store.get('heavy')`), 'tanktrue');
});

test('A9 B13 B14: import av egen lista', async () => {
  const run = await app(), csv = 'fbet;fben;un;klass;kg\nM1;"Deg; ""typ A""";0081;1.1D;1 200,5\nM2;Okänd;9999;3;1\nM3;Minus;1203;3;-3\n';
  for (const [a, b] of [['1 200,5', 1200.5], ['1\u00a0200,5', 1200.5], ['1.200,5', 1200.5], ['1,200.5', 1200.5], ['0.0435', 0.0435], ['0,5', 0.5], ['5g', 0.005], ['5 kg', 5], ['-3', null], ['abc', null], ['1.2.3', null]]) assert.equal(run(`csvKg(${JSON.stringify(a)})`), b, a);
  const r = JSON.parse(run(`(() => { const bad = [], o = parseCsv(${JSON.stringify(csv)}, bad); return JSON.stringify({ o, bad }); })()`));
  assert.equal(r.o.length, 2); assert.deepEqual(r.o[0], { fbet: 'M1', fben: 'Deg; "typ A"', un: '0081', cl: '1.1D', kg: 1200.5 }); assert.equal(r.o[1].kg, 0); assert.equal(r.bad.length, 2);
  assert.equal(run('csvText(new Uint8Array([246, 118, 110]).buffer)'), 'övn');
  assert.equal(run('AMKAT.length'), read('data/amkat.csv').trim().split('\n').length - 1);
});
test('filer.json stämmer med alla filer och med VERSION (kör: node tools/filer.mjs)', () => {
  const { version, files } = JSON.parse(read('filer.json')), v = read('app.js').match(/VERSION = '([^']+)'/)[1];
  assert.equal(version, v); assert.equal(JSON.parse(read('data/adr.json')).app, v);
  const want = [...read('sw.js').match(/FILES = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map(m => m[1]).filter(f => f !== './').concat('sw.js');
  assert.deepEqual(Object.keys(files).sort(), want.sort());
  for (const [f, h] of Object.entries(files)) assert.equal(h, require('crypto').createHash('sha256').update(fs.readFileSync(path.join(root, f))).digest('hex'), f);
});
test('Enhet följer ADR-S 1.1.3.6.3: liter, kg eller kärlvolym', async () => {
  const run = await app(), u = (un, v = '') => run(`last('CIV','FULL',[['${un}','${v}',5]]); unitShort(calc().items[0])`);
  for (const un of ['1203', '1790', '1830', '2014', '2015', '3082', '1744']) assert.equal(u(un), 'l', un);
  for (const un of ['1942', '1402', '1005', '1017', '1073', '1001', '1965', '3077', '2588', '1350']) assert.equal(u(un), 'kg', un);
  for (const un of ['1950', '3480', '2794', '3473', '1331']) assert.equal(u(un), 'kg', un);
  for (const un of ['1066', '1072', '1002', '3500', '3511']) assert.equal(u(un), 'l (kärlvolym)', un);
  assert.match(run(`last('CIV','FULL',[['1790','II',5]]); formText()`), /\|5 l\|/);
  assert.match(run(`last('CIV','FULL',[['3316','',5]]); formText()`), /5 \(kg eller l\?\)/);
  assert.match(run(`dgMiss(calc()).join()`), /UN 3316: välj kg eller liter/);
  assert.match(run(`last('CIV','FULL',[['3316','',5,{st:'L'}]]); formText()`), /\|5 l\|/);
});
test('TU17 och TU40: inte tankbil eller tankcontainer', async () => {
  const run = await app();
  for (const un of ['1001', '1076', '1081']) for (const v of ['tank', 'tankc']) assert.ok(run(`last('CIV','FULL',[['${un}','',5]]); tankBad(calc().items,'${v}').length`), un + v);
  assert.equal(run(`last('CIV','FULL',[['1067','',5]]); [tankBad(calc().items,'tank').length, tankBad(calc().items,'tankc').length].join()`), '1,0');
});
test('Flera drivmedel i tank: tankfack ska stå i godsdeklarationen (ADR-S 5.4.1.1.13)', async () => {
  const run = await app();
  assert.match(run(`last('CIV','FULL',[['1202','',5],['1203','',5]]); S.veh='tank'; dgMiss(calc()).join()`), /tankfack/);
  assert.match(run(`S.items.forEach((i,k)=>i.fack='fack '+(k+1)); dgMiss(calc()).filter(x => /tankfack/.test(x[0])).length + formText().replace(/\\|/g, ' ')`), /^0[^]*tankfack: fack 1[^]*tankfack: fack 2/);
});
test('Antal st blir aldrig decimal', async () => {
  const run = await app();
  assert.equal(run(`(i => { setPcs(i); return i.pcs; })({ qty: 500, kgpc: 3 })`), 0);
  assert.equal(run(`(i => { setPcs(i); return i.pcs; })({ qty: 0.3, kgpc: 0.1 })`), 3);
});

const req = (run, mode, level, rows, v = 'truck') => run(`last('${mode}','${level}',${rows}); S.veh = '${v}'; calc().req.map(q => q.t + ' [' + q.s + ']').join('|')`);
test('Övervakning (ADR-S 8.4.1, 8.5 S1(6), S14–S24)', async () => {
  const run = await app(), W = /Övervaka uppställt fordon/;
  assert.match(req(run, 'CIV', 'FULL', "[['0081','',1]]"), /över 0 kg/);
  assert.match(req(run, 'CIV', 'VALUE', "[['0081','',1]]"), W); // gäller också vid 1.1.3.6
  assert.doesNotMatch(req(run, 'CIV', 'FULL', "[['0336','',50]]"), W); assert.match(req(run, 'CIV', 'FULL', "[['0336','',50.1]]"), /över 50 kg/);
  assert.match(req(run, 'CIV', 'FULL', "[['0456','',1]]"), /över 0 kg/); // 1.4S i listan
  assert.match(req(run, 'CIV', 'FULL', "[['0336','',1],['0081','',1]]"), /över 0 kg/); // lägsta gränsen gäller hela lasten
  assert.match(req(run, 'CIV', 'FULL', "[['1017','',1]]"), /S14/);
  assert.doesNotMatch(req(run, 'CIV', 'FULL', "[['1203','',3001]]"), W); assert.match(req(run, 'CIV', 'FULL', "[['1203','',3001]]", 'tank'), /S20/);
  assert.match(req(run, 'MIL', 'VALUE', "[['0012','',1]]"), /ammunition/);
});
test('Förare, utrustning och fordon vid ADR fullt', async () => {
  const run = await app(), b = q => req(run, 'CIV', 'FULL', q), m = q => req(run, 'MIL', 'FULL', q);
  assert.match(b("[['0081','',1]]"), /behörighet för klass 1/); assert.doesNotMatch(b("[['0012','',1]]"), /behörighet för klass 1/); assert.match(m("[['0012','',1]]"), /behörighet för klass 1/);
  assert.match(b("[['2915','',1]]"), /behörighet för klass 7/); assert.doesNotMatch(b("[['2908','',1]]"), /behörighet för klass 7/);
  assert.match(m("[['0081','',1]]"), /dieselmotor/); assert.match(req(run, 'MIL', 'VALUE', "[['0081','',1]]"), /presenning/);
  assert.doesNotMatch(b("[['0081','',1]]"), /ögonsköljning|Skyffel|Flykt/); assert.doesNotMatch(b("[['1965','',1]]"), /ögonsköljning|Skyffel|Flykt/);
  assert.match(b("[['1203','',1]]"), /ögonsköljning[^]*Skyffel/); assert.match(b("[['1017','',1]]"), /Flykt/); assert.doesNotMatch(b("[['1942','III',1]]"), /Skyffel/);
});
test('Tunnelkod för hela lasten (ADR-S 8.6.3.2, 8.6.4)', async () => {
  const run = await app(), t = (rows, v = 'truck') => run(`last('CIV','FULL',${rows}); S.veh='${v}'; (x => x && x.code + ' ' + x.ban)(tunnelOf(calc().items, S.veh === 'tank'))`);
  assert.equal(t("[['1203','',1]]"), 'D/E E'); assert.equal(t("[['1203','',1]]", 'tank'), 'D/E D och E');
  assert.equal(t("[['0081','',1000]]"), 'B1000C C, D och E'); assert.equal(t("[['0081','',1001]]"), 'B1000C B, C, D och E');
  assert.equal(t("[['0161','',3000]]"), 'C5000D D och E'); // exemplet i ADR-S 8.6.4 Anm 1
  assert.equal(t("[['1203','',1],['0161','',1]]"), 'C5000D D och E');
  assert.match(run(`last('CIV','FULL',[['3082','',1]]); calc().warn.map(w => w.t).join()`), /Ingen tunnelrestriktion/);
});
test('Gods utan kategori, gods utanför ADR och borttagna rader', async () => {
  const run = await app();
  assert.match(run(`last('CIV','VALUE',[['3363','',1]]); calc().reason`), /saknar transportkategori/);
  assert.equal(run(`last('CIV','VALUE',[['1845','',0],['1203','',10]]); calc().over`), false);
  assert.equal(run(`last('CIV','FULL',[['0503','',1],['1327','',1]]); calc().mix.conf.length`), 0);
  assert.match(run(`last('CIV','FULL',[['1845','',5]]); calc().stop`), /bara ADR-S 5\.5\.3 gäller/);
  assert.doesNotMatch(run(`last('CIV','FULL',[['1845','',5],['1203','',5]]); formText()`), /UN 1845, KOLDIOXID, FAST, 9/);
  assert.equal(run(`last('CIV','FULL',[['0081','',1],['3541','',1]]); calc().mix.filter(x => x.bad).length`), 0);
  assert.match(run(`calc().mix.map(x => x.t).join()`), /beror på innehållet/);
  assert.ok(run(`last('CIV','VALUE',[['1203','',1]]); S.items.push({ id: 'finns-inte', qty: 5, name: 'Gammal' }); calc().over && /Ta bort/.test(calc().stop) && /Gammal/.test(viewRakna())`));
  assert.ok(run(`viewSummary().length > 100 && last('MIL','FULL',[['0004','',1]]).stop === ''`));
});
test('Speciell tillämpning: syfte och 60 liter (SäkI kap 1 mom 41, 43)', async () => {
  const run = await app(), w = q => run(`last('MIL','SPECIAL',[['1202','',${q}]]); calc().warn.map(x => x.t).join('\\n')`);
  assert.match(w(61), /C gäller inte/); assert.doesNotMatch(w(60), /C gäller inte/); assert.match(w(1), /A inte användas/);
});
test('Civil: FoBu är IBC-kolli, tank är det inte', async () => {
  const run = await app();
  assert.equal(run(`last('CIV','VALUE',[['1202','',900]]); S.veh='fobu'; calc().over`), false);
  assert.equal(run(`last('MIL','VALUE',[['1202','',900]]); S.veh='fobu'; calc().over`), true);
  assert.equal(run(`last('CIV','VALUE',[['1202','',900]]); S.veh='tank'; calc().over`), true);
  for (const v of ['fobu', 'tank', 'tankc', 'hook', 'trailer', 'truck']) for (const l of ['FULL', 'VALUE']) assert.doesNotMatch(run(`last('CIV','${l}',[['1202','',900],['0081','',1]]); S.veh='${v}'; JSON.stringify([marking(calc()).txt, calc().req, calc().warn, calc().src])`), /SäkI/, v + l);
});
test('EX bara vid ADR fullt, UN 0336 har lättnad (särbestämmelse 651)', async () => {
  const run = await app();
  assert.equal(run(`exCard(last('CIV','VALUE',[['0081','',5]]))`), ''); assert.match(run(`exCard(last('CIV','FULL',[['0081','',5]]))`), /EX\/II/);
  assert.match(run(`exCard(last('CIV','FULL',[['0336','',3000]]))`), /krävs inte/); assert.doesNotMatch(run(`exCard(last('CIV','FULL',[['0336','',3001]]))`), /krävs inte/);
});
test('Godsdeklaration: namn, tekniskt namn, klass (ADR-S 3.1.2.2, 3.1.2.8.1, 5.4.1.1.1)', async () => {
  const run = await app(), miss = () => run(`dgMiss(calc()).map(x => x[0]).join('\\n')`);
  run(`last('CIV','FULL',[['1202','',5]])`); assert.match(miss(), /välj ett namn/); assert.match(miss(), /Avsändarens/);
  run(`S.items[0].nm = { sv: 'DIESELOLJA' }`); assert.doesNotMatch(miss(), /välj ett namn/); assert.match(run('formText()'), /UN 1202 DIESELOLJA, 3, FG III/);
  run(`last('CIV','FULL',[['1993','III',5]])`); assert.match(miss(), /tekniska namnet/); assert.match(run('formText()'), /…/);
  run(`S.items[0].tech = 'innehåller xylen'`); assert.match(run('formText()'), /N\.O\.S\. \(innehåller/); assert.doesNotMatch(miss(), /tekniska/);
  assert.equal(run(`docLab(DB.rows.find(e => e.un === '3480'))`), '9'); assert.equal(run(`docLab(DB.rows.find(e => e.un === '2915'))`), '7'); assert.equal(run(`docLab(DB.rows.find(e => e.un === '1017'))`), '2.3 (5.1, 8)');
  assert.equal(run(`nameOpts(DB.rows.find(e => e.un === '0009'), 'sv')`), null); assert.equal(run(`nameOpts(DB.rows.find(e => e.un === '2911'), 'en').length`), 2);
  // Varje val ska börja som ett helt namn, inte som ett fragment
  assert.equal(run(`['sv','en'].flatMap(l => DB.rows.flatMap(e => nameOpts(e, l) || [])).filter(n => n.length < 3 || /^(GUL|UTAN |MED |LÖSNING|SUSPENSION|GEL|YELLOW|WITH|IN |UNDER|NATURLIGT|UTARMAT|VEGETABLE|CUTTINGS|HYDRAULIC|DESENSI|OKÄNSLIG)/.test(n)).join('|')`), '');
});
test('Sökning: handelsnamn, klass och okända namn', async () => {
  const run = await app(), s = q => run(`searchAdr('${q}').map(e => e.un)[0] + ''`);
  assert.equal(s('Aspen'), '1203'); assert.equal(s('E85'), '3475'); assert.equal(s('HVO100'), '1202'); assert.equal(s('AdBlue'), 'undefined');
  assert.ok(run(`searchAdr('klass 3').length && searchAdr('klass 3').every(e => e.c === '3')`)); assert.ok(run(`searchAdr('klass 1.4').every(e => e.cl.startsWith('1.4'))`));
  assert.match(run(`S.q = 'xyzzy'; viewSearch()`), /inte att ämnet är ofarligt/); assert.match(run(`S.q = 'motorolja'; viewSearch()`), /vet inte/);
});
test('SäkI-källor anger alltid kapitel', () => {
  for (const f of ['app.js', 'data/info.json']) assert.doesNotMatch(read(f), /SäkI 13 mom/, f);
});

test('Rökförbud, motor och id-handling för allt farligt gods (ADR-S 8.3.5, 8.3.6, 8.1.2.1 d)', async () => {
  const run = await app(), B = "[['1203','',5]]";
  assert.match(req(run, 'CIV', 'FULL', B), /Rök inte[^]*8\.3\.5/); assert.match(req(run, 'CIV', 'VALUE', B), /Rök inte/); assert.match(req(run, 'MIL', 'SPECIAL', B), /15 m/);
  assert.match(req(run, 'CIV', 'FULL', B), /Stäng av motorn/); assert.doesNotMatch(req(run, 'CIV', 'VALUE', B), /Stäng av motorn|Id-handling/); assert.match(req(run, 'CIV', 'FULL', B), /Id-handling/);
});
test('Gods med hög riskpotential (ADR-S tabell 1.10.3.1.2, 1.10.4)', async () => {
  const run = await app(), hr = (rows, tank, full = true) => run(`last('CIV','FULL',${rows}); highRisk(act(calc().items), ${full}, ${!!tank}).map(i => i.e.un).join()`);
  // Kollin: 0 kg-raderna, inte fotnot b
  for (const u of ['0081', '0456', '1017', '2059', '1310', '1614', '2814', '3549']) assert.equal(hr(`[['${u}','',1]]`), u, u);
  for (const u of ['0012', '0336', '1203', '1965', '1873', '1942', '1950', '2908', '1748']) assert.equal(hr(`[['${u}','',9000]]`), '', u);
  assert.equal(hr(`[['0081','',1],['1017','',1]]`, false, false), '0081'); // 1.1.3.6: bara klass 1
  // Tank: 3000 liter, eller 0 men aldrig under 1.1.3.6.3
  assert.equal(hr(`[['1203','',3000]]`, true), ''); assert.equal(hr(`[['1203','',3001]]`, true), '1203'); assert.equal(hr(`[['1202','',9000]]`, true), '');
  assert.equal(hr(`[['1203','',2000],['1170','II',2000]]`, true), '1203,1170'); assert.equal(hr(`[['1017','',20]]`, true), ''); assert.equal(hr(`[['1017','',21]]`, true), '1017');
  const A = "[['0081','',1]]", mv = req(run, 'MIL', 'VALUE', A), cv = req(run, 'CIV', 'VALUE', A);
  assert.match(mv, /kräver inte skyddsplan[^]*kap 1 mom 47/); assert.doesNotMatch(mv, /Skyddsplan krävs|Id-handling/); assert.match(req(run, 'MIL', 'FULL', A), /Skyddsplan krävs/);
  assert.match(cv, /Skyddsplan krävs[^]*1\.1\.3\.6\.2/); assert.match(cv, /Id-handling/); assert.doesNotMatch(cv, /8\.1\.2\.1 \(d\)/);
  assert.doesNotMatch(req(run, 'CIV', 'VALUE', "[['0012','',1]]"), /Id-handling|Skyddsplan/); assert.match(req(run, 'CIV', 'FULL', "[['2915','',1]]"), /3000 A2/);
});
test('Bara gods utanför ADR, och undantagna kollin i klass 7: inga skyltar eller intyg', async () => {
  const run = await app(), a = req(run, 'CIV', 'FULL', "[['1845','',5]]"), b = req(run, 'CIV', 'FULL', "[['2908','',5]]"), mk = () => run(`(m => JSON.stringify(m.txt) + m.full)(marking(calc()))`);
  assert.doesNotMatch(a, /skylt fram|ADR-intyg|Brandsläckare/); assert.doesNotMatch(b, /Orange skylt|Skriftliga|ADR-intyg \[|ska ha/); assert.match(b, /ADR-intyg krävs inte[^]*Rök inte/);
  assert.match(mk(), /inga orange skyltar.*false/); run(`last('CIV','FULL',[['1845','',5]])`); assert.match(mk(), /bara ADR-S 5\.5\.3.*kvävning.*false/);
  assert.match(req(run, 'CIV', 'FULL', "[['2908','',5],['1203','',5]]"), /Orange skylt[^]*Skriftliga[^]*ADR-intyg/);
});
test('S-koder i kolumn 19: lampa, jordning, temperatur, uppehåll', async () => {
  const run = await app(), f = (q, v, l = 'FULL') => req(run, 'CIV', l, q, v);
  assert.match(f("[['1203','',5]]", 'truck', 'VALUE'), /S2\(1\)/); assert.doesNotMatch(f("[['1203','',5]]", 'tank'), /S2\(1\)/); assert.match(f("[['1203','',5]]", 'tank'), /Jorda/);
  assert.match(f("[['3112','',5]]", 'truck', 'VALUE'), /S4/); assert.match(f("[['3112','',5]]"), /S9/); assert.doesNotMatch(f("[['3112','',5]]", 'truck', 'VALUE'), /S9/);
  assert.doesNotMatch(f("[['3224','',2000]]"), /S8/); assert.match(f("[['3224','',2001]]"), /S8/); assert.match(f("[['1614','',5]]"), /S10/);
});
test('Tank: inga krav om kollin', async () => {
  const run = await app();
  assert.doesNotMatch(req(run, 'CIV', 'FULL', "[['1203','',5]]", 'tank'), /kolli/i); assert.match(req(run, 'CIV', 'FULL', "[['1203','',5]]", 'tankc'), /Lastsäkra tankcontainern/);
  assert.doesNotMatch(run(`viewSummary()`), /Etiketter på kolli/);
});
test('Engelska namn utan radbrytningens bindestreck', () => {
  const d = Object.values(JSON.parse(read('data/en_names.json'))).join('\n');
  assert.doesNotMatch(d, /[A-Z]-(NITRAMINE|METHANE|DEHYDE|SILANE|AMINE|ETHYLENE|ETHANE)\b/); assert.match(d, /WATER-REACTIVE/); assert.match(d, /LSA-II/);
});

test('UN 1845 torris och UN 3359: egna krav, också som last (ADR-S 5.5.3.1.1, 5.5.2.1.1)', async () => {
  const run = await app(), f = (q, l = 'FULL') => req(run, 'CIV', l, q);
  for (const l of ['FULL', 'VALUE']) for (const m of ['CIV', 'MIL']) assert.match(req(run, m, l, "[['1845','',5]]"), /väl ventilerat[^]*5\.5\.3\.3\.3[^]*"KOLDIOXID, FAST" eller "TORRIS"[^]*5\.5\.3\.7\.1[^]*utbildning/, m + l);
  assert.doesNotMatch(f("[['1845','',5]]"), /ställer inga krav/); assert.match(f("[['1845','',5],['1203','',5]]"), /Orange skylt[^]*väl ventilerat/);
  const g = f("[['3359','',1]]"); assert.match(g, /Varningsmärke för gasbehandling[^]*5\.5\.2\.4\.1/); assert.doesNotMatch(g, /Orange skylt|ADR-intyg|Brandsläckare|släckare/);
  assert.equal(run(`last('CIV','FULL',[['1845','',5]]); /FG |eller liter|Miljöfarligt/.test(viewSummary())`), false); f("[['3359','',1]]");
  assert.match(run('marking(calc()).txt.join()'), /Ingen storetikett 9/); assert.equal(run('calc().over'), false);
  assert.match(run(`last('CIV','FULL',[['1845','',5],['1203','',5]]); formText()`), /UN 1845, KOLDIOXID, FAST/);
  run(`last('CIV','FULL',[['3359','',1],['1203','',5]])`); assert.match(run('dgMiss(calc()).join()'), /datum och tid för gasbehandlingen/); assert.equal(run('calc().placards.join()'), '');
});
test('Brandsläckare och utbildning (ADR-S 8.1.4.1, 1.3)', async () => {
  const run = await app();
  assert.match(req(run, 'CIV', 'FULL', "[['1203','',5]]"), /Minst 2 brandsläckare/); assert.match(run(`S.heavy = true; calc().req.map(x => x.t).join()`), /Minst 2 brandsläckare med ABC-pulver, varje på minst 2 kg\. Totalt minst 12 kg, varav en på minst 6 kg\./); run('S.heavy = false');
  for (const m of ['CIV', 'MIL']) for (const v of ['van', 'truck', 'trailer', 'hook', 'fobu', 'tankc', 'tank']) assert.match(run(`last('${m}','FULL',[['1202','',5]]); S.veh='${v}'; calc().req.map(x => x.t).join('\\n')`), /bil och släp tillsammans\. Högst 3,5 t: totalt minst 4 kg\. Över 3,5 t till och med 7,5 t: totalt minst 8 kg, varav en på minst 6 kg\. Över 7,5 t: totalt minst 12 kg, varav en på minst 6 kg\./, m + v);
  assert.match(req(run, 'CIV', 'VALUE', "[['1203','',5]]"), /Minst 1 brandsläckare med ABC-pulver, minst 2 kg/);
  assert.match(read('data/info.json'), /minst 2 st/); assert.doesNotMatch(req(run, 'CIV', 'VALUE', "[['1203','',5]]"), /värdeberäknad/); assert.match(req(run, 'MIL', 'VALUE', "[['1203','',5]]"), /utbildning för värdeberäknad/);
});
test('Het last i tank och uppställt släp (ADR-S 5.3.3, bilaga S 10.2)', async () => {
  const run = await app(), mk = (rows, v, m = 'CIV') => run(`last('${m}','FULL',${rows}); S.veh='${v}'; (m => m.txt.join() + '#' + m.plc.join())(marking(calc()))`);
  assert.match(mk("[['3257','',5]]", 'tank'), /förhöjd temperatur[^#]*båda långsidor och bak[^]*#.*H/); assert.match(mk("[['3257','',5]]", 'tankc'), /alla fyra sidor/); assert.doesNotMatch(mk("[['3257','',5]]", 'truck'), /förhöjd/);
  assert.equal(run(`DB.rows.filter(e => e.un === '3256').map(hotOf).join()`), '0,2'); assert.match(mk("[['2448','',5]]", 'tank'), /om ämnet är minst 100/); assert.doesNotMatch(mk("[['1203','',5]]", 'tank'), /förhöjd/);
  for (const v of ['trailer', 'hook']) assert.match(mk("[['1203','',5]]", v), /Uppställt[^]*bilaga S 10\.2/); assert.doesNotMatch(mk("[['1203','',5]]", 'truck'), /Uppställt/);
});
test('Godsdeklaration: temperaturer, UN 0190 och tecken i PDF', async () => {
  const run = await app(); run(`last('CIV','FULL',[['3231','',5]])`);
  assert.match(run('dgMiss(calc()).join()'), /nödlägestemperatur/); run(`S.items[0].tc = '-10'; S.items[0].te = '0'`); assert.match(run('formText()'), /KONTROLLTEMPERATUR\|? ?-10/); assert.doesNotMatch(run('dgMiss(calc()).join()'), /nödläge/);
  run(`last('CIV','FULL',[['0190','',1]])`); assert.match(run('dgMiss(calc()).join()'), /5\.4\.1\.1\.1 c/); assert.doesNotMatch(run('formText()'), /, ,/);
  assert.equal(run(`PDFENC('LC₅₀ 1‑2')`), 'LC50 1-2');
  assert.equal(run(`DB.rows.flatMap(e => [e.sv, (DB.en || {})[e.id] || '']).filter(n => PDFENC(n).includes('?')).join('|')`), '');
});
test('Godsdeklaration: 1–60 varor ryms på sidorna', async () => {
  const run = await app(), bad = run(`(() => { const out = [];
    for (const [k, f] of [['klass 1', e => e.c === '1' && e.cl], ['klass 3', e => e.c === '3'], ['långa namn', e => e.sv.length > 120], ['blandat', e => ['3', '8', '9'].includes(e.c)]]) {
      const pool = [...new Map(DB.rows.filter(e => f(e) && !forbidden(e) && !spOf(e)).map(e => [e.un, e])).values()];
      for (let n = 1; n <= 60; n++) for (const [mode, level] of [['CIV', 'FULL'], ['MIL', 'VALUE']]) {
        S.mode = mode; S.level = level; S.veh = 'truck'; S.items = Array.from({ length: n }, (_, j) => ({ id: pool[j % pool.length].id, qty: 5, name: n % 7 ? '' : 'Artikel med ett ganska långt namn', tech: n % 5 ? '' : 'x'.repeat(200) }));
        for (const lang of ['sv', 'en']) { const r = calc(), pages = dgPages(lang, r, 'Lastbil'), id = [k, n, level, lang].join(' ');
          pages.forEach((p, q) => p.forEach(o => { const foot = o.t && o.t.startsWith('FM-ADR webb');
            const lo = o.r ? o.r[1] : o.l ? Math.min(o.l[1], o.l[3]) : o.y, hi = o.r ? o.r[1] + o.r[3] : o.l ? Math.max(o.l[1], o.l[3]) : o.y, x2 = o.r ? o.r[0] + o.r[2] : o.l ? Math.max(o.l[0], o.l[2]) : o.x + tw(o.t, o.size, o.bold);
            if ((!foot && lo < 29) || lo < 10 || hi > 832 || x2 > 575) out.push(id + ' sida ' + (q + 1) + ' ' + (o.t || 'ruta') + ' ' + [lo, hi, x2].map(Math.round)); }));
          const t = pages.flat().map(o => o.t || '').join(' '), un = (t.match(/UN \\d{4} /g) || []).length;
          if (un < n) out.push(id + ' varor saknas ' + un); if (!/(22\\. )/.test(t)) out.push(id + ' ruta 22 saknas');
          if (k === 'klass 1' && !t.includes(MF[lang].tot1)) out.push(id + ' summa saknas');
        } } } return out.slice(0, 8).join('\\n'); })()`);
  assert.equal(bad, '');
});

test('Torris som kylmedel: "SOM KYLMEDEL" på kolli och i handling (ADR-S 5.5.3.4.1, 5.5.3.7.1)', async () => {
  const run = await app(), txt = () => run('formText()').replace(/\|/g, ' ');
  assert.equal((req(run, 'CIV', 'FULL', "[['1845','',5],['3373','',5]]").match(/KOLDIOXID, FAST, SOM KYLMEDEL/g) || []).length, 2);
  assert.match(run('dgMiss(calc()).join()'), /last eller kylmedel/); assert.doesNotMatch(txt(), /SOM KYLMEDEL/);
  run(`S.items[0].cool = 'kyl'`); assert.match(txt(), /UN 1845, KOLDIOXID, FAST, SOM KYLMEDEL/); assert.doesNotMatch(run('dgMiss(calc()).join()'), /last eller kylmedel/);
  assert.match(run(`dgForm('en').flat().map(o => o.t || '').join(' ')`), /UN 1845, CARBON DIOXIDE, SOLID, AS COOLANT/);
  run(`S.items[0].cool = 'last'`); assert.doesNotMatch(txt() + run('dgMiss(calc()).join()'), /SOM KYLMEDEL/);
});
test('UN 2211 och 3314 får inte lastas med klass 1, utom 1.4S (särbestämmelse 675)', async () => {
  const run = await app();
  for (const un of ['2211', '3314']) for (const lvl of ['VALUE', 'FULL']) for (const m of ['MIL', 'CIV']) {
    const b = o => run(`last('${m}','${lvl}',[['${un}','',1],['${o}','',1]]).block?.k || ''`);
    for (const o of ['0081', '0160', '0335']) assert.equal(b(o), 'mix', un + o + lvl);
    for (const o of ['0012', '1203', '3221']) assert.equal(b(o), '', un + o + lvl);
  }
  assert.match(run(`last('CIV','FULL',[['0081','',1],['3314','',1]]).warn.map(w => w.s).join()`), /675/);
  assert.match(run(`last('CIV','VALUE',[['3314','',1]]).req.map(r => r.t).join()`), /antändningskällor/);
});
test('Skadade batterier: kategori 0 bara när de är farliga (376, 677)', async () => {
  const run = await app();
  for (const un of ['3090', '3091', '3480', '3481', '3551', '3552']) {
    const c = (bat, x) => run(`last('CIV','VALUE',[['${un}','',100${bat ? `,{bat:'${bat}'}` : ''}]])${x}`), w = '.warn.map(w => w.t).join()';
    for (const b of ['', 'hel', 'stab']) { assert.equal(c(b, '.points'), 300); assert.equal(c(b, '.over'), false); }
    assert.equal(c('farl', '.over'), true); assert.match(c('farl', '.reason'), /transportkategori 0/);
    assert.match(c('', w), /skadat eller defekt/); assert.doesNotMatch(c('hel', w), /skadat/);
    assert.match(c('stab', '.req.map(r => r.t).join()'), /P908.*SKADADE\/DEFEKTA/); assert.match(c('farl', '.req.map(r => r.t).join()'), /P911.*SKADADE\/DEFEKTA/);
  }
  const f = b => { run(`last('CIV','FULL',[['3480','',100,{bat:'${b}'}]])`); return run('formText()').replace(/\|/g, ' '); };
  assert.match(f('farl'), /Transport enligt särbestämmelse 376, Transportkategori 0/);
  assert.match(f('stab'), /särbestämmelse 376/); assert.doesNotMatch(f('stab'), /Transportkategori 0/); assert.doesNotMatch(f('hel'), /376/);
});
test('Fordon och maskiner som last följer bara 666 och 363', async () => {
  const run = await app(), t = (l, x) => run(`last('MIL','FULL',${l}).${x}`);
  for (const un of ['3166', '3171', '3556', '3557', '3558', '3528', '3529', '3530']) for (const lvl of ['VALUE', 'FULL']) {
    const q = run(`last('CIV','${lvl}',[['${un}','',1]]).req.map(r => r.t).join('|')`);
    assert.doesNotMatch(q, /orange skylt fram|ADR-intyg|brandsläckare/i, un); assert.match(q, /som last/);
    assert.equal(run('calc().over'), false); assert.equal(run('calc().placards.length'), 0);
  }
  assert.match(t(`[['3528','',5]]`, 'stop'), /Svara i Räkna/); assert.match(t(`[['3528','',5,{big:'nej'}]]`, 'stop'), /behövs inte/);
  assert.equal(t(`[['3528','',1200,{big:'ja'}]]`, 'stop'), ''); assert.match(run('formText()').replace(/\|/g, ' '), /UN 3528 .*Transport enligt särbestämmelse 363/);
  assert.equal(t(`[['3166','',5],['1203','',100]]`, 'points'), 300);
  run(`S.veh = 'tank'`); assert.equal(run('calc().block.k'), 'tank');
});
test('Särbestämmelse 640X bara i tank', async () => {
  const run = await app(), f = v => { run(`last('CIV','FULL',[['1202','',500]]); S.veh = '${v}'`); return run('formText()').replace(/\|/g, ' '); };
  assert.match(f('tank'), /Särbestämmelse 640K/); assert.doesNotMatch(f('truck'), /640/);
  assert.equal(run('new Set(DB.rows.filter(e => e.x).map(e => e.un)).size'), 25);
});
test('Tillstånd från myndighet', async () => {
  const run = await app(), q = un => run(`last('CIV','FULL',[['${un}','',1]]).req.map(r => r.t + r.s).join('|')`);
  for (const un of ['0190', '0357', '0482', '0132']) assert.match(q(un), /kopia av godkännandet.*5\.4\.1\.2\.1 c/, un);
  assert.match(q('3315'), /ISP/); for (const un of ['3319', '3344', '3343', '3357', '3379', '3380']) assert.match(q(un), /tillstånd från behörig myndighet/, un);
  assert.match(q('3468'), /tillverkningslandet/); assert.match(q('0072'), /särskilt tillstånd/); assert.match(q('0336'), /XX\/YYZZZZ/);
  for (const un of ['0081', '1203']) assert.doesNotMatch(q(un), /behörig myndighet ska ha|tillstånd från/, un);
});
test('UN 3316: förpackningsgruppen bestämmer kategorin (671)', async () => {
  const run = await app(), p = fg => run(`last('CIV','VALUE',[['3316','',10,{fg:'${fg}'}]]).points`);
  assert.deepEqual([p('I'), p('II'), p('III'), p('-')], [500, 30, 10, 30]);
  assert.equal(run(`last('CIV','VALUE',[['3316','',10]]).over`), true); assert.match(run('calc().reason'), /välj förpackningsgrupp/);
});
test('Maskin över 1000 liter: tunnelkoden räknas med (363 l), rätt ord för gas, skadat batteri (667)', async () => {
  const run = await app(), w = rows => run(`last('CIV','FULL',${rows}).warn.map(w => w.t).join('|')`);
  assert.match(w("[['3529','',1,{big:'ja'}],['1203','',9]]"), /hela lasten: B\. Förbjudet att köra i tunnel av kategori B, C, D och E/);
  assert.match(w("[['3528','',1,{big:'ja'}],['1203','',9]]"), /hela lasten: D\./); assert.match(w("[['3528','',1,{big:'nej'}],['1203','',9]]"), /hela lasten: D\/E/);
  assert.doesNotMatch(w("[['3528','',1,{big:'ja'}]]"), /hela lasten/);
  assert.match(w("[['3529','',1,{big:'ja'}]]"), /gasens bränsletank är över 1000 liter \(vattenvolym\)/); assert.doesNotMatch(w("[['3529','',1]]"), /flytande/); assert.match(w("[['3528','',1]]"), /1000 liter flytande bränsle/);
  assert.match(req(run, 'CIV', 'FULL', "[['3171','',1]]"), /Ta bort batteriet.*667 b, c/);
});
test('Lastning, passagerare och certifikat: rätt nivå (1.1.3.6.2)', async () => {
  const run = await app(), q = (m, l, rows, veh) => req(run, m, l, rows, veh);
  const full = /Ta inte med passagerare|parkeringsbromsen|Certifikat om godkännande|lasta och lossa inte på allmän plats|minst 50 m|täckt fordon eller fordon med presenning/;
  for (const un of ['0081', '1203', '1428', '1051', '2814']) assert.doesNotMatch(q('CIV', 'VALUE', `[['${un}','',1]]`), full, un);
  const x = q('CIV', 'FULL', "[['0081','',10]]");
  assert.match(x, /Ta inte med passagerare/); assert.match(x, /parkeringsbromsen/); assert.match(x, /EX\/II- eller EX\/III-fordon/); assert.match(x, /allmän plats i tätt/); assert.match(x, /minst 50 m/); assert.doesNotMatch(x, /SäkI|polisen/);
  assert.match(q('CIV', 'FULL', "[['0081','',1001]]"), /Certifikat om godkännande för EX\/III-fordon/);
  assert.match(q('MIL', 'FULL', "[['0081','',10]]"), /informera alltid polisen/);
  for (const un of ['0012', '0336', '1203']) assert.doesNotMatch(q('CIV', 'FULL', `[['${un}','',10]]`), /Certifikat om/, un);
  for (const l of ['VALUE', 'FULL']) { const t = q('CIV', l, "[['1203','',10]]"); assert.match(t, /Öppna inte kollin/); assert.match(t, /gnistor/); }
  assert.doesNotMatch(q('MIL', 'SPECIAL', "[['1203','',10]]"), /Öppna inte kollin|Personal och/);
  assert.match(q('MIL', 'VALUE', "[['1203','',10]]"), /på flaket samtidigt/); assert.doesNotMatch(q('CIV', 'VALUE', "[['1203','',10]]"), /flaket/);
  for (const un of ['2908', '2915', '2814']) assert.doesNotMatch(q('CIV', 'FULL', `[['${un}','',1]]`), /gnistor/, un);
  assert.match(q('CIV', 'FULL', "[['2978','',1]]"), /gnistor/); assert.doesNotMatch(q('CIV', 'FULL', "[['2908','',1]]"), /passagerare/);
});
test('Certifikat för tank: FL före AT (ADR-S 7.4.2)', async () => {
  const run = await app(), q = (rows, v) => (req(run, 'CIV', 'FULL', rows, v).match(/Certifikat om[^|]*/) || [''])[0];
  assert.match(q("[['1203','',10]]", 'tank'), /FL-fordon \(fast tank över 1/); assert.match(q("[['1824','II',10]]", 'tank'), /AT- eller FL-fordon/);
  assert.match(q("[['1824','II',10],['1203','',10]]", 'tankc'), /för FL-fordon \(tankcontainer över 3/); assert.equal(q("[['1203','',10]]", 'truck'), '');
});
test('Gas, livsmedel och gasflaskor (CV9, CV10, CV28, CV36, V1)', async () => {
  const run = await app(), q = (m, l, un, v) => req(run, m, l, `[['${un}','',1]]`, v);
  for (const l of ['VALUE', 'FULL']) {
    assert.match(q('CIV', l, '1965'), /INGEN VENTILATION.*25 mm/); assert.match(q('CIV', l, '1965'), /gasflaskor: lägg dem/); assert.match(q('CIV', l, '1965'), /kasta inte kollina/);
    assert.match(q('CIV', l, '2810'), /minst 0,8 m/); assert.match(q('MIL', l, '1057'), /tillräcklig ventilation/); assert.doesNotMatch(q('CIV', l, '1203'), /VENTILATION|0,8 m|gasflaskor/);
  }
  assert.doesNotMatch(q('CIV', 'FULL', '1965', 'tank'), /VENTILATION|gasflaskor|Öppna inte kollin/); assert.match(q('CIV', 'FULL', '1428'), /ollin som inte tål fukt/);
  const n = f => run(`DB.rows.filter(e => ${f}).length`);
  assert.deepEqual([1, 9, 10, 28, 36].map(c => n(`(e.cv || []).includes(${c})`)), [597, 249, 198, 956, 216]); assert.deepEqual([1, 2].map(c => n(`(e.v || []).includes(${c})`)), [251, 346]);
  assert.deepEqual(['FL', 'AT', 'EX/III'].map(c => n(`e.vt === '${c}'`)), [750, 1439, 2]);
});
const IT = (un, qty, x = {}) => `[['${un}','',${qty},${JSON.stringify(x)}]]`;
test('LQ och EQ räknas inte och kräver inte ADR (3.4, 3.5, 1.1.3.6.5)', async () => {
  const run = await app();
  for (const how of ['LQ', 'EQ']) for (const m of ['CIV', 'MIL']) {
    const q = req(run, m, 'VALUE', IT('1203', 100, { how }));
    assert.equal(run('calc().points'), 0); assert.equal(run('calc().over'), false); assert.match(run('calc().stop'), /behövs inte/);
    assert.doesNotMatch(q, /brandsläckare|Skriftliga|passagerar/); assert.match(q, how === 'LQ' ? /UN 1203 1 L.*30 kg brutto/ : /\(E2\) högst 30 g eller ml.*500/);
  }
  assert.equal(run(`last('CIV','VALUE',[['1203','',300],['1203','',500,{how:'LQ'}]]).points`), 900); assert.match(run('calc().req.map(r => r.t).join()'), /brandsläckare/);
  assert.equal(run(`last('CIV','VALUE',${IT('0081', 1, { how: 'LQ' })}).points`), 20); // LQ är inte tillåtet: vanliga regler
  assert.equal(run(`last('CIV','VALUE',${IT('1051', 1, { how: 'EQ' })}).points`), run(`last('CIV','VALUE',${IT('1051', 1)}).points`));
  assert.equal((run(`last('CIV','VALUE',${IT('1203', 9000, { how: 'LQ' })}).req.map(r => r.t).join()`).match(/12 ton/g) || []).length, 1); assert.doesNotMatch(req(run, 'CIV', 'VALUE', IT('1203', 8000, { how: 'LQ' })), /12 ton/);
  assert.equal(run(`last('CIV','VALUE',${IT('1203', 1001, { how: 'EQ' })}).block.k`), 'eq'); assert.equal(run(`last('CIV','VALUE',${IT('1203', 1000, { how: 'EQ' })}).block`), null);
  run(`last('CIV','FULL',${IT('1203', 5, { how: 'LQ' })}); S.veh = 'tank'`); assert.equal(run('calc().block.k'), 'lq');
});
test('LQ med klass 1 (7.5.2.4)', async () => {
  const run = await app(), b = un => run(`last('MIL','FULL',[['${un}','',1],['1203','',5,{how:'LQ'}]]).block?.k || ''`);
  for (const un of ['0081', '0160', '0333']) assert.equal(b(un), 'mix', un);
  for (const un of ['0012', '0161', '0499', '0336']) assert.equal(b(un), '', un);
  run(`last('MIL','FULL',[['0081','',1],['1203','',5,{how:'LQ'}]]); S.veh = 'trailer'`); assert.equal(run('calc().split.ok'), true);
});
test('Tömd, ej rengjord: kategori 4, kategori 0 är kvar (1.1.3.6.1, 5.4.1.1.6)', async () => {
  const run = await app(), t = { how: 'TOM' }, f = () => run('formText()').replace(/\|/g, ' ');
  for (const un of ['1203', '1965', '1824', '0081']) { assert.equal(run(`last('CIV','VALUE',${IT(un, 0, t)}).points`), 0, un); assert.equal(run('calc().over'), false, un); assert.equal(run('calc().stop'), '', un); }
  assert.equal(run(`last('CIV','VALUE',${IT('1051', 0, t)}).over`), true); assert.equal(run(`last('MIL','VALUE',${IT('2810', 0, t)}).over`), true);
  run(`last('CIV','VALUE',${IT('1203', 200, t)})`); assert.match(f(), /TÖMD FÖRPACKNING, 3/); assert.doesNotMatch(f(), /200/);
  run(`last('CIV','VALUE',${IT('1965', 0, t)})`); assert.match(f(), /TÖMT KÄRL, 2\.1/);
  run(`last('CIV','FULL',${IT('1203', 0, t)}); S.veh = 'tank'`); assert.match(f(), /TÖMT TANKFORDON, SENASTE LAST: UN 1203/); assert.doesNotMatch(run('calc().req.map(r => r.t).join()'), /7,5 m³/);
  assert.doesNotMatch(req(run, 'CIV', 'VALUE', IT('0081', 0, t)), /Skyddsplan krävs/);
  assert.equal(run(`howOk(DB.rows.find(e => e.un === '2915')).includes('TOM')`), false);
});
test('Fyllnadsgrad i tank (SäkI kap 2 mom 110, ADR-S 4.3.2.2.4)', async () => {
  const run = await app(), q = (m, un, v) => /över 7,5 m³/.test(req(run, m, 'FULL', IT(un, 10), v));
  assert.equal(q('CIV', '1203', 'tank'), true); assert.equal(q('MIL', '1203', 'tankc'), true); assert.equal(q('CIV', '1965', 'tank'), true);
  for (const [un, v] of [['1966', 'tank'], ['1203', 'truck'], ['1203', 'fobu']]) assert.equal(q('CIV', un, v), false, un + v);
});
test('Handlingar i särskilda fall: avfall, före 1990, fyrverkerier, 3 månader, A2', async () => {
  const run = await app(), f = (l = 'sv') => run(`dgForm('${l}').flat().map(o => o.t || '').join(' ')`);
  run(`last('MIL','FULL',${IT('1230', 5, { avf: 1 })})`); assert.match(f(), /UN 1230 AVFALL METANOL/); assert.match(f('en'), /UN 1230 WASTE METHANOL/);
  run(`last('MIL','FULL',${IT('0081', 5, { old: 1 })})`); assert.match(f(), /FÖRPACKAT FÖRE DEN 1 JANUARI 1990/); run(`S.mode = 'CIV'`); assert.doesNotMatch(f(), /1990/);
  run(`last('CIV','FULL',${IT('0336', 5)})`); assert.match(run('dgMiss(calc()).join()'), /D\/BAM1234/); run(`S.items[0].fw = 'D/BAM1234'`); assert.match(f(), /behörig myndighet i D med fyrverkeribeteckningen D\/BAM1234/); assert.doesNotMatch(run('dgMiss(calc()).join()'), /BAM/);
  assert.match(req(run, 'CIV', 'VALUE', IT('1203', 5)), /minst 3 månader/); assert.match(req(run, 'CIV', 'VALUE', IT('2910', 1)), /A2-värdet/); assert.doesNotMatch(req(run, 'CIV', 'FULL', IT('2910', 1)), /A2-värdet|3 månader/);
});
test('Granskning av v0.13.0: tunnel med LQ, 1990–1996, etikett 6.1, tömd 3316, passagerare, avfall i klass 1', async () => {
  const run = await app(), f = (l = 'sv') => run(`dgForm('${l}').flat().map(o => o.t || '').join(' ')`), tun = kg => run(`last('CIV','FULL',[['1203','',${kg},{how:'LQ'}],['3077','',5]]).warn.map(w => w.t).join('|')`);
  assert.match(tun(9000), /kategori E förbjudna/); assert.doesNotMatch(tun(9000), /Ingen tunnelrestriktion/); assert.match(tun(8000), /Ingen tunnelrestriktion/);
  for (const m of ['CIV', 'MIL']) { const q = req(run, m, 'FULL', IT('0081', 5, { o96: 1 })); assert.match(q, /1\.6\.1\.4/); assert.match(f(), /MELLAN DEN 1 JANUARI 1990 OCH DEN 31 DECEMBER 1996/); }
  for (const [un, ja] of [['1727', true], ['2447', true], ['2810', true], ['3373', false], ['1203', false]]) assert.equal(/minst 0,8 m/.test(req(run, 'CIV', 'VALUE', IT(un, 1))), ja, un);
  assert.equal(run(`last('CIV','VALUE',${IT('3316', 0, { how: 'TOM' })}).over`), false); assert.doesNotMatch(run('calc().warn.map(w => w.t).join()'), /förpackningsgrupp/);
  const p = req(run, 'MIL', 'FULL', IT('1203', 5)); assert.equal((p.match(/mom 53/g) || []).length, 1); assert.match(p, /Ta inte med passagerare[^|]*skilt från hytten[^|]*mom 53, ADR-S 8\.3\.1/);
  assert.match(req(run, 'MIL', 'FULL', IT('2908', 1)), /mom 53/);
  run(`last('CIV','FULL',${IT('0081', 5, { avf: 1 })})`); assert.match(f(), /UN 0081 AVFALL /);
  assert.match(run('dgTgl(calc().items[0])'), /Avfall.*1990–1996/); assert.doesNotMatch(run('dgTgl(calc().items[0])'), /före 1990/);
});
// Granskning av v0.13.0: kolumn 16 och 18, kod för kod.
test('Högst 20 000 kg peroxider, självreaktiva och polymeriserande ämnen (7.5.5.3, CV15)', async () => {
  const run = await app(), k = (rows, v = 'truck', m = 'CIV') => run(`last('${m}','FULL',${JSON.stringify(rows)}); S.veh='${v}'; (r => (r.block ? r.block.k : '') + '|' + r.stop)(calc())`);
  for (const m of ['CIV', 'MIL']) { assert.equal(k([['3106', '', 20000]], 'truck', m), '|'); assert.match(k([['3106', '', 20001]], 'truck', m), /^px\|För mycket/); }
  assert.match(k([['3105', '', 25000]]), /^px/);
  assert.match(k([['3106', '', 12000], ['3226', '', 8001]], 'trailer'), /^px/, 'summa på hela transportenheten');
  assert.match(k([['3110', '', 20001]], 'tank'), /^px/); assert.equal(k([['3110', '', 20000]], 'tank'), '|');
  assert.equal(k([['3106', '', 20001, { how: 'LQ' }]]), k([['3106', '', 5, { how: 'LQ' }]]));
  assert.match(run(`last('CIV','FULL',[['3105','',15000]]).warn.map(w=>w.t).join()`), /Kontrollera vikten/);
  assert.equal(run(`DB.rows.filter(e => (e.cv || []).includes(15)).length`), 44);
  for (const un of ['1202', '1203', '1965']) assert.equal(k([[un, '', 25000]]), '|', un);
});
test('CV- och V-koder: rätt krav på rätt nivå (7.5.11, 7.2.4, 1.1.3.6.2)', async () => {
  const run = await app(), s = (un, l = 'FULL', v = 'truck', x = {}) => run(`last('CIV','${l}',[['${un}','',5,${JSON.stringify(x)}]]); S.veh='${v}'; calc().req.map(q=>q.s).join('|')`);
  const n = c => run(`new Set(DB.rows.filter(e => (e.cv || []).includes(${c})).map(e => e.un)).size`);
  assert.deepEqual([2, 11, 12, 13, 14, 21, 22, 23, 24, 25, 26, 27, 29, 34, 35, 37].map(n), [376, 19, 10, 623, 6, 22, 44, 86, 157, 4, 4, 1, 21, 1, 6, 1]);
  for (const [un, c] of [['0081', 'CV2(1)'], ['1003', 'CV11'], ['1950', 'CV12'], ['2810', 'CV13'], ['2029', 'CV14'], ['3111', 'CV21'], ['3101', 'CV22'], ['1402', 'CV23'], ['1442', 'CV24'], ['2814', 'CV25'], ['3245', 'CV26'], ['3245', 'CV27'], ['3101', 'CV29'], ['1052', 'CV34'], ['1748', 'CV35'], ['3170', 'CV37'], ['1003', 'V5']])
    for (const l of ['VALUE', 'FULL']) assert.ok(s(un, l).includes(c), `${un} ${c} ${l}`);
  for (const [un, c, v, x] of [['1479', 'V10'], ['1309', 'V11'], ['1202', 'V12'], ['3550', 'V15'], ['2213', 'V13'], ['1950', 'V14', 'truck', { avf: 1 }], ['0027', 'V3', 'hook']]) {
    assert.match(s(un, 'FULL', v, x), new RegExp(`7\\.2\\.4 [V0-9, ]*${c}\\b`), un); assert.doesNotMatch(s(un, 'VALUE', v, x), new RegExp(`7\\.2\\.4 [V0-9, ]*${c}\\b`), un + ' 1.1.3.6');
  }
  assert.doesNotMatch(s('0027'), /V3/); assert.doesNotMatch(s('1950'), /V14/);
  assert.doesNotMatch(s('1203', 'VALUE'), /7\.5\.11/);
  assert.match(s('2915'), /CV33 \(3\.3\).*1\.7\.6.*CV33 \(1\.1\)/); assert.doesNotMatch(s('2908'), /CV33 \(1\.1\)|CV33 \(3\.3\)/);
});
test('Bulk, UN-nummer först i sök', async () => {
  const run = await app(), w = (un, l = 'FULL', v = 'truck') => /bulktransport/.test(run(`last('CIV','${l}',[['${un}','',5]]); S.veh='${v}'; calc().warn.map(w=>w.t).join()`));
  assert.equal(w('1350'), true); assert.equal(w('1350', 'VALUE'), true); assert.equal(w('1350', 'FULL', 'tank'), false); assert.equal(w('1203'), false);
  assert.equal(run(`isUn('0081') && isUn(' UN 1202 ') && !isUn('9999') && !isUn('008') && !isUn('M1234')`), true);
  const fel = run(`[...new Set(DB.rows.map(e => e.un))].filter(un => { S.addQ = un; const m = addResults().match(/UN (\\d{4})/); return !m || m[1] !== un || searchAdr(un, 15).some(e => e.un !== un); })`);
  assert.equal(fel.length, 0);
  assert.equal(run(`S.addQ = '0081'; const h1 = addResults(), a1 = adrHit(DB.rows.find(e => e.un === '0081'), 'add'); h1.replace('hit grow', 'hit').startsWith('<div class="row">' + a1)`), true);
  assert.equal(run(`S.q = '0081'; const h2 = viewSearch(); h2.indexOf('<h2>Tabell A') < h2.indexOf('<h2>Egen lista')`), true);
});
test('Klass 7 i tank: dosrat och avstånd (CV33 (1.1), (3.3 b), 1.7.6)', async () => {
  const run = await app();
  for (const un of ['2912', '3321', '3322']) for (const m of ['CIV', 'MIL']) for (const v of ['tank', 'tankc', 'truck']) {
    const q = run(`last('${m}','FULL',[['${un}','',100]]); S.veh='${v}'; (r => r.block ? 'STOPP' : r.req.map(q=>q.t+' ['+q.s+']').join('|'))(calc())`), id = [un, m, v].join();
    assert.match(q, /högst 0,1 mSv\/h på 2 meters avstånd.*1\.7\.6/, id); assert.match(q, /håll avstånd till andra människor/i, id);
    assert.equal(/räkna ihop transportindex/.test(q), v !== 'tank', id); assert.equal(/kolli med TI över 10/.test(q), v === 'truck', id); assert.equal(/bara fordonsbesättningen får ha tillträde/.test(q), v !== 'tank', id);
  }
});
// Granskning av v0.14.1: godsdeklarationen (5.4.1.1.19, 5.4.1.2) och skylt för klass 7 (5.3.2.1.4).
const doc = (run, rows, v = 'truck', m = 'CIV') => run(`last('${m}','FULL',${JSON.stringify(rows)}); S.veh='${v}'; (r => ({ miss: dgMiss(r).map(x => x.join(' [')).join('|'), sv: formText().replace(/\\|/g, ' '), en: dgForm('en').flat().map(o => o.t).filter(Boolean).join(' '), sheet: r.items.map(i => dgFields(i) + dgTgl(i)).join(''), stop: r.stop, mk: marking(r), req: r.req.map(q => q.t).join('|') }))(calc())`);
test('Godsdeklaration klass 7: alla uppgifter (5.4.1.2.5)', async () => {
  const run = await app(); let d = doc(run, [['2915', '', 5]]);
  for (const w of ['radionuklid', 'fysikalisk', 'aktivitet i Bq', 'kategori', 'transportindex', 'komplett last', 'åtgärder']) assert.ok(d.miss.includes(w), w);
  assert.doesNotMatch(d.miss, /certifikat|A2|CSI/);
  assert.match(doc(run, [['2978', '', 5]]).miss, /certifikat/); // 5.1.5.2.1 a iv
  const f = { st: 'S', nuk: 'Ir-192', frm: 'fast metall', akt: '500 GBq', kat7: 'III-GUL', ti: '1,2', kl: 'ja', atg: 'Inga särskilda åtgärder', pk: 1, pkd: 'låda' };
  d = doc(run, [['2915', '', 5, f]]);
  assert.doesNotMatch(d.miss, /5\.4\.1\.2\.5/);
  assert.match(d.sv, /\(E\), Ir-192, fast metall, 500 GBq, III-GUL, TI 1,2, KOMPLETT LAST/); assert.match(d.sv, /ÅTGÄRDER FÖR TRANSPORTÖREN: Inga särskilda åtgärder/);
  assert.match(d.en, /III-YELLOW, TI 1,2, EXCLUSIVE USE SHIPMENT/);
  assert.doesNotMatch(doc(run, [['2915', '', 5, { ...f, kat7: 'I-VIT', ti: '' }]]).sv, /TI /);
  assert.match(doc(run, [['3332', '', 5]]).miss, /certifikat/); assert.match(doc(run, [['3327', '', 5]]).miss, /CSI.*certifikat/); assert.match(doc(run, [['3321', '', 5]], 'tank').miss, /multipel av A2/);
  for (const un of ['2908', '2910']) assert.doesNotMatch(doc(run, [[un, '', 5]]).miss, /5\.4\.1\.2\.5/, un);
});
test('Klass 7 som komplett last: skylt med siffror (5.3.2.1.4, 5.3.2.1.6)', async () => {
  const run = await app(), k = (rows, v) => { const m = doc(run, rows, v).mk; return [...m.front].join(); };
  assert.equal(k([['2915', '', 5, { kl: 'ja' }]]), '70,2915'); assert.equal(k([['2915', '', 5, { kl: 'ja' }]], 'hook'), '70,2915');
  assert.equal(k([['2915', '', 5, { kl: 'nej' }]]), ''); assert.equal(k([['2915', '', 5]]), '');
  assert.equal(k([['2915', '', 5, { kl: 'ja' }], ['2916', '', 5, { kl: 'ja' }]]), ''); assert.equal(k([['2915', '', 5, { kl: 'ja' }], ['1202', '', 5]]), '');
});
test('Godsdeklaration: klass 6.2, gas i tank, UN 3509, P101, självreaktiva ämnen (5.4.1.2)', async () => {
  const run = await app(), M = (...a) => doc(run, ...a).miss;
  for (const un of ['2814', '3291']) assert.match(M([[un, '', 5]]), /ansvarig person/, un);
  assert.doesNotMatch(M([['3373', '', 5]]), /ansvarig person/); assert.match(doc(run, [['2814', '', 5, { ans: 'Test, 010-1' }]]).sv, /ANSVARIG PERSON: Test, 010-1/);
  assert.match(M([['1977', '', 5]], 'tankc'), /hålltiden/); assert.doesNotMatch(M([['1977', '', 5]], 'tank'), /hålltiden/); assert.doesNotMatch(M([['1977', '', 5]]), /hålltiden/);
  assert.match(doc(run, [['1977', '', 5, { hall: '24/01/2027' }]], 'tankc').sv, /Hålltiden upphör: 24\/01\/2027/); assert.doesNotMatch(doc(run, [['1977', '', 5, { hall: '-' }]], 'tankc').sv + M([['1977', '', 5, { hall: '-' }]], 'tankc'), /ålltiden/);
  assert.match(M([['3161', '', 5]], 'tank'), /sammansättningen/); assert.doesNotMatch(M([['3161', '', 5]]), /sammansättningen/); assert.doesNotMatch(M([['1978', '', 5]], 'tank'), /sammansättningen/);
  assert.match(M([['1965', '', 5]], 'tank'), /sammansättningen/); assert.doesNotMatch(M([['1965', '', 5, { tech: 'Blandning A0' }]], 'tank'), /sammansättningen/); 
  // I tank gäller bara de tillåtna namnen (581, 582, 583). "Propan" och "butan" är bara komplement (583, fotnot a).
  for (const [un, tech, ok] of [['1965', 'Propan', 0], ['1965', 'Butan', 0], ['1965', 'Blandning C, propan', 1], ['1965', 'blandning a01', 1], ['1965', 'mixture B2', 1], ['1965', 'Blandning F1', 0], ['1965', 'Blandning A3', 0], ['1965', 'Blandning av propan', 0], ['1965', 'C', 0], ['1078', 'R 134a i form a', 0], ['1078', 'Blandning F2', 1], ['1078', 'Blandning C', 0], ['1078', 'blandning', 0]])
    (ok ? assert.doesNotMatch : assert.match)(M([[un, '', 5, { tech }]], 'tank'), /sammansättningen/, `${un} ${tech}`);
  assert.match(M([['1060', '', 5]], 'tank'), /sammansättningen/);
  assert.doesNotMatch(M([['1060', '', 5, { tech: 'Blandning P1' }]], 'tank'), /sammansättningen/); assert.match(doc(run, [['1060', '', 5, { tech: 'Blandning P1' }]], 'tank').sv, /\(Blandning P1\)/);
  assert.match(M([['1012', '', 5]]), /namnet på gasen/); assert.match(doc(run, [['1012', '', 5, { tech: '1-buten' }]]).sv, /BUTEN \(1-buten\)/);
  let d = doc(run, [['3509', '', 0]]); assert.equal(d.stop, ''); assert.match(d.miss, /klasserna för resterna/);
  assert.match(doc(run, [['3509', '', 0, { rest: '6.1 och 3, 4.1' }]]).sv, /\(MED RESTER AV 3, 4\.1, 6\.1\), 9/);
  d = doc(run, [['0081', '', 5, { p101: 1, p101l: 'S' }]]); assert.match(d.sv, /FÖRPACKNINGEN ÄR GODKÄND AV BEHÖRIG MYNDIGHET I S/); assert.match(d.req, /P101: en kopia/); assert.doesNotMatch(doc(run, [['0081', '', 5]]).sv, /P101|FÖRPACKNINGEN ÄR/);
  d = doc(run, [['3101', '', 5, { el1: 1, gk: 1, prv: 1 }]]); assert.match(d.sv, /ETIKETT ENLIGT FÖRLAGA NR 1 KRÄVS EJ, TRANSPORT ENLIGT 2\.2\.52\.1\.8, TRANSPORT ENLIGT 2\.2\.52\.1\.9/); assert.match(d.req, /kopia av myndighetens/);
  assert.match(doc(run, [['3225', '', 5, { gk: 1 }]]).sv, /2\.2\.41\.1\.13/); assert.doesNotMatch(doc(run, [['3105', '', 5]]).sheet, /etikett 1/); assert.doesNotMatch(doc(run, [['3532', '', 5]]).sheet, /Prov/);
  assert.match(doc(run, [['1978', '', 5, { k41: 1 }]]).sv, /TRANSPORT ENLIGT 4\.1\.6\.10/);
  assert.equal(run(`last('CIV','FULL',[['2915','',5]]); const k1 = sigKey(); S.items[0].nuk = 'X'; k1 !== sigKey()`), true);
});
test('Tank: TU-koder, LC50 och kontroll före lastning (4.3.5, 4.3.2, 7.5.1.2)', async () => {
  const run = await app(), TU6 = ['1953', '1955', '1967', '3160', '3162', '3303', '3304', '3305', '3306', '3307', '3308', '3309', '3310', '3355'], b = v => run(`(b => b && [b.k, b.t, !!b.stop])(vehBlock(calc().items, '${v}', calc().mix))`);
  assert.deepEqual([...new Set(run(`JSON.stringify(DB.rows.filter(tu6).map(e => e.un))`).match(/\d{4}/g))].sort(), TU6);
  for (const un of TU6) for (const v of ['tank', 'tankc']) {
    let d = doc(run, [[un, '', 5]], v); assert.match(d.stop, /svara på frågan om LC50/, un); assert.equal(b('truck'), null, un);
    const txt = () => run(`(r => [r.reason, r.warn.map(w => w.t).join(), JSON.stringify(marking(r).txt)].join('|'))(calc())`); assert.match(txt(), /STOPP: UN.*\|.*STOPP: UN.*\|.*STOPP: UN/, un); assert.doesNotMatch(txt(), /FÖRBJUDET/, un);
    d = doc(run, [[un, '', 5, { lc: 'lag' }]], v); assert.match(d.stop, /under 200 ppm/, un); assert.match(txt(), /FÖRBJUDET: UN.*\|.*FÖRBJUDET: UN.*\|.*FÖRBJUDET: UN/, un); assert.doesNotMatch(txt(), /STOPP/, un);
    d = doc(run, [[un, '', 5, { lc: 'ok' }]], v); assert.equal(d.stop, '', un);
  }
  const q = (rows, v) => doc(run, rows, v).req;
  assert.match(q([['1381', '', 5]], 'tank'), /skyddslocket|Skyddslocket/i); assert.match(q([['1381', '', 5]], 'tank'), /minst 12 cm vatten/); assert.match(q([['1381', '', 0, { how: 'TOM' }]], 'tank'), /tömd tank: Fyll den tömda tanken med kväve/); assert.doesNotMatch(q([['1381', '', 0, { how: 'TOM' }]], 'tank'), /minst 12 cm vatten|godkänd för ämnet/);
  assert.match(q([['2813', '', 5]], 'tank'), /0,5 bar övertryck under hela transporten\. Efter tömning: fyll den tömda/); assert.match(q([['1789', '', 5]], 'tank'), /pH är 5,0–8,0/); assert.doesNotMatch(q([['1381', '', 5]]), /Skyddslocket|cm vatten/);
  assert.match(q([['1202', '', 5]], 'tank'), /godkänd för ämnet.*6 år, och täthet 3 år/); assert.match(q([['1202', '', 5]], 'tankc'), /5 år, och täthet 2½ år/); assert.doesNotMatch(q([['1202', '', 5]]), /godkänd för ämnet/);
  assert.match(q([['1202', '', 5]]), /högst 5 år från tillverkningen/); assert.match(q([['1202', '', 5]], 'fobu'), /FoBu och andra IBC-behållare: kontrollera datum/); assert.doesNotMatch(q([['1965', '', 5]]), /5 år från tillverkningen|IBC/); assert.doesNotMatch(q([['2908', '', 5]]), /Före lastning/);
  assert.match(doc(run, [['0012', '', 5]], 'truck', 'MIL').req, /Klickad eller skadad ammunition/); assert.doesNotMatch(q([['0012', '', 5]]), /Klickad/);
  // Varje TU-kod i tabellen har en text (TU6 är en fråga).
  assert.deepEqual(JSON.parse(run(`JSON.stringify([...new Set(DB.rows.flatMap(e => e.tu || []))].filter(n => n !== 6 && !TU.some(t => t[0] === n)))`)), []);
  // Engelska texter enligt ADR 2025 (5.4.1.2.3, 1.6.1.3, 1.6.1.4).
  assert.match(doc(run, [['3101', '', 5, { gk: 1, prv: 1 }]]).en, /CARRIAGE IN ACCORDANCE WITH 2\.2\.52\.1\.8, CARRIAGE IN ACCORDANCE WITH 2\.2\.52\.1\.9/);
  assert.match(doc(run, [['0012', '', 5, { old: 1 }]], 'truck', 'MIL').en, /MILITARY GOODS PACKAGED PRIOR TO 1 JANUARY 1990/); assert.match(doc(run, [['0012', '', 5, { o96: 1 }]]).en, /GOODS OF CLASS 1 PACKAGED BETWEEN 1 JANUARY 1990 AND 31 DECEMBER 1996/);
});
test('Förpackning och IBC: 450 liter, ren form, ångtryck, P099, säckar, stapling, X/Y/Z, grupp J, batterier (4.1.4)', async () => {
  const run = await app(), q = (rows, v, m) => doc(run, rows, v, m).req, id = (ids, v, x = {}) => run(`S.mode='CIV';S.level='FULL';S.veh='${v}';S.items=${JSON.stringify([].concat(ids).map(id => ({ id, qty: 5, ...x })))};(r => JSON.stringify({ stop: r.stop, k: r.block && r.block.k, ask: r.block && r.block.ask, req: r.req.map(q => q.t).join('|'), warn: r.warn.map(w => w.t).join('|') }))(calc())`), J = (...a) => JSON.parse(id(...a));
  const liten = ['592', '1221', '499', '509', '565', '583', '626', '634', '658', '663', '690', '1227', '1349', '1355'], ren = ['532', '603', '629', '649', '1240', '1497', '1537', '1703', '1826', '1836'];
  assert.deepEqual(JSON.parse(run('JSON.stringify(DB.rows.filter(ibc450).map(e => e.id))')).sort(), [...liten].sort());
  assert.deepEqual(JSON.parse(run(`JSON.stringify(DB.rows.filter(e => pi(e, 'B8') && e.c === '3').map(e => e.id))`)).sort(), [...ren].sort());
  for (const i of liten) { assert.match(J(i, 'fobu').stop, /högst 450 liter/, i); assert.equal(J(i, 'truck').stop, '', i); assert.match(J(i, 'truck').req, /IBC-behållare får vara på högst 450 liter/, i); }
  for (const i of ren) {
    assert.match(J(i, 'fobu').stop, /svara i Räkna/, i); assert.equal(J(i, 'fobu').ask, 'Svara om ren form'); assert.match(J(i, 'fobu', { rn: 'ren' }).stop, /i ren form får inte lastas i FoBu/, i); assert.equal(J(i, 'fobu', { rn: 'ren' }).ask, undefined);
    assert.equal(J(i, 'fobu', { rn: 'mix' }).stop, '', i); assert.equal(J(i, 'truck').stop, '', i); assert.match(J(i, 'truck').req, /får inte vara i IBC-behållare i ren form/, i); assert.doesNotMatch(J(i, 'truck', { rn: 'mix' }).req, /i ren form/, i);
  }
  // Andra rader med samma UN-nummer får vara i FoBu.
  for (const un of ['1263', '1993', '1202', '1203']) assert.ok(JSON.parse(run(`JSON.stringify(DB.rows.filter(e => e.un === '${un}').map(e => e.id))`)).some(i => J(i, 'fobu').stop === ''), un);
  assert.match(J('946', 'truck').req, /UN 1593: får inte vara i IBC/); assert.match(q([['1203', '', 5]], 'fobu'), /110 kPa vid 50 °C/); assert.doesNotMatch(q([['1202', '', 5]], 'fobu'), /110 kPa|Stapla/);
  // FoBu med annat gods: kollit räknas som kolli på samma fordon.
  assert.equal(J(['592', run(`DB.rows.find(e => e.un === '1202').id`)], 'fobu').stop, '');
  assert.match(q([['1790', '', 5]]) + JSON.parse(run(`JSON.stringify(DB.rows.filter(e => e.un === '1790').map(e => e.id))`)).map(i => J(i, 'truck').req).join(), /högst 2 år gamla/);
  assert.match(q([['3257', '', 5]]), /P?bara förpackning som myndigheten har godkänt/); assert.match(doc(run, [['3257', '', 5, { p99: 1 }]]).sv, /FÖRPACKNINGEN ÄR GODKÄND AV BEHÖRIG MYNDIGHET/); assert.doesNotMatch(doc(run, [['3257', '', 5, { p99: 1 }]], 'tank').sv, /FÖRPACKNINGEN ÄR/); assert.match(doc(run, [['3257', '', 5, { p99: 1 }]]).en, /PACKAGING APPROVED BY THE COMPETENT AUTHORITY/);
  assert.match(q([['2590', '', 5]]), /i säckar: täckt fordon, eller säckarna/); assert.match(q([['2590', '', 5]], 'hook'), /i säckar: sluten container/); assert.match(q([['1339', '', 5]]), /i säckar: bara täckt fordon/); assert.doesNotMatch(q([['1326', '', 5]]), /i säckar: bara/);
  assert.match(q([['1203', '', 5], ['1202', '', 5]]), /UN 1203 \(FG II\): märkt X eller Y\. UN 1202 \(FG III\): märkt X, Y eller Z/); assert.doesNotMatch(q([['1965', '', 5]]), /typgodkänd/);
  assert.match(q([['1202', '', 5]], 'truck', 'MIL'), /högst 3 m.*Mjuka kollin/); assert.doesNotMatch(q([['1202', '', 5]], 'tank'), /Stapla|typgodkänd/);
  assert.match(q([['0247', '', 5]]), /grupp J är tillåten/); assert.doesNotMatch(q([['0081', '', 5]]), /grupp J/);
  for (const un of ['2794', '2795', '2800', '3028']) { const i = run(`DB.rows.find(e => e.un === '${un}').id`); assert.match(J(i, 'truck').warn, /ADR gäller inte om batterierna är hela/, un); assert.match(J(i, 'truck').req, /batteribehållare/, un); }
});
test('Gasflaskor, riktningspilar, fyllnadsgrad, klass 1 och bärgningsförpackning (4.1.1, 4.1.5–4.1.7, 7.5.1.5)', async () => {
  const run = await app(), q = (rows, v, m) => doc(run, rows, v, m).req;
  for (const un of ['1978', '1965', '3500', '3510', '1052', '1051', '2495']) assert.match(q([[un, '', 5]]), /ventilerna ska vara stängda under hela transporten.*märkningen på kärlet/, un);
  for (const un of ['1950', '2037', '1057', '3164', '1202']) assert.doesNotMatch(q([[un, '', 5]]), /ventilerna ska vara|kryokärl/, un);
  assert.doesNotMatch(q([['1978', '', 5]], 'tank'), /gasflaskor och andra tryckkärl|bärgning/);
  assert.match(q([['1977', '', 5]]), /slutna kryokärl.*öppna kryokärl \(högst 450 liter\)/); assert.match(q([['1073', '', 5]]), /UN 1073: får inte vara i öppna kryokärl/);
  assert.match(q([['1202', '', 5], ['1381', '', 5]]), /pilarna uppåt.*under torrt farligt gods/); assert.doesNotMatch(q([['1202', '', 5]]), /under torrt/); assert.match(q([['1977', '', 5]]), /pilarna uppåt/);
  for (const [un, v] of [['1965', 'truck'], ['0081', 'truck'], ['1381', 'truck'], ['0173', 'truck'], ['1202', 'tank'], ['1202', 'fobu']]) assert.doesNotMatch(q([[un, '', 5]], v), /lasta dem med pilarna uppåt/, un);
  assert.match(q([['1202', '', 5]]), /under 60 °C: 90 %, under 100 °C: 92 %, under 200 °C: 94 %, under 300 °C: 96 %, annars 98 %/); assert.match(q([['1202', '', 5]], 'fobu'), /FoBu och andra IBC-behållare: högst 98 % vid 50 °C/); for (const un of ['1978', '0081', '1381', '1052']) assert.doesNotMatch(q([[un, '', 5]]), /Fyller ni/, un);
  assert.match(q([['0081', '', 5]]), /UN 0081: förpackningen ska vara typgodkänd.*X eller Y.*\(välj 1990–1996 i/); assert.match(q([['0081', '', 5]], 'truck', 'MIL'), /1990–1996 eller före 1990/);
  assert.match(q([['3103', '', 5]]), /UN 3103: förpackningen ska.*metallförpackning/); assert.match(q([['3104', '', 5]]), /UN 3104: förpackningen ska/); assert.doesNotMatch(q([['3104', '', 5]]), /metallförpackning/);
  assert.match(q([['1202', '', 5]], 'truck', 'MIL'), /åtskilt från andra kollin/); assert.doesNotMatch(q([['1202', '', 5]]), /åtskilt från andra kollin/); assert.doesNotMatch(q([['1202', '', 5]], 'tank', 'MIL'), /åtskilt från andra kollin/);
  assert.match(q([['1230', '', 5]], 'truck'), /UN 1230 i IBC-behållare: bara om ångtrycket/);
  let d = doc(run, [['1202', '', 5, { brg: 1, pk: 1 }]]); assert.match(d.sv, /1 kolli, UN 1202.*BÄRGNINGSFÖRPACKNING/); assert.match(d.en, /1 package, UN 1202.*SALVAGE PACKAGING/); assert.match(d.en, /Truck/); assert.doesNotMatch(d.en, /Lastbil/);
  d = doc(run, [['1978', '', 5, { brg: 1, pk: 2 }]]); assert.match(d.sv, /2 kollin.*BÄRGNINGSTRYCKKÄRL/); assert.match(d.en, /2 packages.*SALVAGE PRESSURE RECEPTACLE/);
  assert.doesNotMatch(doc(run, [['1202', '', 5, { brg: 1 }]], 'tank').sv, /BÄRGNING/); assert.match(doc(run, [['3500', '', 5, { k41: 1 }]]).sv, /4\.1\.6\.10/);
  assert.match(q([['1614', '', 5]]), /UN 1614: bara förpackning som myndigheten har godkänt \(eller förpackning/);
  assert.equal(run(`last('CIV','FULL',[['1202','',5]]); const k9 = sigKey(); S.items[0].brg = 1; k9 !== sigKey()`), true);
  assert.deepEqual(JSON.parse(run(`JSON.stringify(VEH.map(v => v[0]).filter(v => !VEH_EN[v]))`)), []);
});
test('Samemballering, P200 utanför klass 2 och stora tömda föremål (4.1.10, 4.1.6, 4.1.3.8)', async () => {
  const run = await app(), q = (rows, v, m) => doc(run, rows, v, m).req, A = /Olika farligt gods i samma kolli/, K = /packa bara gods med samma UN-nummer/;
  assert.match(q([['1202', '', 5], ['1824', '', 5]]), A); assert.match(q([['1202', '', 5], ['1824', '', 5]]), /högst 100 kg/); assert.doesNotMatch(q([['1202', '', 5], ['1824', '', 5]]), K);
  for (const [r, v] of [[[['1202', '', 5]]], [[['1202', '', 5], ['1202', '', 9]]], [[['1202', '', 5], ['1203', '', 5]], 'tank'], [[['1202', '', 5], ['1203', '', 5]], 'fobu'], [[['1202', '', 5], ['1824', '', 0, { how: 'TOM' }]]]]) assert.doesNotMatch(q(r, v), A, JSON.stringify(r));
  assert.match(q([['0012', '', 5], ['0081', '', 5]]), K); assert.doesNotMatch(q([['0012', '', 5], ['0081', '', 5]]), A); assert.match(q([['0012', '', 5], ['1202', '', 5]]), K); assert.match(q([['0012', '', 5]]), K); assert.match(q([['0012', '', 5]]), /Fler än två: skriv "GODS MED UN-NUMMER"/); assert.doesNotMatch(q([['0012', '', 5, { how: 'LQ' }]]), K); assert.doesNotMatch(q([['1202', '', 5]]), K);
  assert.match(q([['2915', '', 5], ['2916', '', 5]]), /Klass 7: packa bara/); assert.doesNotMatch(q([['2915', '', 5], ['2916', '', 5]]), /högst 100 kg/);
  assert.match(q([['1202', '', 5, { how: 'LQ' }], ['1263', '', 5, { how: 'LQ' }]]), /LQ och EQ: packa aldrig ihop/); assert.doesNotMatch(q([['1202', '', 5, { how: 'LQ' }]]), /LQ och EQ: packa/);
  for (const un of ['1051', '1052', '1745', '1746', '2495']) { assert.doesNotMatch(q([[un, '', 5]]), /typgodkänd|högst 5 år|lasta dem med pilarna uppåt|Fyller ni/, un); assert.match(q([[un, '', 5]]), /ventilerna ska vara stängda/, un); }
  const T = (un, v) => q([[un, '', 0, { how: 'TOM' }]], v), S8 = /stort tömt föremål/; assert.match(T('1202'), S8); for (const [un, v] of [['1202', 'tank'], ['1202', 'fobu'], ['1965', 'truck'], ['0081', 'truck']]) assert.doesNotMatch(T(un, v), S8, un + v);
});
test('Övningskörning, språk, stuvningsintyg och bensin från depå (bilaga S 10.8 och 17.5, 5.4.1.4.1, 5.4.2)', async () => {
  const run = await app(), O = /Övningskör inte/, G = /gasåterföring/, B = /vidare med båt/;
  for (const m of ['CIV', 'MIL']) { assert.match(doc(run, [['1202', '', 5]], 'truck', m).req, O); assert.match(doc(run, [['1203', '', 5]], 'tank', m).req, G); }
  assert.doesNotMatch(doc(run, [['2908', '', 5]]).req, O); assert.doesNotMatch(run(`S.level='VALUE';S.mode='CIV';calc().req.map(q => q.t).join('|')`), O);
  assert.match(doc(run, [['1203', '', 5]], 'tankc').req, G); for (const [un, v, x] of [['1203', 'truck'], ['1203', 'fobu'], ['1202', 'tank'], ['1203', 'tank', { how: 'TOM' }]]) assert.doesNotMatch(doc(run, [[un, '', 5, x || {}]], v).req, G, un + v);
  for (const v of ['truck', 'hook', 'fobu']) { doc(run, [['1202', '', 5]], v); assert.match(run('dgNote()'), B, v); } for (const v of ['tank', 'tankc']) { doc(run, [['1202', '', 5]], v); const d = run('dgNote()'); assert.doesNotMatch(d, B, v); assert.match(d, /Utomlands: ta med både/); }
});
test('Släp, brandsläckare, vikt, container och godsdeklaration i hytten (8.1.1, 8.1.4, 8.3.8, 7.1.3, 8.1.2.1)', async () => {
  const run = await app(), q = (l, v, m, un = '1202') => { doc(run, [[un, '', 5]], v, m); return run(`S.level='${l}';calc().req.map(q => q.t + ' [' + q.s).join('|')`); };
  for (const m of ['CIV', 'MIL']) for (const l of ['VALUE', 'FULL']) {
    const r = q(l, 'truck', m); assert.match(r, /Brandsläckare: hel plomb.*8\.1\.4\.5/, m + l); assert.match(r, /Godsdeklaration \(transportdokument\) i förarhytten/, m + l); assert.match(r, /får inte bli överlastat/, m + l);
    (l === 'FULL' ? assert.match : assert.doesNotMatch)(r, /högst ett släp/, m + l); (m === 'MIL' ? assert.match : assert.doesNotMatch)(r, /Kontrollerad inom 1 år/, m + l); (m === 'MIL' || l === 'FULL' ? assert.match : assert.doesNotMatch)(r, /ska kunna använda den/, m + l);
  }
  const s = q('SPECIAL', 'truck', 'MIL'); assert.match(s, /Transportdokument \(fraktsedel/); assert.match(s, /Brandsläckare: hel plomb[^|]*\[SäkI 13 kap 2 mom 40\|/); assert.doesNotMatch(s, /förarhytten|överlastat/);
  assert.match(q('FULL', 'truck', 'CIV', '2908'), /Transportdokument \(fraktsedel.*högst ett släp/);
  for (const v of ['hook', 'tankc']) assert.match(q('FULL', v, 'CIV'), /ontainern ska vara godkänd enligt CSC/, v); for (const v of ['truck', 'tank', 'fobu']) assert.doesNotMatch(q('FULL', v, 'CIV'), /CSC/, v);
});
test('Militärt: uppvärmning, heta föremål, engångsbehållare, uppställning, tank och handelsnamn (SäkI 13), stöldskydd (1.10.3.3)', async () => {
  const run = await app(), q = (it, l = 'FULL', v = 'truck', m = 'MIL') => { doc(run, it, v, m); return run(`S.level='${l}';calc().req.map(q => q.t + ' [' + q.s).join('|')`); };
  const A = [['0012', '', 5]], EL = /bara med elektrisk motorvärmare/, B = /bara tillåten med Motorvärmare 271/, N = /Värm inte fordonet med blåslampa/, H = /heta tältspisar/, U = /avskild från huvudvägar/, F = /slangar och rör är tömda/, M = /märkmaterielsats/;
  assert.match(q(A), /elektrisk motorvärmare[^|]*mom 37, kap 2 mom 93\|/); assert.doesNotMatch(q(A), B); for (const l of ['VALUE', 'SPECIAL']) { assert.match(q(A, l), B, l); assert.doesNotMatch(q(A, l), EL, l); assert.match(q(A, l), H, l); }
  assert.match(q([['0081', '', 900]], 'VALUE'), EL); // över 1000: inte värdeberäknad mängd
  for (const v of ['tank', 'tankc', 'fobu']) { const r = q([['1202', '', 5]], 'FULL', v); assert.match(r, /elektrisk motorvärmare[^|]*kap 2 mom 128\|/, v); assert.match(r, F, v); assert.match(r, M, v); assert.doesNotMatch(q([['1202', '', 5]], 'VALUE', v), B, v); }
  const k = q([['1202', '', 5]]); assert.match(k, N); assert.doesNotMatch(k, EL); for (const x of [H, F, M]) assert.doesNotMatch(k, x);
  assert.match(k, U); assert.match(q([['1202', '', 5]], 'VALUE'), U); assert.doesNotMatch(q([['1202', '', 5]], 'SPECIAL'), U);
  for (const l of ['VALUE', 'FULL']) for (const x of [EL, B, N, H, U, F, M, /engångsbehållare/, /FM FG 1000/]) for (const [un, v] of [['0012', 'truck'], ['1202', 'tank'], ['2037', 'truck']]) assert.doesNotMatch(q([[un, '', 5]], l, v, 'CIV'), x, un + l);
  assert.match(q([['1203', '', 5]], 'FULL', 'tank', 'CIV'), /Förbränningsvärmare .* är förbjuden vid lastning/); assert.equal((q([['1203', '', 5]], 'FULL', 'tank').match(/Förbränningsvärmare/g) || []).length, 1);
  const g = cl => run(`(() => { S.mode='MIL'; S.veh='truck'; const e = DB.rows.find(e => e.un === '2037' && e.cl === '${cl}'); return ['SPECIAL','VALUE','FULL'].map(l => { S.level = l; S.items = [{ id: e.id, qty: 1 }]; return calc().req.some(q => /engångsbehållare med brandfarlig gas/.test(q.t)); }).join(); })()`);
  for (const c of ['5F', '5TF', '5TFC']) assert.equal(g(c), 'true,true,true', c); for (const c of ['5A', '5O', '5T']) assert.equal(g(c), 'false,false,false', c);
  for (const how of ['LQ', 'TOM']) assert.equal(run(`S.level='VALUE'; S.items=[{ id: DB.rows.find(e => e.un === '2037' && e.cl === '5F').id, qty: 1, how: '${how}' }]; calc().req.some(q => /engångsbehållare med brandfarlig gas/.test(q.t))`), true, how);
  for (const un of ['0081', '0082', '0083', '0084', '0241', '0331', '0332']) {
    assert.match(q([[un, '', 5]], 'FULL', 'truck', 'CIV'), /handelsnamnet på kollit\. \[ADR-S 3\.3 \(617\)/, un); assert.match(q([[un, '', 5]]), /handelsnamnet på kollit\. Det ska också stå i godsdeklarationen\. \[SäkI 13 kap 2 mom 79, 84/, un);
    assert.match(doc(run, [[un, '', 5]], 'truck', 'MIL').sv, /HANDELSNAMN: …/, un); assert.match(run(`dgMiss(calc()).join('|')`), /handelsnamnet på sprängämnet/, un); assert.doesNotMatch(doc(run, [[un, '', 5]]).sv, /HANDELSNAMN/, un); assert.doesNotMatch(run(`dgMiss(calc()).join('|')`), /handelsnamn/i, un);
  }
  const d = doc(run, [['0081', '', 5, { hn: 'Testdeg 1' }]], 'truck', 'MIL'); assert.match(d.sv, /HANDELSNAMN: Testdeg 1/); assert.match(run(`dgForm('en').flat().map(o => o.t || '').join(' ')`), /TRADE NAME: Testdeg 1/); assert.doesNotMatch(run(`dgMiss(calc()).join('|')`), /handelsnamn/i); assert.doesNotMatch(q(A), /handelsnamnet/);
  const S = /Stöldskydd för fordon och last/; assert.match(q(A.map(() => ['0081', '', 5]), 'FULL', 'truck', 'CIV'), S); assert.match(q([['0081', '', 5]], 'VALUE', 'truck', 'CIV'), S); assert.match(q([['0081', '', 5]]), /larm och system för övervakning/); assert.doesNotMatch(q([['0081', '', 5]], 'VALUE'), S); assert.match(q([['1017', '', 5]]), S); assert.doesNotMatch(q([['1202', '', 5]]), S);
  assert.match(q([['1202', '', 5]], 'VALUE'), /gäller i 10 år/); assert.match(k, /gäller i 5 år\. Ta också med militärt förarbevis/); assert.match(q([['1202', '', 5]], 'FULL', 'truck', 'CIV'), /Det gäller i 5 år\. \[/);
});
test('Radera alla uppgifter: allt med fmadr. tas bort, annat är kvar', async () => {
  const run = await app();
  run(`localStorage.setItem('annat', '1'); last('CIV','FULL',[['1202','',10]]); save(); store.set('tpl', [1]); store.set('own', [1]); store.set('dg', { a: 1 }); store.set('dgsig', { s21: 1 }); store.set('light', true); store.wipe(); Object.assign(S, start())`);
  assert.equal(run('localStorage.length'), 1);
  assert.equal(run(`localStorage.getItem('annat')`), '1');
  assert.equal(run('S.items.length + S.mode + S.level + S.veh'), '0MILVALUEtruck');
});
test('Tömd tank med utgången kontroll, avfall med uppskattad mängd, torris runt kollin och uppehåll med ammunition', async () => {
  const run = await app(), T = { how: 'TOM' }, K = /TRANSPORT ENLIGT 4\.3\.2\.4\.4/, UPP = /MÄNGDEN UPPSKATTAD I ENLIGHET MED 5\.4\.1\.1\.3\.2/, tgl = () => run('calc().items.map(dgTgl).join()'), en = () => run(`dgForm('en').flat().map(o => o.t || '').join(' ')`);
  for (const v of ['tank', 'tankc']) {
    let d = doc(run, [['1202', '', 0, T]], v); assert.match(d.req, /Tömd, ej rengjord tank får då bara köras till kontroll\. Välj det i godsdeklarationen/, v); assert.doesNotMatch(d.sv, K, v); assert.match(tgl(), /data-k="k43"/, v); assert.doesNotMatch(tgl(), /data-k="avf"/, v);
    d = doc(run, [['1202', '', 0, { ...T, k43: 1 }]], v); assert.match(d.sv, K, v); assert.match(en(), /CARRIAGE IN ACCORDANCE WITH 4\.3\.2\.4\.4/, v);
    assert.equal(/UN-tank: texten behövs inte/.test(d.req), v === 'tankc');
  }
  for (const [x, v] of [[{ ...T, k43: 1 }, 'truck'], [{ ...T, k43: 1 }, 'fobu'], [{ k43: 1 }, 'tank']]) { assert.doesNotMatch(doc(run, [['1202', '', 5, x]], v).sv, K, v); assert.doesNotMatch(tgl(), /k43/, v); }
  let d = doc(run, [['1202', '', 5, { avf: 1 }]]); assert.match(d.req, /mängden får bara uppskattas.*lista över förpackningarna/); assert.doesNotMatch(d.sv, UPP); assert.match(tgl(), /data-k="upp"/);
  d = doc(run, [['1202', '', 5, { avf: 1, upp: 1 }]]); assert.match(d.sv, UPP); assert.match(en(), /QUANTITY ESTIMATED IN ACCORDANCE WITH 5\.4\.1\.1\.3\.2/);
  assert.doesNotMatch(run(`S.level='VALUE';dgForm('sv').flat().map(o => o.t || '').join(' ')`), UPP); assert.doesNotMatch(tgl(), /data-k="upp"/); assert.match(run(`calc().req.map(q => q.t).join('|')`), /får inte uppskattas vid 1\.1\.3\.6/);
  assert.doesNotMatch(doc(run, [['1202', '', 5, { upp: 1 }]]).sv, UPP); assert.match(doc(run, [['1202', '', 5, { avf: 1 }]], 'tank').req, /inte fylls för mycket/);
  for (const un of ['0081', '1428', '1965', '3111', '3231', '2814', '1310', '1380', '1092', '2480', '3381', '3390', '3491', '3550']) { d = doc(run, [[un, '', 5, { avf: 1, upp: 1 }]]); assert.doesNotMatch(d.sv, UPP, un); assert.match(d.req, /Den får inte uppskattas/, un); assert.doesNotMatch(tgl(), /data-k="upp"/, un); }
  assert.equal(run(`DB.rows.filter(e => e.un === '2870').every(ejUpp)`), true); assert.equal(run(`DB.rows.filter(e => (e.sp || []).includes(354)).length`) >= 51, true);
  for (const un of ['1950', '2037', '3291', '1593', '1263', '1613', '2862']) { d = doc(run, [[un, '', 5, { avf: 1, upp: 1 }]]); assert.match(d.sv, UPP, un); }
  assert.match(run(`JSON.stringify(spec55([{ e: { un: '1845' } }]))`), /ligger kvar när torrisen har försvunnit.*5\.5\.3\.5\.2/);
  const N = /uppehåll över natten.*drivmedelsanläggning/, q = (un, m, l) => { doc(run, [[un, '', 5]], 'truck', m); return run(`S.level='${l}';calc().req.map(q => q.t).join('|')`); };
  for (const l of ['VALUE', 'FULL']) { assert.match(q('0012', 'MIL', l), N, l); assert.doesNotMatch(q('0012', 'CIV', l), N, l); assert.doesNotMatch(q('1202', 'MIL', l), N, l); } assert.doesNotMatch(q('0012', 'MIL', 'SPECIAL'), N);
});
test('Säckar (PP7, PP11, PP12) och förbrukade behållare, tändare och batterier som avfall (327, 654, 377)', async () => {
  const run = await app(), r = (items, l = 'FULL', v = 'truck', m = 'CIV') => run(`last('${m}','${l}',${JSON.stringify(items)}); S.veh='${v}'; calc().req.map(q => q.t + ' [' + q.s + ']').join('\\n')`), rad = (s, re) => s.split('\n').filter(x => re.test(x));
  const A = { avf: 1 }, S5 = /i säckar 5H1, 5L1 eller 5M1: bara/;
  for (const [un, pg] of [['1361', 'II'], ['1361', 'III'], ['2213', 'III'], ['3077', 'III']]) for (const m of ['CIV', 'MIL']) for (const l of ['VALUE', 'FULL']) {
    const x = rad(r([[un, pg, 5]], l, 'truck', m), S5); assert.equal(x.length, 1, un + m + l); assert.match(x[0], /bara täckt fordon\. Presenning räcker inte\. \[ADR-S .*P002 \(PP12\)\]/); assert.equal(/7\.2\.4 V13/.test(x[0]), l === 'FULL');
    assert.match(rad(r([[un, pg, 5]], l, 'hook', m), S5)[0], /bara sluten container/); assert.equal(rad(r([[un, pg, 5]], l, 'tank', m), S5).length, 0);
  }
  assert.equal(run(`[...new Set(DB.rows.filter(e => (e.v || []).includes(13)).map(e => e.un))].sort().join()`), '1361,2213,3077'); assert.equal(rad(r([['1202', '', 5]]), S5).length, 0);
  for (const l of ['VALUE', 'FULL']) {
    assert.match(r([['1309', 'III', 5]], l), /yttre plastsäck.*\(PP11\)/); assert.doesNotMatch(r([['1309', 'II', 5]], l), /PP11/); assert.match(r([['1362', '', 5]], l), /PP11/); assert.match(r([['2000', '', 5]], l), /komplett last i täckt fordon.*\(PP7\)/);
    const a = r([['1950', '5F', 5, A]], l), b = r([['2037', '5F', 5, A]], l), c = r([['1950', '5F', 5, A], ['2037', '5F', 5, A]], l), d = r([['1057', '', 5, A]], l);
    assert.match(a, /UN 1950: förbrukade behållare som avfall\. Förpackningen ska vara ventilerad.*Lägg i material som suger upp.*bärgningstryckkärl.*\[ADR-S 3\.3 \(327\), 4\.1\.4\.1 P207 \(PP87\), 4\.1\.4\.3 LP200 \(L2\)\]/);
    assert.match(b, /UN 2037: förbrukade behållare.*P003 \(PP96\)/); assert.doesNotMatch(b, /suger upp vätska|PP87/); assert.match(c, /UN 1950: lägg i material.*P207 \(PP87\), P003 \(PP96\)/);
    assert.match(d, /UN 1057: förbrukade tändare.*högst 60 liter.*Bara ventilerat eller öppet fordon.*\(654\)/);
    for (const un of ['1950', '2037', '1057', '3480', '3551']) assert.doesNotMatch(r([[un, '', 5]], l), /\((327|654|377)\)/, un);
    for (const [un, n] of [['3090', 'LITIUM'], ['3091', 'LITIUM'], ['3480', 'LITIUM'], ['3481', 'LITIUM'], ['3551', 'NATRIUMJON'], ['3552', 'NATRIUMJON']]) {
      assert.match(r([[un, '', 5, { ...A, bat: 'hel' }]], l), new RegExp(`"${n}BATTERIER FÖR ÅTERVINNING" eller "${n}BATTERIER FÖR BORTSKAFFANDE".*377`), un);
      for (const bat of ['stab', 'farl']) assert.doesNotMatch(r([[un, '', 5, { ...A, bat }]], l), /\(377\)/, un + bat);
    }
  }
  assert.match(r([['1950', '5F', 5, A]], 'FULL', 'hook'), /Med båt: inte i sluten container/); assert.doesNotMatch(r([['1950', '5F', 5, A]], 'FULL', 'tank'), /\(327\)/);
});
test('Särbestämmelser 239, 267, 300, 314, 364, 386, 625 och förpackning i 4.1.1, 4.1.2, 4.1.6, 4.1.8', async () => {
  const run = await app(), calc = (items, l, v, m) => run(`last('${m}','${l}',${JSON.stringify(items)}); S.veh='${v}'; JSON.stringify((r => ({ q: r.req.map(q => q.t + ' [' + q.s + ']').join('\\n'), w: r.warn.map(q => q.t + ' [' + q.s + ']').join('\\n') }))(calc()))`);
  const r = (items, l = 'FULL', v = 'truck', m = 'CIV') => JSON.parse(calc(items, l, v, m)), LQ = { how: 'LQ' };
  const n = c => run(`[...new Set(DB.rows.filter(e => (e.sp || []).includes(${c})).map(e => e.un))].sort().join()`);
  assert.equal(n(314), '1748,2208,2880,3485,3486,3487'); assert.equal(n(300), '1374,3497'); assert.equal(n(364), '0012,0014,0055'); assert.equal(n(267), '0083'); assert.equal(n(239), '3292'); assert.equal(n(386).split(',').length, 57);
  for (const l of ['VALUE', 'FULL']) for (const x of [{}, LQ]) {
    for (const un of ['1748', '2880', '3485']) assert.match(r([[un, '', 5, x]], l).q, new RegExp(`UN ${un}: ämnet kan sönderfalla.*direkt sol.*ventilationen är god.*\\(314\\)`), un + l);
    assert.match(r([['1247', '', 5, x]], l).q, /polymerisera.*\(386\)/);
  }
  assert.doesNotMatch(r([['1748', '', 5, { how: 'EQ' }]]).q, /\(314\)/); assert.doesNotMatch(r([['1202', '', 5]]).q, /\((314|386|300|239|267|625)\)/);
  assert.match(r([['1374', '', 5]], 'VALUE').q, /varmare än 35 °C eller mer än 5 °C varmare än luften/); assert.match(r([['3292', '', 5]], 'VALUE').q, /\(239\)/);
  assert.match(r([['1950', '5F', 5]], 'VALUE').q, /"UN 1950 AEROSOLER"/); assert.doesNotMatch(r([['1950', '5F', 5, LQ]], 'VALUE').q, /\(625\)/);
  for (const m of ['CIV', 'MIL']) {
    for (const un of ['0012', '0014', '0055']) { assert.match(r([[un, '', 5, LQ]], 'VALUE', 'truck', m).q, /som LQ: bara om kollit klarar provning 6\(d\).*\(364\)/, un); assert.doesNotMatch(r([[un, '', 5]], 'VALUE', 'truck', m).q, /6\(d\)/); }
    for (const un of ['0004', '0081', '0082', '0222', '0241', '0331', '0332', '0402']) for (const o of [[['0083', '', 5], [un, '', 5]], [[un, '', 5], ['0083', '', 5]]]) assert.match(r(o, 'FULL', 'truck', m).w, /UN 0083 med klorater ska hållas åtskilt.*\(267\)/, un);
    assert.doesNotMatch(r([['0083', '', 5], ['0084', '', 5]], 'FULL', 'truck', m).w, /\(267\)/); assert.doesNotMatch(r([['0081', '', 5], ['0082', '', 5]], 'FULL', 'truck', m).w, /\(267\)/); assert.match(r([['0083', '', 5]], 'VALUE', 'truck', m).q, /åtskilt.*\(267\)/);
  }
  assert.match(r([['1202', '', 5]]).q, /Stäng förpackningen som tillverkaren anger\. Använd bara förpackning som tål godset\. .*\[ADR-S 4\.1\.1\.1, 4\.1\.1\.2, 4\.1\.3\.7\]/); assert.match(r([['1202', '', 5]], 'VALUE', 'truck', 'MIL').q, /tål godset\. .*\[SäkI 13 kap 2 mom 19, /);
  assert.match(r([['1263', 'II', 5, LQ]]).q, /LQ: stäng förpackningen.*3\.4\.1 \(d\)/); assert.doesNotMatch(r([['1965', '', 5]]).q, /Stäng förpackningen/); assert.doesNotMatch(r([['1202', '', 5]], 'FULL', 'tank').q, /Stäng förpackningen/);
  assert.match(r([['2814', '', 5]]).q, /innehållsförteckning.*desinficera.*4\.1\.8\.3/); assert.match(r([['2900', '', 0, { how: 'TOM' }]]).q, /UN 2900, tömd: desinficera.*4\.1\.8\.4/); assert.doesNotMatch(r([['3291', '', 5]]).q, /4\.1\.8/);
  for (const un of ['2814', '2900']) assert.doesNotMatch(r([[un, '', 0, { how: 'TOM' }]]).q, /5\.1\.3\.1/); assert.match(r([['2814', '', 0, { how: 'TOM' }], ['1202', '', 0, { how: 'TOM' }]]).q, /^UN 1202, tömd men inte rengjord: samma märkning/m);
  assert.match(r([['1965', '', 5]], 'VALUE').q, /Engångsflaskor.*UN 1965: högst 1,25 liter/); assert.match(r([['1017', '', 5]], 'VALUE').q, /LC50/); assert.doesNotMatch(r([['1066', '', 5]], 'VALUE').q, /1,25 liter/); assert.doesNotMatch(r([['1950', '5F', 5]]).q, /Engångsflaskor/);
});
test('Fylld tank eller IBC efter datumet för kontroll (4.1.2.2, 4.3.2.3.7, 5.4.1.1.11) och statisk elektricitet (4.1.2.1)', async () => {
  const run = await app(), A = { avf: 1 }, tgl = () => run('calc().items.map(dgTgl).join()'), en = () => run(`dgForm('en').flat().map(o => o.t || '').join(' ')`);
  assert.match(doc(run, [['1203', '', 5]]).req, /högst 3 månader till, eller högst 6 månader till bortskaffande/); assert.doesNotMatch(doc(run, [['1965', '', 5]]).req, /högst 3 månader till/);
  let d = doc(run, [['1203', '', 5]], 'tank'); assert.match(d.req, /högst 1 månad efter datumet/); assert.doesNotMatch(d.req, /UN-tank: högst/); assert.match(doc(run, [['1203', '', 5]], 'tankc').req, /UN-tank: högst 3 månader, och högst 6 månader/);
  assert.doesNotMatch(doc(run, [['1203', '', 0, { how: 'TOM' }]], 'tank').req, /högst 1 månad efter datumet/);
  for (const [un, v, k, ref] of [['1203', 'truck', 'kib', '4.1.2.2'], ['1203', 'fobu', 'kib', '4.1.2.2'], ['1203', 'tank', 'k42', '4.3.2.3.7'], ['1203', 'tankc', 'k42', '4.3.2.3.7'], ['1203', 'tankc', 'k67', '6.7.2.19.6.1'], ['1965', 'tankc', 'k67', '6.7.3.15.6.1'], ['1977', 'tankc', 'k67', '6.7.4.14.6.1']]) {
    d = doc(run, [[un, '', 5, { ...A, [k]: 1 }]], v); assert.ok(d.sv.includes(`TRANSPORT ENLIGT ${ref} (b)`), un + v + k); assert.ok(en().includes(`CARRIAGE IN ACCORDANCE WITH ${ref} (b)`)); assert.ok(tgl().includes(`data-k="${k}"`));
    d = doc(run, [[un, '', 5, { [k]: 1 }]], v); assert.ok(!d.sv.includes(`${ref} (b)`), 'bara avfall'); assert.ok(!tgl().includes(`data-k="${k}"`));
  }
  assert.doesNotMatch(doc(run, [['1965', '', 5, { ...A, kib: 1 }]]).sv, /4\.1\.2\.2/); for (const v of ['truck', 'fobu']) assert.doesNotMatch(doc(run, [['1203', '', 5, { ...A, k42: 1, k67: 1 }]], v).sv, /TRANSPORT ENLIGT/, 'byte från tank'); for (const v of ['tank', 'tankc']) assert.doesNotMatch(doc(run, [['1203', '', 5, { ...A, kib: 1 }]], v).sv, /TRANSPORT ENLIGT/, 'byte från IBC'); assert.doesNotMatch(doc(run, [['1203', '', 5, { ...A, k67: 1 }]], 'tank').sv, /6\.7\.2/);
  const S = /hindra farlig statisk elektricitet/; assert.match(doc(run, [['1203', '', 5]]).req, S); assert.match(doc(run, [['1325', 'III', 5]]).req, /IBC-behållare med pulver som kan ge dammexplosion/); assert.doesNotMatch(doc(run, [['1965', '', 5]]).req, S); assert.doesNotMatch(doc(run, [['1203', '', 5]], 'tank').req, S);
});
test('Klass 7: dosrat på kolli och förorening (4.1.9.1). Slag av förpackning och ämnen som kan smälta (4.1.3)', async () => {
  const run = await app(), r = (items, l = 'FULL', v = 'truck', m = 'CIV') => run(`last('${m}','${l}',${JSON.stringify(items)}); S.veh='${v}'; calc().req.map(q => q.t + ' [' + q.s + ']').join('\\n')`);
  const K = /Varje kolli eller overpack: högst 2 mSv\/h på ytan\. Som komplett last: högst 10 mSv\/h.*4\.1\.9\.1\.11, 4\.1\.9\.1\.12/, F = /högst 4 Bq\/cm² .*0,4 Bq\/cm².*4\.1\.9\.1\.2, 4\.1\.9\.1\.4/, S = /är smältpunkten högst 45 °C.*innerbehållare av mjuk plast\. Några integrerade förpackningar.*\[ADR-S 4\.1\.3\.4\]/, T = /Slaget av förpackning.*tabell A kolumn 8.*4\.1\.3\.7/;
  for (const m of ['CIV', 'MIL']) {
    assert.match(r([['2915', '', 5]], 'FULL', 'truck', m), K); assert.match(r([['2915', '', 5]], 'FULL', 'truck', m), F); assert.match(r([['2910', '', 5]], 'FULL', 'truck', m), F); assert.doesNotMatch(r([['2910', '', 5]], 'FULL', 'truck', m), K);
  }
  assert.doesNotMatch(r([['2912', '', 5]], 'FULL', 'tank'), K); assert.match(r([['2912', '', 5]], 'FULL', 'tank'), /utsidan av tanken och på fordonet får/); assert.match(r([['2915', '', 5]], 'FULL', 'hook'), /kollina och på containern och fordonet får/);
  for (const l of ['VALUE', 'FULL']) { assert.doesNotMatch(r([['1202', '', 5]], l), F); assert.match(r([['1202', '', 5]], l), T); assert.doesNotMatch(r([['1202', '', 5]], l), S); assert.match(r([['1325', 'III', 5]], l), S); assert.doesNotMatch(r([['1325', 'III', 5]], l), /FG I: ingen IBC/); }
  assert.match(r([['1680', '', 5]]), /FG I: ingen IBC-behållare/); assert.match(r([['0004', '', 5]]), T); assert.doesNotMatch(r([['0004', '', 5]]), S); assert.doesNotMatch(r([['1965', '', 5]]), T); assert.doesNotMatch(r([['1325', 'III', 5]], 'FULL', 'tank'), S);
  assert.doesNotMatch(r([['1263', 'II', 5, { how: 'LQ' }]]), T);
});
test('Märkning av kollin (5.2.1), overpack (5.1.2), bärgning, UN 3373 (P650)', async () => {
  const run = await app(), r = (items, l = 'FULL', v = 'truck', m = 'CIV') => run(`last('${m}','${l}',${JSON.stringify(items)}); S.veh='${v}'; calc().req.map(q => q.t + ' [' + q.s + ']').join('\\n')`);
  const O = /skriv "OVERPACK" på utsidan med minst 12 mm.*5\.1\.2\.1, 5\.1\.2\.3, 5\.1\.2\.4/, M = /sätt miljömärket.*högst 5 liter eller 5 kg.*5\.2\.1\.8\.1/, I = /IBC-behållare över 450 liter.* och storförpackningar: märkning och etiketter på två motsatta sidor/, G = /kärl som får fyllas igen: UN-nummer, gasens namn och år.*5\.2\.1\.6/, N = /skriv också det officiella namnet på kollit.*5\.2\.1\.5/, K = /"TYP A".*7E.*5\.2\.1\.7\.1/;
  for (const l of ['VALUE', 'FULL']) for (const m of ['CIV', 'MIL']) {
    const b = r([['1203', '', 5]], l, 'truck', m); for (const x of [O, M, I]) assert.match(b, x); for (const x of [G, N, K]) assert.doesNotMatch(b, x);
    assert.equal(/Jeepdunkar/.test(b), m === 'MIL'); assert.equal(/SäkI 13 kap 2 mom 29, ADR-S 5\.1\.2\.1/.test(b), m === 'MIL');
    const g = r([['1965', '', 5]], l, 'truck', m); assert.match(g, G); assert.match(g, /gasflaskor på högst 60 liter räcker 6 mm/); for (const x of [M, I, N, K, /Jeepdunkar/]) assert.doesNotMatch(g, x);
    const c = r([['0081', '', 5]], l, 'truck', m); assert.match(c, N); assert.match(c, I); assert.equal(/engelska, franska eller tyska\. \[/.test(c), m === 'CIV');
    for (const v of ['tank', 'tankc']) for (const x of [O, M, I, /UN-numret ska vara minst 12 mm/]) assert.doesNotMatch(r([['1203', '', 5]], l, v, m), x);
  }
  assert.match(r([['2915', '', 5]]), K); assert.doesNotMatch(r([['2915', '', 5]]), I); assert.doesNotMatch(r([['1263', 'II', 5]]), M); assert.match(r([['1263', 'II', 5, { env: true }]]), M); assert.doesNotMatch(r([['1203', '', 5]], 'SPECIAL', 'truck', 'MIL'), /OVERPACK|minst 12 mm högt/);
  assert.match(r([['2910', '', 5]]), /"OVERPACK".*sätt dit UN-numret\. \[ADR-S 5\.1\.2\.1, 1\.7\.1\.5\.1\]/); assert.doesNotMatch(r([['2910', '', 5]]), /minst 12 mm högt/);
  const f = r([['1202', '', 500]], 'VALUE', 'fobu', 'MIL'); assert.match(f, I); assert.match(f, /\(också FoBu\)/); assert.doesNotMatch(f, /OVERPACK|Jeepdunkar|högst 5 liter eller 5 kg/); assert.match(r([['1202', '', 500], ['1965', '', 5]], 'VALUE', 'fobu', 'MIL'), O);
  assert.doesNotMatch(r([['2814', '', 0, { how: 'TOM' }]]), /OVERPACK|minst 12 mm högt/); assert.match(r([['1202', '', 0, { how: 'TOM' }]]), O); assert.doesNotMatch(r([['1202', '', 0, { how: 'TOM' }]]), /minst 12 mm högt/);
  assert.match(r([['1202', '', 5]]), /På bärgningsförpackningen ska det stå "BÄRGNING".*5\.2\.1\.3/); assert.match(r([['1965', '', 5]]), /På bärgningstryckkärlet ska det stå/); assert.match(r([['1202', '', 5], ['1965', '', 5]], 'FULL', 'truck', 'MIL'), /bärgningsförpackningen och bärgningstryckkärlet.*SäkI 13 kap 2 mom 32/); assert.doesNotMatch(r([['0081', '', 5]]), /BÄRGNING/);
  assert.match(r([['1202', '', 5], ['1263', 'II', 5]]), /Olika farligt gods i samma kolli.*Märk kollit och sätt etiketter för varje sorts gods\..*5\.1\.4/); assert.match(r([['0081', '', 5]]), /Olika sorter i samma kolli: märk kollit.*5\.1\.4/);
  for (const un of ['1051', '1052', '1745', '1746', '2495']) { assert.match(r([[un, '', 5]]), /På gasflaskor på högst 60 liter räcker 6 mm/, un); assert.doesNotMatch(r([[un, '', 5]]), /Gasflaskor i klass 2: om formen/, un); }
  assert.match(r([['1965', '', 5]]), /Gasflaskor i klass 2: om formen kräver det får mindre etiketter.*5\.2\.2\.2\.1\.2/); assert.doesNotMatch(r([['1202', '', 5]]), /Gasflaskor i klass 2: om formen/);
  assert.match(r([['3373', '', 5]]), /UN 3373: är kollit förpackat och märkt enligt P650.*"BIOLOGISKT ÄMNE, KATEGORI B".*\(319\)/); assert.doesNotMatch(r([['3373', '', 5]]), /minst 12 mm högt/);
});
test('Tankfack, ventiler, UN-tank, skyltar som inte gäller, fel under resan, varsam lastning och skydd mot sol (4.3.2.3, 4.2, 5.3, 1.4.2.2.4, 7.1.7)', async () => {
  const run = await app(), r = (items, l = 'FULL', v = 'truck', m = 'CIV') => run(`last('${m}','${l}',${JSON.stringify(items)}); S.veh='${v}'; calc().req.map(q => q.t + ' [' + q.s + ']').join('\\n')`), T = { how: 'TOM' };
  const F = /reagera farligt med varandra får inte vara i samma tankfack eller i tankfack bredvid varandra.*4\.3\.2\.3\.6/, S = /Ta bort eller täck orange skyltar.*5\.3\.1\.1\.6, 5\.3\.2\.1\.8/, V = /stäng den som är närmast ämnet först.*4\.3\.2\.3\.4/, E = /Ser ni ett fel under resan.*1\.4\.2\.2\.4/, L = /Släpa dem inte\. \[ADR-S 7\.5\.7\.1, 7\.5\.7\.3\]/, U = /blockera gaffeltunnlarna/;
  for (const m of ['CIV', 'MIL']) {
    const a = [['1789', 'II', 5], ['1791', 'II', 5]]; for (const v of ['tank', 'tankc']) { const t = r(a, 'FULL', v, m); for (const x of [F, S, V, E]) assert.match(t, x); assert.match(t, /Tömd, ej rengjord tank: skyltarna/); assert.equal(/UN-tank: där räcker det inte.*4\.2\.1\.6/.test(t), v === 'tankc'); assert.equal(U.test(t), v === 'tankc'); assert.doesNotMatch(t, L); }
    assert.doesNotMatch(r([['1789', 'II', 5]], 'FULL', 'tank', m), F); assert.doesNotMatch(r(a, 'FULL', 'truck', m), F); assert.doesNotMatch(r(a.map(([u, p]) => [u, p, 0, T]), 'FULL', 'tankc', m), /tankfack bredvid|gaffeltunnlarna|närmast ämnet/);
    for (const l of ['VALUE', 'FULL']) { const t = r([['1202', '', 5]], l, 'truck', m); assert.match(t, E); assert.match(t, L); assert.equal(S.test(t), l === 'FULL'); }
  }
  assert.doesNotMatch(r([['1202', '', 5]], 'SPECIAL', 'truck', 'MIL'), E); assert.doesNotMatch(r([['2910', '', 5]]), S); assert.doesNotMatch(r([['2910', '', 5]]), L); assert.match(r([['2910', '', 5]]), E);
  assert.match(r([['1202', '', 5]], 'FULL', 'fobu', 'MIL'), /SäkI 13 kap 2 mom 50, 125, ADR-S 3\.4\.15, 5\.3\.1\.1\.6/); assert.match(r([['1202', '', 5]], 'FULL', 'truck', 'MIL'), /SäkI 13 kap 2 mom 50, ADR-S 3\.4\.15, 5\.3\.1\.1\.6/);
  assert.match(r([['1789', 'II', 5]], 'FULL', 'tankc'), /UN 1789: tryckavlastningen ska kontrolleras minst en gång per år\. \[ADR-S 4\.2\.1\.9\.7, 4\.2\.1\.17\.1\]/); assert.match(r([['1977', '', 5]], 'FULL', 'tankc'), /UN 1977: ska tanken lastas om, mellanlagras.*hålltiden vara beräknad.*\[ADR-S 4\.2\.3\.7, 4\.2\.3\.8 \(e\), \(f\), 4\.2\.3\.9\]/); assert.match(r([['1965', '', 5]], 'FULL', 'tankc'), /gaffeltunnlarna.*\[ADR-S 4\.2\.2\.9\]/);
  const H = /skydda mot direkt sol och alla värmekällor.*7\.1\.7\.1/; for (const l of ['VALUE', 'FULL']) for (const un of ['3101', '3221', '3531', '3533']) if (l === 'FULL' || un !== '3533') assert.match(r([[un, '', 1]], l), H, un); for (const un of ['1202', '1325', '0081', '3373']) assert.doesNotMatch(r([[un, '', 1]]), H, un);
  assert.match(r([['3111', '', 1]]), /varmare än kontrolltemperaturen: laga kylan.*larm med ljus och ljud.*vädra innan någon går in.*7\.1\.7\.4\.3/);
  assert.match(r([['2915', '', 5]]), /Förpackningar, IBC-behållare och containrar som har använts för klass 7 .*sanerade till under 0,4 Bq\/cm² .* och under 0,04 Bq\/cm² .*5\.1\.3\.2, 7\.5\.11/); assert.match(r([['2912', '', 5]], 'FULL', 'tankc'), /Tank som har använts för klass 7 .*sanerad till under 0,4 Bq\/cm² .*0,04 Bq\/cm² .*UN-tank: aldrig\..*4\.2\.1\.16\.1/); assert.doesNotMatch(r([['2912', '', 5]], 'FULL', 'tank'), /UN-tank: aldrig/);
});
test('LQ och EQ: glas, overpack, fyllning, lastning (3.4, 3.5). Fukt (7.2.2), före lossning (7.5.1.3) och rengöring (7.5.8.1)', async () => {
  const run = await app(), r = (items, l = 'FULL', v = 'truck', m = 'CIV') => run(`last('${m}','${l}',${JSON.stringify(items)}); S.veh='${v}'; calc().req.map(q => q.t + ' [' + q.s + ']').join('\\n')`), LQ = { how: 'LQ' }, EQ = { how: 'EQ' };
  const G = /som LQ: är innerförpackningen av glas, porslin eller stengods.*\[ADR-S 3\.4\.4\]/, V = /Vätska: fyll inte förpackningen helt.*4\.1\.1\.4/, H = /Lasta bara hela och täta kollin.*fukt.*rengör fordonet.*\[ADR-S 3\.4\.1, 1\.4\.2\.2\.1 c, 7\.2\.2, 7\.5\.7, 7\.5\.8, 7\.5\.9\]/, E = /Ser ni ett fel under resan/g;
  for (const m of ['CIV', 'MIL']) {
    const a = r([['1789', 'II', 5, LQ]], 'VALUE', 'truck', m); for (const x of [G, V, H]) assert.match(a, x); assert.equal(a.match(E).length, 1); assert.match(a, /minst 50 × 50 mm om kollit är för litet.*"OVERPACK" \(minst 12 mm höga bokstäver\) och LQ-märket/);
    for (const [un, pg] of [['1789', 'III'], ['1263', 'II'], ['1823', 'II']]) assert.doesNotMatch(r([[un, pg, 5, LQ]], 'VALUE', 'truck', m), G, un + pg);
    assert.doesNotMatch(r([['1789', 'II', 5]], 'VALUE', 'truck', m), /3\.4\.4\]/); assert.doesNotMatch(r([['1325', 'III', 5, LQ]], 'VALUE', 'truck', m), V);
    const b = r([['1789', 'II', 5, LQ], ['1202', '', 5]], 'VALUE', 'truck', m); assert.match(b, G); assert.doesNotMatch(b, H); assert.equal(b.match(E).length, 1);
    const e = r([['1263', 'II', 5, EQ]], 'VALUE', 'truck', m); assert.match(e, /"OVERPACK" \(minst 12 mm höga bokstäver\) och EQ-märket.*3\.5\.2, 3\.5\.3, 3\.5\.4\]/); assert.match(e, V); assert.doesNotMatch(e, G); assert.doesNotMatch(e, H); assert.doesNotMatch(e, E);
  }
  assert.match(r([['1263', 'II', 9000, LQ]], 'VALUE'), /^LQ 9.?000 kg brutto.*Ta bort eller täck märket när ni inte längre kör LQ/m); assert.match(r([['1202', '', 5]]), /miljömärken och stora LQ-märken.*3\.4\.15/);
  assert.match(r([['3101', '', 5]], 'FULL', 'hook'), /^UN 3101: alltid sluten container eller container med presenning/m); const F = /ollin som inte tål fukt, till exempel papplådor: täckt fordon eller fordon med presenning.*7\.2\.2/; assert.match(r([['1202', '', 5]]), F); assert.match(r([['0081', '', 5]]), F); assert.match(r([['3101', '', 5]]), /^UN 3101: alltid täckt fordon eller fordon med presenning\. Det gäller också andra kollin som inte tål fukt, till exempel papplådor\. \[ADR-S 7\.2\.2, 7\.2\.4 V1\]/m);
  assert.doesNotMatch(r([['1202', '', 5]], 'VALUE'), F); assert.doesNotMatch(r([['1965', '', 5]]), F); assert.doesNotMatch(r([['1202', '', 5]], 'FULL', 'fobu', 'MIL'), F); assert.doesNotMatch(r([['1202', '', 5]], 'FULL', 'tank'), /fukt/); assert.doesNotMatch(r([['2910', '', 5]]), F);
  const Q = /LQ-kollin som inte tål fukt.*3\.4\.1, 7\.2\.2/; assert.match(r([['1202', '', 5], ['1263', 'II', 5, LQ]], 'VALUE'), Q); assert.match(r([['1965', '', 5], ['1263', 'II', 5, LQ]]), Q); assert.doesNotMatch(r([['1202', '', 5], ['1263', 'II', 5, LQ]]), Q); assert.doesNotMatch(r([['1263', 'II', 5, LQ]], 'VALUE'), Q); assert.match(r([['1263', 'II', 5, LQ]], 'VALUE', 'hook'), /fukt: sluten container eller presenning.*rengör containern/);
  for (const l of ['VALUE', 'FULL']) assert.match(r([['1202', '', 5]], l), /Kontrollera igen före lossning.*7\.5\.1\.3[^]*Har något läckt ut: rengör fordonet innan ni lastar igen\. \[ADR-S 1\.4\.2\.2\.4, 7\.5\.8\.1\]/); assert.match(r([['1202', '', 5]], 'FULL', 'truck', 'MIL'), /SäkI 13 kap 2 mom 51, ADR-S 7\.5\.1\.2/); assert.doesNotMatch(r([['1202', '', 5]], 'FULL', 'tank'), /7\.5\.8\.1/);
});
test('Kraven i rullgardiner: varje rad en gång, med grupp, och inget försvinner', async () => {
  const run = await app();
  // Alla ämnen i tabell A, båda regelverken, alla nivåer och fordon: ingen rad utan grupp.
  const bad = JSON.parse(run(`(() => { const bad = new Set(), V = ['van', 'truck', 'trailer', 'hook', 'fobu', 'tankc', 'tank']; let n = 0;
    const kolla = (x, i) => { const r = calc(), G = reqGroups(r.req), all = G.flatMap(g => g.rows);
      if (all.length !== r.req.length || !r.req.every(q => all.filter(z => z.t === q.t && z.s === q.s).length === r.req.filter(z => z.t === q.t && z.s === q.s).length) || all.some((q, k) => q.n !== k + 1)) bad.add('antal ' + x);
      G.filter(g => !g.k).forEach(g => g.rows.forEach(q => bad.add('utan grupp: ' + q.t))); };
    for (const e of DB.rows) for (const x of [{}, { how: 'TOM' }, ...(e.lq ? [{ how: 'LQ' }] : []), ...(e.eq ? [{ how: 'EQ' }] : []), ...(BAT[e.un] ? [{ bat: 'stab' }, { bat: 'farl' }] : []), { avf: 1 }]) {
      S.items = [{ id: e.id, qty: 50, name: '', pcs: 0, kgpc: 0, ...x }]; S.mode = n % 2 ? 'MIL' : 'CIV'; S.level = ['FULL', 'VALUE', 'FULL', 'SPECIAL', 'FULL'][n % 5]; S.veh = V[n % 7]; n++; kolla(e.un, x); }
    return JSON.stringify([...bad].slice(0, 5)); })()`));
  assert.deepEqual(bad, []);
  const G = (rows, l, v = 'truck', m = 'CIV') => JSON.parse(run(`last('${m}','${l}',${JSON.stringify(rows)}); S.veh='${v}'; JSON.stringify(reqGroups(calc().req))`)), D = [['1202', '', 200]];
  // Åtgärder på fordonet är överst. Sedan kommer det viktiga.
  for (const m of ['CIV', 'MIL']) for (const l of ['VALUE', 'FULL']) { const g = G(D, l, 'truck', m); assert.deepEqual(g.slice(0, 2).map(x => [x.k, x.t, x.show]), [['U', 'Åtgärder på fordonet', false], ['!', 'Viktigt för lasten', false]]); const t = g[1].rows.map(q => q.t).join('\n'); for (const x of [/^Rök inte/m, /^Lastsäkra alla kolli/m, /hela, rena och täta/, /^Ser ni ett fel under resan/m]) assert.match(t, x); }
  const w = G([['0081', '', 50]], 'FULL', 'truck', 'MIL').find(x => x.t === 'Övervakningsregler').rows.map(q => q.t).join('\n'); assert.match(w, /Övervaka uppställt fordon/); assert.match(w, /^Lås dörrar/m);
  const top = (rows, l, v, m) => G(rows, l, v, m).find(x => x.k === '!').rows.map(q => q.t).join('\n');
  for (const [rows, l, v, x] of [[D, 'FULL', 'truck', /^Använd bara lampor/m], [D, 'FULL', 'truck', /^Fyller ni vätska/m], [[['1965', '', 50]], 'FULL', 'truck', /gasflaskor: lägg dem/], [[['3101', '', 5]], 'FULL', 'truck', /^UN 3101: alltid täckt/m], [[['3528', '', 5]], 'FULL', 'truck', /motor eller maskin som last/], [[['1203', '', 5000]], 'FULL', 'tank', /^UN 1203 från depå/m]]) assert.match(top(rows, l, v), x);
  assert.doesNotMatch(top(D, 'FULL'), /tål fukt/);
  assert.ok(G([['1203', '', 5000]], 'FULL', 'tank').some(x => x.k === 'T')); assert.ok(!G(D, 'FULL').some(x => x.k === 'T'));
  // En rad utan känd grupp hamnar i Övrigt, som alltid syns.
  const o = JSON.parse(run(`JSON.stringify(reqGroups([{ t: 'a', s: '' }, { t: 'b', s: '', g: 'X' }, { t: 'c', s: '', g: 'X!' }, { t: 'd', s: '', g: '!' }, { t: 'e', s: '', g: 'U' }]))`)); assert.deepEqual(o.map(x => [x.t, x.show, x.rows.length]), [['Åtgärder på fordonet', false, 1], ['Övrigt', true, 4]]);
  // Skärmen: antal rader på stängda rullgardiner, och alla rader finns med. PDF: samma rader i samma ordning.
  const h = run(`last('CIV','FULL',${JSON.stringify(D)}); reqList(calc())`), n = run('calc().req.length'); assert.equal(h.match(/class="card row"/g).length, n); assert.match(h, /<details class="req chklist todo" data-g="U"><summary>Åtgärder på fordonet <span class="muted">0 av \d+ klara/); assert.match(h, /data-g="W"><summary>Övervakningsregler <span class="muted">\d+ st|data-g="F"><summary>Föraren <span class="muted">\d+ st/);
  // Alla är stängda från början, och det finns ingen knapp som öppnar alla (användaren 2026-12-27). En öppen rullgardin är kvar när sidan ritas om.
  assert.deepEqual(h.match(/<button[^>]*>/g), ['<button class="small" data-act="chkask">']); assert.doesNotMatch(h, /Öppna alla/);
  assert.equal(run('start().grp.size'), 0); assert.doesNotMatch(h, /<details class="req[^>]* open>/); assert.equal(h.match(/<details class="req/g).length, run('reqGroups(calc().req).length'));
  assert.match(run(`S.grp.add('!'); reqList(calc())`), /data-g="!" open>/); run('S.grp.clear()');
  const pdf = JSON.parse(run(`(() => { let L; const a = pdfBytes; pdfBytes = l => { L = l; return new Uint8Array(); }; const b = savePdf; savePdf = () => {}; sumPdf(); pdfBytes = a; savePdf = b; return JSON.stringify(L.map(x => x.t)); })()`)), nr = pdf.filter(t => /^\d+\. /.test(t));
  assert.equal(nr.length, n); assert.deepEqual(nr, JSON.parse(run('JSON.stringify(reqGroups(calc().req).flatMap(x => x.rows.map(q => `${q.n}. ${q.t} (${q.s})`)))'))); assert.ok(pdf.includes('Viktigt för lasten'));
  // Texten om maskiner visar till en grupp som finns. Den gamla rubriken finns inte kvar.
  for (const un of ['3528', '3529', '3530']) { run(`last('CIV','VALUE',[['${un}','',100]])`); assert.match(run('marking(calc()).txt.join()'), /Se "Kollin och märkning" längre ned\./, un); assert.match(run(`reqGroups(calc().req).find(x => x.t === 'Kollin och märkning').rows.map(q => q.t).join()`), /på två motstående sidor av maskinen/, un); }
  for (const f of ['app.js', 'data/info.json', 'index.html']) assert.doesNotMatch(read(f).replace(/const HISTORIK = \[[^]*?\n\];/, ''), /Gör på fordonet/, f);
});

test('Checklista för fordonet: rött tills allt är bockat, rött igen när något nytt kommer', async () => {
  const run = await app();
  run(`const tick = () => store.set('chk', Object.fromEntries(chkRows(calc(), 'U').map(q => [chkKey(q), Date.now()])));
    const st = () => { const s = chkState(calc(), 'U'); return [s.done, s.n, chkRows(calc(), 'U').length]; };
    const left = () => { const c = chkGet(); return chkRows(calc(), 'U').filter(q => !c[chkKey(q)]).map(q => q.t); };`);
  const J = c => JSON.parse(run(`JSON.stringify(${c})`)), add = (un, v, x = {}) => run(`S.items.push({ id: DB.rows.find(e => e.un === '${un}' && (!'${v}' || e.pg === '${v}' || e.cl === '${v}')).id, qty: 5, name: '', pcs: 0, kgpc: 0, ...${JSON.stringify(x)} }); save()`);
  // Ingen last: inga rutor och ingen färg.
  run(`last('CIV','VALUE',[]); store.set('chk', {})`); assert.doesNotMatch(run('reqList(calc())'), /chklist|checkbox|chkask/);
  // Återställ ligger ovanför listan. Bara "Ja" tar bort bockarna.
  assert.match(run(`last('CIV','VALUE',[['1202','',200]]); reqList(calc())`), /data-act="chkask"[^]*data-g="U"/); assert.match(read('app.js'), /case 'chkno': closeSheet\(\); break;/);
  // En ruta per åtgärd. Grönt först när den sista är bockad.
  run(`last('CIV','VALUE',[['1202','',200]]); save()`); const [d0, n0, all] = J('st()'); assert.deepEqual([d0, n0], [false, 0]); assert.equal(run('reqList(calc())').match(/type="checkbox"/g).length, run('chkRows(calc()).length'));
  run(`{ const k = chkRows(calc(), 'U').map(chkKey); store.set('chk', Object.fromEntries(k.slice(1).map(x => [x, Date.now()]))); }`); assert.deepEqual(J('st()'), [false, all - 1, all]);
  run('tick()'); assert.deepEqual(J('st()'), [true, all, all]); assert.match(run('reqList(calc())'), /chklist done"[^]*✓ Alla \d+ klara/);
  // Ny mängd eller nytt ämne: bara kontrollen före lastning (överlast) ska göras igen.
  run('S.items[0].qty = 300; save()'); assert.equal(J('st()')[0], false); assert.equal(J('left()').length, 1); assert.match(J('left()')[0], /^Före lastning.*överlastat/); run('tick()');
  run('S.items.push({ ...S.items[0] }); save()'); assert.match(J('left()').join(), /^Före lastning/); run('S.items.pop(); save(); tick()'); // samma vara en gång till
  add('1263', 'III'); assert.equal(J('st()')[0], false); assert.equal(J('left()').length, 1); assert.match(J('left()')[0], /^Före lastning/);
  // Högre krav ger nya åtgärder. Tillbaka igen: det som försvann är inte längre bockat.
  run('tick()'); run(`S.level = 'FULL'; save()`); assert.ok(J('left()').some(t => /^Orange skylt fram/.test(t))); run('tick()'); assert.equal(J('st()')[0], true);
  run(`S.level = 'VALUE'; save(); S.level = 'FULL'; save()`); assert.ok(J('left()').some(t => /^Orange skylt fram/.test(t))); assert.equal(J('st()')[0], false);
  // Giftig gas: flyktutrustning är ny.
  run('tick()'); add('1017', ''); assert.ok(J('left()').some(t => /^Flyktutrustning/.test(t)));
  // Annat fordon: allt ska göras igen.
  run(`last('CIV','FULL',[['1202','',200]]); save(); tick(); S.veh = 'trailer'; save()`); assert.equal(J('st()')[1], 0);
  // Tank: siffrorna på skylten är en egen åtgärd. Byte av ämne gör den röd.
  run(`last('CIV','FULL',[['1203','',5000]]); S.veh = 'tank'; save(); tick()`); assert.equal(J('st()')[0], true); assert.match(run(`calc().req.map(q => q.t).join('\\n')`), /^Skyltar och märken för den här lasten: orange skylt fram och bak med 33 \/ 1203 \(räcker bara om [^)]*\); miljömärke/m);
  run(`S.items[0].id = DB.rows.find(e => e.un === '1202').id; save()`); assert.ok(J('left()').some(t => /med 30 \/ 1202/.test(t))); assert.ok(J('left()').some(t => /^Orange skylt fram/.test(t))); assert.ok(J('left()').some(t => /^Ta bort eller täck/.test(t)));
  // FoBu: miljömärket på behållaren hör också till fordonet. Smält ämne i tank: märke för temperatur.
  run(`last('CIV','FULL',[['1149','',500]]); S.veh = 'fobu'; save(); tick(); S.items[0].env = true; save()`); assert.equal(J('st()')[0], false); assert.ok(J('left()').some(t => /varje IBC med UN 1149: .* och miljömärke på två/.test(t)));
  run(`last('CIV','FULL',[]); S.items = [{ id: DB.rows.find(e => hotOf(e) === 1 && vehBlock([{ e, qty: 50, id: e.id }], 'tank', { conf: [] }) === null).id, qty: 50, name: '', pcs: 0, kgpc: 0 }]; S.veh = 'tank'; save()`); assert.ok(J('left()').some(t => /märke för förhöjd temperatur om UN \d{4} är minst 100 °C/.test(t)));
  // Aldrig grönt när lasten är fel eller mängd saknas.
  for (const c of [`last('CIV','VALUE',[['1203','',5000]])`, `last('CIV','VALUE',[['1202','',0]])`, `last('MIL','FULL',[['0081','',50],['1203','',300]])`]) { run(`${c}; save(); tick()`); const [d, n, a] = J('st()'); assert.equal(n, a); assert.equal(d, false, c); assert.match(run('reqList(calc())'), /chklist todo"[^]*Fel i lasten/); }
  // Bockar gäller i 12 timmar. En tid i framtiden (fel klocka) gäller inte.
  run(`last('CIV','VALUE',[['1202','',200]]); save(); tick()`); const age = h => run(`store.set('chk', Object.fromEntries(Object.keys(store.get('chk', {})).map(k => [k, Date.now() - ${h} * 36e5])))`);
  age(11.9); assert.equal(J('st()')[0], true); age(12.1); assert.equal(J('st()')[1], 0); age(-1); assert.equal(J('st()')[1], 0);
  // Tömd last och "Radera alla mina uppgifter" tar bort bockarna.
  run('tick(); S.items = []; save()'); assert.deepEqual(J(`store.get('chk', {})`), {}); run(`last('CIV','VALUE',[['1202','',200]]); tick(); store.wipe()`); assert.equal(J('st()')[1], 0);
});

test('Checklista: varje ämne, nivå och fordon har en egen ruta för varje åtgärd', async () => {
  const run = await app(), bad = JSON.parse(run(`(() => { const bad = []; let n = 0;
    for (const e of DB.rows) for (const m of ['CIV', 'MIL']) for (const l of ['VALUE', 'FULL']) { S.items = [{ id: e.id, qty: 50, name: '', pcs: 0, kgpc: 0 }]; S.mode = m; S.level = l; S.veh = VEH[n++ % VEH.length][0];
      const r = calc(), rows = chkRows(r), h = reqList(r), k = rows.map(chkKey);
      if (new Set(k).size !== k.length) bad.push(['dubbel', e.un, S.veh]);
      if ((h.match(/type="checkbox"/g) || []).length !== rows.length) bad.push(['rutor', e.un, S.veh]);
      const mk = marking(r), t = rows.map(q => q.t).join(); for (const p of [...(mk.front && mk.front.length ? [mk.front] : []), ...mk.side]) if (!t.includes(p.join(' / '))) bad.push(['siffror', e.un, S.veh]);
      if (mk.plc.includes('M') && !/miljömärke på/.test(t)) bad.push(['miljö', e.un, S.veh]); if (mk.plc.includes('H') && !/förhöjd temperatur/.test(t)) bad.push(['hett', e.un, S.veh]);
      if (mk.txt.some(x => /förhöjd temperatur/.test(x[0])) && !/förhöjd temperatur/.test(t)) bad.push(['smält', e.un, S.veh]); for (const b of mk.ibc) if (!t.includes('varje IBC med UN ' + b.un + ': ')) bad.push(['ibc', e.un, S.veh]); }
    return JSON.stringify(bad.slice(0, 9)); })()`));
  assert.deepEqual(bad, []);
});

test('Checklista: märken som sitter på fordonet har egna rutor', async () => {
  const run = await app(), U = (rows, l, v, m = 'CIV') => JSON.parse(run(`last('${m}','${l}',${JSON.stringify(rows)}); S.veh = '${v}'; JSON.stringify(chkRows(calc(), 'U').map(q => q.t + ' | ' + q.s))`)).join('\n');
  const mix = [['1203', '', 500], ['1830', '', 500]], D = [['1202', '', 200]];
  for (const [t, a] of [
    [U(mix, 'FULL', 'tankc'), [/Syns containerns storetiketter och miljömärken inte.*5\.3\.1\.3, 5\.3\.6\.1/, /Syns sifferskyltarna.*3000 liter.*5\.3\.2\.1\.5/]],
    [U(D, 'FULL', 'hook'), [/Syns containerns storetiketter/, /växelflaket.*sitta kvar.*bilaga S 10\.2/]],
    [U(D, 'FULL', 'trailer'), [/Kopplas släpet loss.*orange skylt bak\. \|/, /Ställer ni upp släpet/]], [U(D, 'FULL', 'trailer', 'MIL'), [/skylt även fram.*mom 43, 49/]], [U(D, 'FULL', 'hook', 'MIL'), [/Syns containerns.*kap 2 mom 47, 48$/m]],
    [U([['1965', '', 50]], 'FULL', 'truck'), [/UN 1965 i täckt fordon.*INGEN VENTILATION.*hytten.*CV36/]], [U([['1965', '', 50]], 'VALUE', 'truck', 'MIL'), [/INGEN VENTILATION.*mom 52/]], [U([['3170', 'II', 50]], 'FULL', 'truck'), [/INNESLUTNING ÖPPNAS.*CV37/]],
    [U([['1845', '', 50]], 'VALUE', 'truck'), [/varningsmärke för kvävning/]], [U([['1845', '', 50], ['1203', '', 50]], 'FULL', 'truck'), [/varningsmärke för kvävning/]], [U([['3359', '', 1]], 'VALUE', 'truck'), [/varningsmärke för gasbehandling/]],
    [U([['1203', '', 5000]], 'FULL', 'tank'), [/33 \/ 1203 \(räcker bara om inget annat gods/]], [U([['1203', '', 500]], 'FULL', 'fobu'), [/miljömärke på två.*5\.2\.1\.8\.1, 5\.2\.1\.8\.2/]],
  ]) for (const x of a) assert.match(t, x);
  assert.doesNotMatch(U([['1203', '', 500], ['1202', '', 500]], 'FULL', 'tank'), /räcker bara/); assert.doesNotMatch(U(D, 'VALUE', 'trailer'), /Kopplas|Ställer/); assert.doesNotMatch(U(D, 'FULL', 'truck'), /lastdörrarna|Syns|Kopplas/);
});

test('Checklistor för papper, lastning och kollin', async () => {
  const run = await app(), J = c => JSON.parse(run(`JSON.stringify(${c})`));
  run(`const tickAll = () => store.set('chk', Object.fromEntries(chkRows(calc()).map(q => [chkKey(q), Date.now()]))), klar = () => ['U', 'P', 'L', 'K'].map(g => chkState(calc(), g).done);
    const kvar = () => { const c = chkGet(); return chkRows(calc()).filter(q => !c[chkKey(q)]).map(q => q.g + ' ' + q.t); };`);
  run(`last('CIV','FULL',[['1202','',200]]); save()`); const h = run('reqList(calc())');
  for (const g of ['U', '!', 'P', 'L', 'K']) assert.match(h, new RegExp(`class="req chklist todo" data-g="${g}"`)); for (const g of ['F']) assert.match(h, new RegExp(`class="req" data-g="${g}"`));
  assert.equal(h.match(/data-act="chkask"/g).length, 1);
  // Varje lista har sin egen färg.
  run(`store.set('chk', Object.fromEntries(chkRows(calc(), 'P').map(q => [chkKey(q), Date.now()])))`); assert.deepEqual(J('klar()'), [false, true, false, false]);
  run('tickAll()'); assert.deepEqual(J('klar()'), [true, true, true, true]);
  // Ny vara: kollin, lastning och godsdeklaration igen. Skriftliga instruktioner är fortfarande bockade.
  run(`S.items.push({ ...S.items[0], qty: 5 }); save()`); assert.deepEqual(J('klar()'), [false, false, false, false]); const k = J('kvar()'); assert.ok(k.some(t => /^P Godsdeklaration/.test(t))); assert.ok(k.some(t => /^K Märk och etikettera/.test(t))); assert.ok(!k.some(t => /Skriftliga instruktioner/.test(t)));
  // Annat fordon: kollina är samma, resten görs igen.
  run(`tickAll(); S.veh = 'van'; save()`); assert.deepEqual(J('klar()'), [false, false, false, true]);
  // FoBu är en annan behållare: kollina igen. Fler kollin med samma mängd: också igen.
  run(`tickAll(); S.veh = 'fobu'; save()`); assert.equal(J('klar()')[3], false); run(`tickAll(); S.items[0].pk = 900; save()`); assert.deepEqual(J('klar()'), [false, false, false, false]);
  // Papper: bara skriftliga instruktioner och fordonets certifikat behåller bocken vid ny last.
  for (const c of [`last('CIV','FULL',[['1203','',5000],['1202','',500]]); S.veh = 'tank'`, `last('CIV','VALUE',[['1202','',5,{ how: 'LQ' }]])`, `last('CIV','FULL',[['0336','',50]])`]) { run(`${c}; save(); tickAll(); S.items[0].qty += 1; save()`); const l = new Set(J('kvar()')); for (const t of J(`chkRows(calc(), 'P').map(q => 'P ' + q.t)`)) assert.equal(l.has(t), !/^P (Skriftliga instruktioner|Certifikat om godkännande)/.test(t), t); }
  // Fel i lasten: ingen lista är grön. LQ utan krav på fordonet: knappen Återställ finns ändå.
  run(`last('CIV','VALUE',[['1203','',5000]]); save(); tickAll()`); assert.deepEqual(J('klar()'), [false, false, false, false]);
  run(`last('CIV','VALUE',[['1202','',5,{ how: 'LQ' }]]); save()`); assert.match(run('reqList(calc())'), /chkask/);
});

test('Långa ämnesnamn bryts i korten', () => { assert.match(read('style.css'), /\.card,\.hit,\.para,details>div\{overflow-wrap:anywhere\}/); });

test('Checklista: "Viktigt för lasten"', async () => {
  const run = await app(), J = c => JSON.parse(run(`JSON.stringify(${c})`));
  run(`const T = () => { store.set('chk', Object.fromEntries(chkRows(calc()).map(q => [chkKey(q), Date.now()]))); }, V = () => { const c = chkGet(); return chkRows(calc(), '!').filter(q => !c[chkKey(q)]).map(q => q.t); }`);
  for (const m of ['CIV', 'MIL']) { run(`last('${m}','FULL',[['1202','',200]]); save()`); assert.equal(J(`chkState(calc(), '!').done`), false); assert.ok(J('V()').some(t => /^Lastsäkra/.test(t)));
    run('T()'); assert.equal(J(`chkState(calc(), '!').done`), true); assert.doesNotMatch(run('reqList(calc())'), /chklist todo/);
    // Ny last: lastsäkra och kontrollera kollina igen. Rökförbudet är samma.
    run('S.items.push({ ...S.items[0], qty: 5 }); save()'); const v = J('V()'); assert.ok(v.some(t => /^Lastsäkra/.test(t))); assert.ok(v.some(t => /^Kontrollera att kollina är hela/.test(t))); assert.ok(!v.some(t => /^Rök inte|^Ser ni ett fel/.test(t))); }
  assert.doesNotMatch(run('reqList(calc())'), /Läs också/);
});

test('Start: knappen "Mål, syfte och krav" öppnar en ruta', async () => {
  const run = await app(); run(`S.q = ''`);
  const v = run('viewSearch()'); assert.match(v, /data-act="msk"/); assert.ok(v.indexOf('Vid nödläge') < v.indexOf('data-act="msk"'));
  run('mskSheet()'); const html = run(`$('#sheet-body').innerHTML`);
  for (const t of ['Mål', 'Syfte', 'Krav på dig som använder appen']) assert.ok(html.includes(`<b>${t}</b>`), t);
  assert.match(html, /data-act="close"/);
});

test('Ny ruta börjar överst, öppen ruta stannar kvar', async () => {
  const run = await app();
  run(`$('#sheet').hidden = true; $('.sheet-box').scrollTop = 265; sheet('a')`); assert.equal(run(`$('.sheet-box').scrollTop`), 0);
  run(`$('.sheet-box').scrollTop = 265; sheet('b')`); assert.equal(run(`$('.sheet-box').scrollTop`), 265);
});

test('Räkna: 0 poäng visar orsak och källa', async () => {
  const run = await app(), T = (m, l, un, q, x = {}) => run(`last('${m}','${l}',${JSON.stringify([[un, '', q, x]])}); ptsTxt(calc().items[0], calc())`);
  const R = /0 poäng är rätt/;
  for (const l of ['VALUE', 'FULL', 'SPECIAL']) for (const un of ['0012', '0014', '0323']) { const t = T('MIL', l, un, 800); assert.match(t, /800 × 0 = <b>0<.*1\.4S är transportkategori 4/); assert.match(t, /Källa: SäkI 13 kap 2 mom 71 \(tabell 2:9\), ADR-S 1\.1\.3\.6\.3, 1\.1\.3\.6\.4</); }
  assert.match(T('CIV', 'VALUE', '0012', 5), /Källa: ADR-S 1\.1\.3\.6\.3, 1\.1\.3\.6\.4</);
  assert.match(T('MIL', 'VALUE', '3268', 5), /UN 3268 är transportkategori 4.*SäkI/); assert.doesNotMatch(T('MIL', 'VALUE', '3548', 5), /SäkI/); assert.match(T('MIL', 'VALUE', '3548', 5), R);
  // Kategori 0 får aldrig se ut som "0 poäng är rätt".
  assert.match(T('CIV', 'VALUE', '1051', 5), /class="no">Transportkategori 0.*får inte köras som Undantag 1\.1\.3\.6/); assert.match(T('CIV', 'FULL', '1051', 5), /bara köras som ADR fullt ut/);
  assert.match(T('MIL', 'VALUE', '2810', 5), /class="no">Transportkategori 0.*Källa: SäkI 13 kap 2 mom 71 \(tabell 2:9\)</); assert.doesNotMatch(T('CIV', 'VALUE', '2810', 5), /kategori 0/);
  assert.match(T('MIL', 'SPECIAL', '1051', 5), /class="no">Transportkategori 0 räknas inte i poäng\. Se den röda texten överst/);
  // Kategori 0 som inte står i tabellen i 1.1.3.6.3: källan är särbestämmelse 677 eller tabell A.
  const S0 = (m, x) => run(`S.mode = '${m}'; S.level = 'VALUE'; S.items = [${x}]; ptsTxt(calc().items[0], calc())`).match(/Källa: ([^<]+)/)[1], A0 = "DB.rows.find(e => e.un === '2870' && !e.pg).id";
  for (const m of ['CIV', 'MIL']) {
    for (const un of ['3090', '3091', '3480', '3481', '3551', '3552']) assert.equal(S0(m, `{ id: DB.rows.find(e => e.un === '${un}').id, qty: 5, bat: 'farl' }`), 'ADR-S 3.3 (677)', un);
    for (const x of ['qty: 5', "qty: 0, how: 'TOM'"]) assert.equal(S0(m, `{ id: ${A0}, ${x} }`), 'ADR-S 1.1.3.6.1, tabell A kolumn 15');
    assert.match(S0(m, "{ id: DB.rows.find(e => e.un === '2870' && e.pg === 'I').id, qty: 5 }"), /ADR-S 1\.1\.3\.6\.3$/);
  }
  assert.match(T('CIV', 'VALUE', '1202', 5, { how: 'LQ' }), /1\.1\.3\.4\.2, 1\.1\.3\.6\.5/);
  assert.match(T('CIV', 'VALUE', '1203', 0, { how: 'TOM' }), /kategori 4\. Värde 0.*1\.1\.3\.6\.1/); assert.match(T('CIV', 'VALUE', '1051', 0, { how: 'TOM' }), /kategori 0 gäller fortfarande/);
  assert.match(T('CIV', 'VALUE', '1043', 5), /Transportkategori saknas/); assert.match(T('CIV', 'VALUE', '3316', 5), /Välj förpackningsgrupp/);
  assert.match(T('CIV', 'VALUE', '0012', 0), /Mängd saknas/); assert.equal(T('CIV', 'VALUE', '1202', 5), 'Poäng: 5 × 1 = <b>5</b>');
  // Hela tabell A: varje rad som ger 0 poäng har en orsak, och bara kategori 4 är "rätt".
  for (const m of ['CIV', 'MIL']) assert.equal(run(`S.mode = '${m}'; S.level = 'VALUE'; DB.rows.filter(e => { S.items = [{ id: e.id, qty: 5, name: '', pcs: 0, kgpc: 0 }]; const r = calc(), i = r.items[0], t = ptsTxt(i, r); return (ptsOf(i) === 0 && !/Källa:|ADR-S 5\\.5/.test(t)) || /0 poäng är rätt/.test(t) !== (catOf(i.e) === 4); }).map(e => e.un).join()`), '', m);
  run(`last('MIL','FULL',[['0012','',800]])`); assert.match(run('viewRakna()'), R);
});

test('Räkna: "Töm lasten" ligger överst och frågar först', async () => {
  const run = await app(), src = read('app.js');
  run(`last('CIV','VALUE',[['1202','',5]])`); const h = run('viewRakna()');
  assert.equal(h.match(/data-act="clear"/g).length, 1); assert.ok(h.indexOf('data-act="clear"') < h.indexOf('</h1>'));
  run(`last('CIV','VALUE',[])`); assert.doesNotMatch(run('viewRakna()'), /data-act="clear"/);
  // Knappen öppnar bara frågan. Bara "Ja" tömmer lasten.
  const ask = src.match(/case 'clear': (.*)/)[1]; assert.match(ask, /^sheet\(.*Är du säker\?.*data-act="close">Nej.*data-act="clearyes">Ja/); assert.doesNotMatch(ask, /S\.items = /);
  assert.match(src, /case 'clearyes': S\.items = \[\]; S\.tpl = null; closeSheet\(\); save\(\); render\(\);/);
});
test('Sök: ämnet med det namnet kommer först, och inga träffar försvinner', async () => {
  const run = await app(), forst = q => run(`searchAdr('${q}')[0].un`);
  for (const [q, un] of [['gasol', '1965'], ['klor', '1017'], ['propan', '1978'], ['butan', '1011'], ['svavelsyra', '1830'], ['bensin', '1203'], ['diesel', '1202'], ['fotogen', '1223'], ['aceton', '1090'], ['etanol', '1170'], ['syre', '1072'], ['ammunition', '0012'], ['litiumbatteri', '3090'], ['trotyl', '0209']]) assert.equal(forst(q), un, q);
  assert.ok(run(`['0014', '0328', '0338'].every(u => searchAdr('ammunition', 15).some(e => e.un === u))`));
  assert.equal(run(`searchAdr('gasol', 9999).some(e => e.un === '1202')`), true);
});
test('Rutan överst i Sammanfattning: kvar, klart och fel i lasten', async () => {
  const run = await app(), box = () => run('leftBox(calc())');
  run(`last('MIL','VALUE',[['1202','',200]])`);
  assert.match(box(), /Kvar innan ni kör: (\d) av \1 listor/);
  run(`store.set('chk', Object.fromEntries(chkRows(calc()).map(q => [chkKey(q), Date.now()])))`);
  assert.match(box(), /✓ Alla \d listor är bockade/); assert.doesNotMatch(box(), /○/);
  run(`S.items[0].qty = 0`);
  assert.match(box(), /Rätta lasten först/); assert.doesNotMatch(box(), /Alla \d listor är bockade/);
  assert.match(run('viewSummary()'), /id="left"[^]*data-act="dg"[^]*class="req/);
  run('S.items = []'); assert.doesNotMatch(run('viewSummary()'), /id="left"/);
});
test('Ångra: borttagen vara kommer tillbaka på samma plats, med mängd och bockar', async () => {
  const run = await app();
  run(`last('MIL','VALUE',[['1202','',200],['1203','',20],['1965','',11]]); store.set('chk', Object.fromEntries(chkRows(calc()).map(q => [chkKey(q), Date.now()])))`);
  const fore = run('JSON.stringify(S.items)'), klar = run(`chkState(calc(), 'K').txt`);
  run('delItem(1)'); assert.equal(run('S.items.length'), 2);
  run('undoDel()'); assert.equal(run('JSON.stringify(S.items)'), fore); assert.equal(run(`chkState(calc(), 'K').txt`), klar);
  run('undoDel()'); assert.equal(run('S.items.length'), 3); // bara en gång
  run('delItem(1); S.items[0].qty = 300; save(); undoDel()'); assert.notEqual(run(`chkState(calc(), 'K').txt`), klar); assert.equal(run('S.items.length'), 3);
  run('delItem(0); noUndo(); undoDel()'); assert.equal(run('S.items.length'), 2);
});
test('Favoriter och senast använda: ordning, borttagen egen lista och saknat UN-nummer', async () => {
  const run = await app(), id = un => run(`DB.rows.find(e => e.un === '${un}').id`);
  assert.equal(run('addResults()'), '');
  ['1202', '1203', '1202'].forEach(u => run(`recent('a|${id(u)}')`));
  assert.match(run('addResults()'), /Senast använda[^]*UN 1202[^]*UN 1203/); assert.equal(run('addResults()').match(/data-act="add"/g).length, 2);
  run(`store.set('fav', ['a|${id('1203')}', 'a|finns-inte'])`);
  assert.match(run('addResults()'), /Favoriter[^]*UN 1203[^]*Senast använda[^]*UN 1202/); assert.equal(run('addResults()').match(/data-act="add"/g).length, 2);
  run(`store.set('own', [{ fbet: 'M1', fben: 'Egen "sak"', un: '1203', cl: '3', kg: 5 }]); store.set('fav', [ownKey(own()[0])])`);
  assert.match(run('addResults()'), /data-act="addown" data-i="0"/);
  run(`store.set('own', [{ fbet: 'M1', fben: 'Egen "sak"', un: '1203', cl: '3', kg: 6 }])`); // ny vikt: den gamla visas inte
  assert.doesNotMatch(run('addResults()'), /Egen/);
  for (let i = 0; i < 30; i++) run(`recent('a|' + DB.rows[${i}].id)`);
  assert.equal(run(`store.get('sen').length`), 20);
});

test('Dator: menyn till vänster, spalterna är hela och telefonens rad är kvar', async () => {
  const run = await app();
  for (const t of [0, 1, 2]) {
    run(`last('CIV','VALUE',[['1202','',5]]); S.tab = ${t}`); const n = run('navBar()');
    assert.match(n, /^<button[^]*data-act="menu"[^]*<div class="side">/);
    assert.equal(n.split('class="side"')[1].match(/aria-current="page"/g).length, 1); assert.match(n, new RegExp(`menu-it on" data-tab="${t}"`));
  }
  assert.doesNotMatch(run('sideNav()'), /disabled/); run('S.items = []'); assert.match(run('sideNav()'), /data-act="dg" disabled/);
  for (const rows of ['', `['1202','',5]`, `['1202','',5000],['0081','',50]`]) for (const v of ['viewRakna', 'viewSummary']) {
    run(`last('CIV','VALUE',[${rows}])`); const h = run(`${v}()`);
    assert.equal((h.match(/<div\b/g) || []).length, (h.match(/<\/div>/g) || []).length, v);
  }
});
