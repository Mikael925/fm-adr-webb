'use strict';
// FM-ADR webb. All data finns i webbläsaren. Inget skickas till server.
const VERSION = '0.11.0';
// Regelversion och slutdatum läses från data/adr.json: rules, validTo (ÅÅÅÅ-MM-DD), validNote.
const expired = () => !!DB.validTo && today() > DB.validTo;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Visar upp till 4 decimaler. Ett värde över 0 visas aldrig som 0.
const dec = v => { v = Number(v) || 0; const n = v !== 0 && Math.abs(v) < 0.001 ? 7 : 4; return v.toFixed(n).replace(/\.?0+$/, '') || '0'; };
const fmt = v => dec(v).replace('.', ',');
const clean = v => Math.round(v * 1e7) / 1e7; // tar bort räknebrus, t.ex. 0,1 + 0,2
const num = s => parseFloat(String(s).replace(',', '.')) || 0;
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('fmadr.' + k)) ?? d; } catch (e) { return d; } },
  set(k, v) { localStorage.setItem('fmadr.' + k, JSON.stringify(v)); },
};

let DB = null, INFO = [];
const S = {
  tab: Math.min(2, store.get('tab', 0)), q: '', addQ: '',
  items: store.get('items', []), // {id, qty, name, pcs, kgpc}
  mode: store.get('mode', 'MIL'), level: store.get('level', 'VALUE'),
  tank: false, heavy: false, tpl: null, veh: store.get('veh', 'truck'),
};
let AMKAT = [];
const own = () => [...store.get('own', []), ...AMKAT];
const save = () => { store.set('items', S.items); store.set('mode', S.mode); store.set('level', S.level); store.set('tab', S.tab); store.set('veh', S.veh); };

// ---------- Data ----------
const byId = id => DB.byId.get(id);
const nameOf = e => DB.names[e.un] || e.sv;
const labelsOf = e => (e.lab || '').split(/[ +]+/).map(x => x.trim()).filter(Boolean);
const forbidden = e => /FÖRBJUDEN/.test(e.pg || '');
const variant = e => [`Klass ${e.c}`, e.cl && e.cl !== e.c ? e.cl : null, forbidden(e) ? 'TRANSPORT FÖRBJUDEN' : e.pg ? `FG ${e.pg}` : null].filter(Boolean).join(' · ');
// SäkI 13 mom 44 och tabell 2:9: UN 2810 och 2927 är kategori 0 i Försvarsmakten.
const MIL0 = ['2810', '2927'];
const catOf = e => S.mode === 'MIL' && MIL0.includes(e.un) ? 0 : (e.cat === undefined || e.cat === null || e.cat === '') ? -1 : Number(e.cat);

function searchAdr(q, limit = 30) {
  q = q.trim().toLowerCase();
  if (!q) return DB.rows.filter(e => DB.names[e.un]).slice(0, limit);
  const d = q.replace(/^un\s*/, '');
  if (/^\d+$/.test(d)) return DB.rows.filter(e => e.un.startsWith(d) || e.un.includes(d)).slice(0, limit);
  const al = new Set(Object.entries(DB.aliases).filter(([k]) => k.includes(q) || q.includes(k)).flatMap(([, v]) => v));
  const hits = DB.rows.filter(e => al.has(e.un) || (DB.names[e.un] || '').toLowerCase().includes(q) || e.sv.toLowerCase().includes(q));
  return hits.sort((a, b) => (al.has(a.un) || DB.names[a.un] ? 0 : 1) - (al.has(b.un) || DB.names[b.un] ? 0 : 1)).slice(0, limit);
}
function searchOwn(q, limit = 30) {
  const w = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = own();
  if (!w.length) return [];
  return list.map((a, i) => ({ ...a, i })).filter(a => { const h = `${a.fbet} ${a.fben} ${a.un} ${a.cl}`.toLowerCase(); return w.every(x => h.includes(x)); }).slice(0, limit);
}
function searchInfo(q) {
  const w = q.trim().toLowerCase().split(/\s+/).filter(x => x.length > 1);
  if (!w.length) return [];
  const out = [];
  INFO.forEach(s => s.paras.forEach(p => {
    const h = `${s.title} ${p.t} ${p.x}`.toLowerCase();
    const sc = w.filter(x => h.includes(x)).length;
    if (sc >= Math.max(1, Math.ceil(w.length / 2))) out.push({ sc, s, p });
  }));
  return out.sort((a, b) => b.sc - a.sc).slice(0, 6);
}
// Rader i tabell A för egen artikel. sure = exakt en möjlig rad. Annars väljer användaren.
function adrFor(a) {
  const rows = DB.rows.filter(e => e.un === a.un);
  // UN 0190 (prov) har ingen klass i tabell A. Klassen kommer från artikeln.
  if (rows.length === 1 && rows[0].c === '1' && !rows[0].cl && /^1\.[1-6][A-S]$/.test(a.cl)) return { rows, sure: rows[0], cl: a.cl };
  const hit = rows.filter(e => (e.cl || e.c) === a.cl);
  const same = hit.length && hit.every(e => e.lab === hit[0].lab && e.cat === hit[0].cat && e.tun === hit[0].tun && e.pg === hit[0].pg);
  return { rows: hit.length ? hit : rows, sure: same ? hit[0] : null, mismatch: rows.length > 0 && !hit.length };
}
// Artikelns rad. Klass från artikeln används bara när tabell A saknar klass (UN 0190).
function entryOf(i) {
  const e = byId(i.id);
  return e && i.cl && !e.cl ? { ...e, cl: i.cl, lab: /^1\.[456]/.test(i.cl) ? i.cl.slice(0, 3) : '1' } : e;
}

// ---------- Beräkning (samma regler som Android-appen) ----------
const factor = c => ({ 1: 50, 2: 3, 3: 1 }[c] || 0);
// ADR-S 2027 har × 50 för dessa ämnen i kategori 1. Övergångsregel 1.6.1.61: × 20 får användas till och med 2030-12-31.
// SäkI 13 tabell 2:9 har × 50, därför bara Civil.
const X20 = ['0081', '0082', '0084', '0241', '0331', '0332', '0482', '1005', '1017'], X20_TO = '2030-12-31';
const x20 = () => S.mode === 'CIV' && today() <= X20_TO;
const facOf = e => x20() && catOf(e) === 1 && X20.includes(e.un) ? 20 : factor(catOf(e));
const ptsOf = i => clean(i.qty * facOf(i.e));
// Summa per transportkategori och faktor: [kategori, faktor, mängd]
function catSums(items) {
  const m = new Map();
  items.forEach(i => { const c = catOf(i.e), f = facOf(i.e), k = c + '|' + f; if (c > 0) m.set(k, [c, f, clean((m.get(k) || [0, 0, 0])[2] + i.qty)]); });
  return [...m.values()].filter(x => x[2]).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
}
const unitFor = e => e.c === '1' ? 'kg nettoexplosiv' : e.c === '2' ? 'liter (kärlvolym) / kg' : e.c === '3' ? 'liter' : 'kg eller liter';
function calc() {
  const items = S.items.map((i, idx) => ({ ...i, idx, e: entryOf(i) })).filter(i => i.e);
  const mil = S.mode === 'MIL';
  const points = clean(items.reduce((a, i) => a + ptsOf(i), 0));
  const hasCat0 = items.some(i => catOf(i.e) <= 0);
  const level = S.level === 'FULL' ? 'FULL' : (mil && S.level === 'SPECIAL' ? 'SPECIAL' : 'VALUE');
  const tank = S.tank || ['tank', 'tankc'].includes(S.veh);
  const lvlOver = level !== 'FULL' && (hasCat0 || tank || points > 1000);
  const forb = items.filter(i => forbidden(i.e)), noQty = items.filter(i => !(i.qty > 0));
  const unq = a => [...new Set(a.map(i => 'UN ' + i.e.un))].join(', ');
  const over = lvlOver || forb.length > 0 || noQty.length > 0;
  const name = level === 'SPECIAL' ? 'Speciell tillämpning' : level === 'VALUE' ? (mil ? 'Värdeberäknad mängd' : 'Undantag 1.1.3.6') : 'ADR fullt ut';
  const src = level === 'SPECIAL' ? 'SäkI 13 mom 41–43' : level === 'VALUE' ? (mil ? 'SäkI 13 mom 44' : 'ADR-S 1.1.3.6') : (mil ? 'SäkI 13 mom 44–45' : 'ADR-S 1.1.3.6');
  const reason = forb.length ? `${unq(forb)} får inte transporteras. Ta bort det från lasten.`
    : noQty.length ? `Mängd saknas för ${unq(noQty)}. Skriv mängden. Värdet är inte klart.`
    : level === 'FULL' ? 'Du valde ADR fullt ut. Ingen gräns för mängden. Alla krav i ADR gäller.'
    : hasCat0 ? `Lasten har ett ämne i transportkategori 0. Det får inte köras som ${name}. Ta bort det eller välj ADR fullt.`
    : tank ? `Tank eller fordonsburen tankutrustning (IBC): ${name} gäller inte. Välj ADR fullt.`
    : points > 1000 ? `Värdet ${fmt(points)} är över 1000. Du får inte lasta mer än 1000 med ${name}. Minska lasten eller välj ADR fullt.`
    : level === 'SPECIAL' ? `Värdet ${fmt(points)} är högst 1000. Gränsen 1000 gäller Speciell tillämpning A. B har ingen värdegräns. C: högst 60 liter bränsle i dunkar.`
    : `Värdet ${fmt(points)} är högst 1000. ${name} gäller.`;
  const req = [], warn = [];
  const R = (t, s) => req.push({ t, s }), W = (t, s) => warn.push({ t, s });
  if (items.length) { R('Märk och etikettera alla kolli (UN-nummer + etiketter).', 'ADR-S 5.2'); R('Lastsäkra alla kolli.', 'ADR-S 7.5.7'); R('Transportdokument (fraktsedel / lastlista) med i fordonet.', 'ADR-S 5.4.1'); }
  if (level !== 'FULL') {
    R('Minst 1 brandsläckare, 2 kg pulver, med plomb och kontrolldatum.', mil ? 'SäkI 13 mom 40' : 'ADR-S 1.1.3.6.2, 8.1.4.2');
    R('Inga orange skyltar på fordonet.', mil ? 'SäkI 13 mom 44' : 'ADR-S 1.1.3.6.2');
    R('Föraren: minst utbildning för värdeberäknad mängd.' + (mil ? ' Ta med bevis: förarbevis med "FM FG 1000" eller utbildningsintyg.' : ''), mil ? 'SäkI 13 mom 17, 19, 44' : 'ADR-S 1.3');
    if (mil) R('Skriftliga instruktioner i kontrollboken. Läs dem före transport.', level === 'SPECIAL' ? 'SäkI 13 mom 41' : 'SäkI 13 mom 44, tabell 2:10');
    if (mil && level === 'VALUE' && items.some(i => i.e.c === '1')) R('Övervaka uppställt fordon med ammunition.', 'SäkI 13 mom 44, H SÄK VapAm');
  } else {
    R('Orange skylt fram och bak (reflekterande).', mil ? 'SäkI 13 mom 43' : 'ADR-S 5.3.2');
    R(S.heavy ? 'Brandsläckare: totalt 12 kg pulver, minst en på 6 kg.' : 'Brandsläckare efter fordonets vikt: ≤3,5 t 4 kg, 3,5–7,5 t 8 kg (minst en 2 kg resp. 6 kg).', mil ? 'SäkI 13 mom 40' : 'ADR-S 8.1.4');
    R('Utrustning: stoppklots, 2 varningsanordningar, varselväst och ficklampa per person, handskar, ögonskydd.', mil ? 'SäkI 13 mom 41' : 'ADR-S 8.1.5');
    R('Skriftliga instruktioner i hytten. Ny text från 2027. Den gamla får användas till och med 2027-12-31.', 'ADR-S 5.4.3, 1.6.1.58');
    if (items.some(i => ['3536', '3563', '3564'].includes(i.e.un))) R('Batterier installerade i lastbärare: orange skylt med farlighetsnummer och UN-nummer även på lastbärarens båda sidor.', 'ADR-S 5.3.2.1.4');
    R('Föraren: ADR-intyg' + (mil ? ' + militär utbildning.' : '.'), mil ? 'SäkI 13 mom 22' : 'ADR-S 8.2');
  }
  const c1 = class1Div(items);
  const placards = level === 'FULL' ? [...(c1 && !(c1.div === '1.4' && c1.grp === 'S') ? [c1.div + c1.grp] : []), ...new Set(items.flatMap(i => labelsOf(i.e)).filter(l => l[0] === '7'))] : [];
  if (placards.length) R(`Storetiketter (${placards.join(', ')}) på båda sidor och bak.`, 'ADR-S 5.3.1.1.2, 5.3.1.5');
  if (c1 && c1.mixed) W(`Klass 1 med olika underklasser (${c1.divs.join(', ')}). Hela lasten räknas och märks som ${c1.div}${c1.grp}.${c1.rule15 ? ' Regel: 1.5D tillsammans med 1.2 räknas som 1.1.' : ' Farligaste underklassen gäller (1.1, 1.5, 1.2, 1.3, 1.6, 1.4).'}`, 'ADR-S 5.3.1.1.2, 7.5.5.2.2');
  const expl = items.filter(i => i.e.c === '1');
  mixCheck(items).forEach(m => m.bad ? warn.unshift({ t: 'FÖRBJUDET: ' + m.t, s: m.s }) : W(m.t, m.s));
  const exr = exCheck({ items });
  if (exr && exr.over) warn.unshift({ t: `FÖRBJUDET: ${fmt(exr.kg)} kg explosivämne (${exr.key}) är mer än EX/III får lasta (${fmt(exr.iii)} kg).`, s: 'ADR-S 7.5.5.2.1' });
  else if (exr && exr.iiiOnly) W(`${fmt(exr.kg)} kg explosivämne (${exr.key}): fordonet måste vara EX/III.`, 'ADR-S 7.5.5.2.1');
  if (expl.length) W('Klass 1: kontrollera transportskydd för ammunition.', 'H SÄK VapAm kap 5');
  if (items.some(i => catOf(i.e) < 0)) W('En artikel saknar transportkategori. Kontrollera i ADR-S tabell A.', 'ADR-S 3.2');
  if (level !== 'FULL' && S.mode === 'MIL' && items.some(i => MIL0.includes(i.e.un))) W('UN 2810 och UN 2927 får inte köras som värdeberäknad mängd i Försvarsmakten. Fråga säkerhetsrådgivare.', 'SäkI 13 mom 44, tabell 2:9');
  if (items.some(i => i.e.c === '1' && !i.e.cl)) W('Klass saknas för UN 0190. Samlastning och storetiketter kontrolleras inte. Kontrollera klassen.', 'ADR-S 2.2.1');
  items.filter(i => i.acl).forEach(i => W(`${i.name}: listan anger ${i.acl}, men du valde ${i.e.cl || 'klass ' + i.e.c} (UN ${i.e.un}). Kontrollera märkningen på kollit.`, 'ADR-S tabell A'));
  if (noQty.length) warn.unshift({ t: `Mängd saknas för ${unq(noQty)}.`, s: 'ADR-S 1.1.3.6.3, 5.4.1.1.1' });
  if (forb.length) warn.unshift({ t: `FÖRBJUDET: ${unq(forb)} får inte transporteras.`, s: 'ADR-S tabell A' });
  if (lvlOver) warn.unshift({ t: `Lasten får inte köras som ${name}. Minska lasten eller välj ADR fullt.`, s: src });
  if (tank) W('Tank / fordonsburen tankutrustning (IBC): värdeberäknad mängd gäller inte.', 'SäkI 13 mom 44');
  const tun = level === 'FULL' ? [...new Set(items.map(i => i.e.tun).filter(Boolean))] : [];
  if (tun.length) W(`Tunnelkoder i lasten: ${tun.join(', ')}. Kontrollera tunnlar på vägen.`, 'ADR-S 8.6');
  return { items, points, level, name, src, reason, req, warn, placards, over, stop: forb.length ? 'Lasten har gods som är förbjudet att transportera.' : noQty.length ? 'Mängd saknas. Skriv mängden i Räkna.' : '', c1, labels: [...new Set(items.flatMap(i => labelsOf(i.e)))] };
}

// Klass 1, flera underklasser: farligaste gäller. 1.5D + 1.2 = 1.1 (ADR-S 5.3.1.1.2, 7.5.5.2.2).
const DIVORD = ['1.1', '1.5', '1.2', '1.3', '1.6', '1.4'];
function class1Div(items) {
  const ex = items.filter(i => i.e.c === '1' && /^1\.[1-6]/.test(i.e.cl || ''));
  if (!ex.length) return null;
  const divs = DIVORD.filter(d => ex.some(i => i.e.cl.startsWith(d)));
  const rule15 = divs.includes('1.2') && ex.some(i => i.e.cl === '1.5D');
  const grps = [...new Set(ex.map(i => i.e.cl.slice(3)))];
  return { div: rule15 ? '1.1' : divs[0], grp: grps.length === 1 ? grps[0] : '', divs, rule15, mixed: divs.length > 1 };
}

// Samlastning (ADR-S 7.5.2.1, 7.5.2.2, 7.5.2.4). Kontrollerat mot ADR-S 2027 sid 1288–1290.
const MIXG = { A: 'A', B: 'BDS', C: 'CDEGNS', D: 'BCDEGNS', E: 'CDEGNS', F: 'FS', G: 'CDEGS', H: 'HS', J: 'JS', L: 'L', N: 'CDENS', S: 'BCDEFGHJNS' };
const NITRATES = ['1942', '2067', '3375', '1451', '2722', '1486', '1477', '1498', '1446', '2464', '1454', '1474', '1507'];
function mixKind(e) {
  const l = labelsOf(e), p = l[0] || '';
  if (e.c === '1' && ['1', '1.4', '1.5', '1.6'].includes(p)) return { x: true, div: (e.cl || '').slice(0, 3), g: (e.cl || '').slice(3), p };
  if (p === '4.1' && l.includes('1')) return { p: '4.1+1' };
  if (p === '5.2' && l.includes('1')) return { p: '5.2+1' };
  return { p };
}
function mixCheck(items) {
  const out = [], seen = new Set();
  const add = (bad, t, s) => { if (!seen.has(t)) { seen.add(t); out.push({ bad, t, s }); } };
  const u = [...new Map(items.map(i => [i.e.id, i])).values()];
  const nm = i => `UN ${i.e.un} (${i.e.c === '1' ? i.e.cl : 'klass ' + i.e.c})`;
  for (let a = 0; a < u.length; a++) for (let b = a + 1; b < u.length; b++) {
    let A = u[a], B = u[b], ka = mixKind(A.e), kb = mixKind(B.e);
    if (ka.x && kb.x) {
      const ga = ka.g, gb = kb.g; if (!ga || !gb) continue;
      if (!(MIXG[ga] || '').includes(gb)) { add(true, `${nm(A)} och ${nm(B)}: samhanteringsgrupp ${ga} och ${gb} får inte lastas i samma fordon eller container.`, 'ADR-S 7.5.2.2'); continue; }
      const pr = [ga, gb].sort().join('');
      if (pr === 'BD') add(false, `${nm(A)} och ${nm(B)}: grupp B och D bara om de är effektivt åtskilda (skilda utrymmen eller godkänt skyddssystem). Kopia av myndighetens godkännande med godsdeklarationen.`, 'ADR-S 7.5.2.2 a), 5.4.1.2.1 d)');
      if (ga === 'N' && gb === 'N' && A.e.un !== B.e.un) add(false, `${nm(A)} och ${nm(B)}: olika föremål 1.6N bara om provning visar att ingen extra risk finns. Annars räknas de som 1.1.`, 'ADR-S 7.5.2.2 b)');
      if ((ga === 'N') !== (gb === 'N') && 'CDE'.includes(ga === 'N' ? gb : ga)) add(false, `Grupp N tillsammans med C, D eller E: föremålen i grupp N räknas som grupp D.`, 'ADR-S 7.5.2.2 c)');
      if (ga === 'L' && A.e.un !== B.e.un) add(true, `${nm(A)} och ${nm(B)}: grupp L får bara lastas med ämnen av samma slag.`, 'ADR-S 7.5.2.2 d)');
      continue;
    }
    if (kb.x) { [A, B] = [B, A]; [ka, kb] = [kb, ka]; }
    if (ka.x) {
      if (['2990', '3072'].includes(B.e.un)) continue;
      if (ka.div === '1.4') {
        if (['4.1+1', '5.2+1'].includes(kb.p)) { add(true, `${nm(A)} och ${nm(B)}: klass 1.4 får inte lastas med etikett ${kb.p}.`, 'ADR-S 7.5.2.1'); continue; }
        if (ka.g === 'S' || (A.e.un === '0503' && B.e.un === '3268')) continue;
        add(true, `${nm(A)} och ${nm(B)}: klass 1.4 (inte grupp S) får inte lastas med etikett ${kb.p}.`, 'ADR-S 7.5.2.1 a)');
      } else if (ka.p === '1' && kb.p === '5.1' && NITRATES.includes(B.e.un) && /^BLANDSPRÄNGÄMNE/.test(A.e.sv || '') && A.e.un !== '0083') {
        add(false, `${nm(A)} med ${nm(B)}: tillåtet om nitratet räknas som blandsprängämne i klass 1 (storetiketter, separation, stuvning, högsta last).`, 'ADR-S 7.5.2.1 d)');
      } else add(true, `${nm(A)} och ${nm(B)}: klass 1 (etikett ${ka.p}) får inte lastas med etikett ${kb.p}.`, 'ADR-S 7.5.2.1');
      continue;
    }
    for (const [x, y, ok] of [[ka, kb, ['4.1+1']], [kb, ka, ['4.1+1']], [ka, kb, ['5.2', '5.2+1']], [kb, ka, ['5.2', '5.2+1']]])
      if (x.p === ok[ok.length - 1] && !ok.includes(y.p)) add(true, `${nm(A)} och ${nm(B)}: etikett ${x.p} får inte lastas med etikett ${y.p}.`, 'ADR-S 7.5.2.1');
  }
  if (u.some(i => mixKind(i.e).x && mixKind(i.e).div !== '1.4' && !['0161', '0499'].includes(i.e.un))) add(false, 'Gods i begränsad mängd (LQ) får inte lastas med denna klass 1-last.', 'ADR-S 7.5.2.4');
  return out;
}



// EX/II och EX/III (ADR-S 7.5.5.2.1, 7.5.5.2.2, V2)
const EXL = { II: { '1.1A': 6.25, '1.1': 1000, '1.2': 3000, '1.3': 5000, '1.4': 15000, '1.5': 5000, '1.6': 5000 }, III: { '1.1A': 18.75, '1.1': 16000, '1.2': 16000, '1.3': 16000, '1.4': 16000, '1.5': 16000, '1.6': 16000 } };
function exCheck(r) {
  const ex = r.items.filter(i => i.e.c === '1' && /^1\.[1-6]/.test(i.e.cl || ''));
  if (!ex.length) return null;
  const notS = ex.filter(i => !i.e.cl.endsWith('S'));
  const kg = clean(notS.reduce((a, i) => a + i.qty, 0));
  if (!notS.length) return { kg: 0, key: '1.4S', ii: Infinity, iii: Infinity, need: 'Bara 1.4S: ingen gräns för mängden.' };
  const c1 = class1Div(notS.map(i => i));
  const key = c1.div === '1.1' && notS.some(i => i.e.cl === '1.1A') ? '1.1A' : c1.div;
  const ii = EXL.II[key], iii = EXL.III[key];
  const need = kg <= ii ? 'EX/II eller EX/III räcker.' : kg <= iii ? 'EX/III krävs. EX/II räcker inte.' : 'För mycket för en transportenhet. Dela lasten.';
  return { kg, key, ii, iii, need, over: kg > iii, iiiOnly: kg > ii };
}
function exCard(r) {
  const x = exCheck(r); if (!x) return '';
  const f = v => v === Infinity ? 'obegränsat' : fmt(v) + ' kg';
  return `<div class="card"><b>Klass 1: fordon EX/II eller EX/III</b>
  <div>Nettovikt explosivämne (utan grupp S): <b>${fmt(x.kg)} kg</b>. Räknas som: <b>${esc(x.key)}</b></div>
  <table class="ex"><tr><th></th><th>Högst</th><th></th></tr>
  <tr><td>EX/II</td><td>${f(x.ii)}</td><td class="${x.kg > x.ii ? 'no' : 'ok'}">${x.kg > x.ii ? '✕' : '✓'}</td></tr>
  <tr><td>EX/III</td><td>${f(x.iii)}</td><td class="${x.kg > x.iii ? 'no' : 'ok'}">${x.kg > x.iii ? '✕' : '✓'}</td></tr></table>
  <div class="${x.over ? 'no' : ''}"><b>${esc(x.need)}</b></div>
  <div class="muted">EX/II + EX/III i samma ekipage: gränsen för EX/II gäller för hela ekipaget. Gäller gods med V2 i tabell A kolumn 16. Släp (inte påhängsvagn) som är EX/II eller EX/III får dras av annan bil.</div>
  <details class="sub"><summary>Hela tabellen</summary><table class="ex"><tr><th>Riskgrupp</th><th>EX/II</th><th>EX/III</th></tr>${Object.keys(EXL.II).map(k => `<tr${k === x.key ? ' class="on"' : ''}><td>${k}${k === '1.1' ? ' (ej A)' : k === '1.4' ? ' (ej S)' : ''}</td><td>${fmt(EXL.II[k])}</td><td>${fmt(EXL.III[k])}</td></tr>`).join('')}<tr><td>1.4S</td><td>obegränsat</td><td>obegränsat</td></tr></table></details>
  ${src('ADR-S 7.5.5.2.1, 7.5.5.2.2, 7.2.4 V2')}</div>`;
}

// ---------- Fordon och märkning (ADR-S 5.3.1, 5.3.2) ----------
const VEH = [['van', 'Skåpbil'], ['truck', 'Lastbil'], ['trailer', 'Lastbil + släp'], ['hook', 'Lastväxlare + container'], ['tankc', 'Tankcontainer (t.ex. FoBu)'], ['tank', 'Tankbil']];
function marking(r) {
  const v = S.veh, full = r.level === 'FULL', tankV = v === 'tank' || v === 'tankc', cont = v === 'hook' || v === 'tankc';
  const m = { v, full, txt: [], front: null, rear: null, side: [], plc: [], plcOn: [] };
  if (!r.items.length) return m;
  if (!full) { m.txt.push(['Inga orange skyltar och inga storetiketter. Bara etiketter på kolli.', 'ADR-S 1.1.3.6.2 (kap 5.3 gäller inte), SäkI 13 mom 44']); return m; }
  // Storetiketter
  const c1 = r.c1 && !(r.c1.div === '1.4' && r.c1.grp === 'S') ? [r.c1.div + r.c1.grp] : [];
  const other = [...new Set(r.items.filter(i => i.e.c !== '1').flatMap(i => labelsOf(i.e)))].filter(l => l !== '9A');
  m.plc = cont || tankV ? [...c1, ...other] : [...c1, ...other.filter(l => l[0] === '7')];
  // Orange skyltar
  const subst = [...new Map(r.items.map(i => [i.e.un, i.e])).values()];
  const one = subst.length === 1 && subst[0].hn;
  if (tankV) {
    if (one) { m.front = m.rear = [subst[0].hn, subst[0].un]; m.txt.push([`Ett ämne: orange skylt fram och bak med ${subst[0].hn} / ${subst[0].un}. Då behövs inga skyltar på tankens sidor.`, 'ADR-S 5.3.2.1.6']); }
    else { m.front = m.rear = []; m.side = subst.map(e => [e.hn || '?', e.un]); m.txt.push(['Orange skylt utan siffror fram och bak. Skylt med farlighetsnummer och UN-nummer på båda sidor av varje tank eller tankfack.', 'ADR-S 5.3.2.1.1, 5.3.2.1.2']); }
    if (subst.some(e => !e.hn)) m.txt.push(['Farlighetsnummer saknas för något ämne i appen. Kontrollera ADR-S tabell A kolumn 20.', 'ADR-S 3.2']);
  } else { m.front = m.rear = []; m.txt.push(['Orange skylt utan siffror fram och bak på ekipaget. Släpet bak, bilen fram.', 'ADR-S 5.3.2.1.1']); }
  if (v === 'trailer') m.txt.push(['Om släpet kopplas loss under transport: släpet ska ha orange skylt bak.', 'ADR-S 5.3.2.1.1']);
  if (m.plc.length) {
    if (cont) { m.plcOn = ['cont']; m.txt.push([`Storetiketter (${m.plc.join(', ')}) på ${v === 'tankc' ? 'tankcontainerns' : 'containerns'} båda långsidor och båda gavlar. Syns de inte utanför fordonet: samma storetiketter på fordonets långsidor och bak.`, 'ADR-S 5.3.1.2, 5.3.1.3']); }
    else if (v === 'tank') { m.plcOn = ['veh']; m.txt.push([`Storetiketter (${m.plc.join(', ')}) på båda långsidor och bak på tankfordonet.`, 'ADR-S 5.3.1.4']); }
    else { m.plcOn = ['veh']; m.txt.push([`Storetiketter (${m.plc.join(', ')}) på båda långsidor och bak på ${v === 'trailer' ? 'varje fordon som har sådan last (bil och/eller släp)' : 'fordonet'}.`, 'ADR-S 5.3.1.5']); }
    if (r.c1 && r.c1.mixed) m.txt.push([`Klass 1 med flera underklasser: bara storetikett ${c1[0] || ''}.`, 'ADR-S 5.3.1.1.2']);
  } else if (!cont && !tankV) m.txt.push(['Inga storetiketter krävs på fordon med bara kollin, utom klass 1 (inte 1.4S) och klass 7.', 'ADR-S 5.3.1.5']);
  if (v === 'tankc' && !one && m.side.length) m.txt.push(['Syns tankcontainerns sidoskyltar inte utanför fordonet: samma skyltar på fordonets långsidor (behövs inte om tanken är högst 3000 liter).', 'ADR-S 5.3.2.1.5']);
  if (v === 'hook') m.txt.push(['Är flaket ett växelflak (inte container)? Märk då som fordon med kollin.', 'ADR-S 5.3.1.2 Anm, 5.3.1.5']);
  m.txt.push(['Orange skylt: 40 × 30 cm, reflekterande, svart kant 15 mm. Storetikett: minst 25 × 25 cm.', 'ADR-S 5.3.2.2.1, 5.3.1.7']);
  return m;
}
const hexOf = l => (labColor(l)[0].match(/#[0-9a-f]{3,6}/i) || ['#fff'])[0];
function svgPlate(x, y, t) { const n = t && t.length; return `<g><rect x="${x}" y="${y}" width="34" height="${n ? 26 : 20}" fill="#f97316" stroke="#000" stroke-width="2"/>${n ? `<line x1="${x}" y1="${y + 13}" x2="${x + 34}" y2="${y + 13}" stroke="#000" stroke-width="1.5"/><text x="${x + 17}" y="${y + 10}" font-size="9" font-weight="700" text-anchor="middle">${esc(t[0])}</text><text x="${x + 17}" y="${y + 23}" font-size="9" font-weight="700" text-anchor="middle">${esc(t[1])}</text>` : ''}</g>`; }
function svgPlc(x, y, l, s = 13) { return `<g><rect x="${x - s}" y="${y - s}" width="${2 * s}" height="${2 * s}" transform="rotate(45 ${x} ${y})" fill="${hexOf(l)}" stroke="#000" stroke-width="1.5"/><text x="${x}" y="${y + 3}" font-size="8" font-weight="800" text-anchor="middle" fill="${hexOf(l) === '#2563eb' ? '#fff' : '#000'}">${esc(l)}</text></g>`; }
function vehSvg(m) {
  const v = m.v, W = v === 'trailer' ? 420 : 360, G = 128;
  const wheel = x => `<circle cx="${x}" cy="${G}" r="11" fill="#222" stroke="#888" stroke-width="2"/>`;
  const cab = (x, w = 60) => `<path d="M${x} ${G - 6}V${G - 70}h${w - 20}l20 28V${G - 6}z" fill="#556" stroke="#aaa"/><rect x="${x + w - 26}" y="${G - 64}" width="14" height="18" fill="#9ab"/>`;
  const box = (x, w, h, f = '#445') => `<rect x="${x}" y="${G - 8 - h}" width="${w}" height="${h}" fill="${f}" stroke="#aaa"/>`;
  let g = '', plcPos = [], sidePos = [], front = W - 4, rear = 6;
  if (v === 'van') { g += `<path d="M10 ${G - 6}V${G - 78}h250l40 40h36V${G - 6}z" fill="#556" stroke="#aaa"/>` + wheel(60) + wheel(270); plcPos = [[140, G - 45]]; front = 336; }
  else if (v === 'truck' || v === 'hook') { g += box(10, 250, v === 'hook' ? 78 : 70, v === 'hook' ? '#5a4a3a' : '#445') + `<rect x="8" y="${G - 10}" width="262" height="6" fill="#333"/>` + cab(270) + wheel(50) + wheel(90) + wheel(300); plcPos = [[135, G - 48]]; front = 330; }
  else if (v === 'trailer') { g += box(170, 170, 70) + cab(340) + wheel(200) + wheel(370) + box(6, 140, 70) + `<line x1="146" y1="${G - 14}" x2="170" y2="${G - 14}" stroke="#aaa" stroke-width="3"/>` + wheel(40) + wheel(115); plcPos = [[255, G - 48], [76, G - 48]]; front = 400; }
  else if (v === 'tankc') { g += `<rect x="8" y="${G - 10}" width="262" height="6" fill="#333"/><rect x="12" y="${G - 84}" width="244" height="74" fill="none" stroke="#aaa" stroke-width="3"/><rect x="18" y="${G - 78}" width="232" height="62" rx="30" fill="#ccc" stroke="#888"/>` + cab(270) + wheel(50) + wheel(90) + wheel(300); plcPos = [[95, G - 47]]; sidePos = [[170, G - 60]]; front = 330; }
  else if (v === 'tank') { g += `<rect x="10" y="${G - 80}" width="252" height="70" rx="34" fill="#ccc" stroke="#888"/><rect x="8" y="${G - 10}" width="262" height="6" fill="#333"/>` + cab(270) + wheel(50) + wheel(90) + wheel(300); plcPos = [[95, G - 45]]; sidePos = [[170, G - 58]]; front = 330; }
  let mk = '';
  if (m.full && m.front) mk += svgPlate(front - 30, G - 30, m.front.length ? m.front : null) + svgPlate(rear, G - 32, m.rear.length ? m.rear : null);
  if (m.plc.length) plcPos.forEach(([x, y]) => m.plc.slice(0, 3).forEach((l, k) => { mk += svgPlc(x + k * 34 - (m.plc.length > 1 ? 17 : 0), y, l); }));
  if (m.side.length) sidePos.forEach(([x, y]) => m.side.slice(0, 2).forEach((t, k) => { mk += svgPlate(x + k * 40, y, t); }));
  const view = `<svg viewBox="0 0 ${W} 150" width="100%" style="max-width:${W * 1.6}px" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="150" fill="#1a1a1a"/><line x1="0" y1="${G + 11}" x2="${W}" y2="${G + 11}" stroke="#555"/>${g}${mk}<text x="${W - 6}" y="14" fill="#aaa" font-size="10" text-anchor="end">Fram →</text></svg>`;
  // Bakifrån
  const bw = 160, bx = 30;
  let back = `<svg viewBox="0 0 220 150" width="100%" style="max-width:300px" xmlns="http://www.w3.org/2000/svg"><rect width="220" height="150" fill="#1a1a1a"/><text x="6" y="14" fill="#aaa" font-size="10">Bakifrån</text>`;
  back += (v === 'tank' || v === 'tankc') ? `<ellipse cx="110" cy="70" rx="70" ry="44" fill="#ccc" stroke="#888"/>` : `<rect x="${bx}" y="24" width="${bw}" height="100" fill="${v === 'hook' ? '#5a4a3a' : '#445'}" stroke="#aaa"/>`;
  back += `<circle cx="50" cy="${G + 2}" r="10" fill="#222"/><circle cx="170" cy="${G + 2}" r="10" fill="#222"/>`;
  if (m.full && m.rear) back += svgPlate(93, 108, m.rear.length ? m.rear : null);
  if (m.plc.length) m.plc.slice(0, 3).forEach((l, k) => { back += svgPlc(110 + (k - (Math.min(3, m.plc.length) - 1) / 2) * 36, 62, l, 14); });
  back += '</svg>';
  return `<div class="veh">${view}</div><div class="veh">${back}</div>`;
}

// ---------- Etiketter ----------
const LABC = { '1': ['#f97316', '#000'], '2.1': ['#dc2626', '#000'], '2.2': ['#16a34a', '#000'], '2.3': ['#fff', '#000'], '3': ['#dc2626', '#000'], '4.1': ['repeating-linear-gradient(90deg,#dc2626 0 6px,#fff 6px 12px)', '#000'], '4.2': ['linear-gradient(#fff 50%,#dc2626 50%)', '#000'], '4.3': ['#2563eb', '#fff'], '5.1': ['#facc15', '#000'], '5.2': ['linear-gradient(#dc2626 50%,#facc15 50%)', '#000'], '6.1': ['#fff', '#000'], '6.2': ['#fff', '#000'], '7': ['linear-gradient(#facc15 50%,#fff 50%)', '#000'], '8': ['linear-gradient(#fff 50%,#000 50%)', '#000'], '9': ['repeating-linear-gradient(90deg,#000 0 4px,#fff 4px 8px)', '#000'] };
function labColor(l) { return LABC[l] || LABC[l[0] === '1' ? '1' : l.split(/[A-Z]/)[0]] || LABC[l[0]] || ['#fff', '#000']; }
const labHtml = l => { const [bg, fg] = labColor(l); return `<span class="lab" style="background:${bg}"><span style="color:${fg};background:${bg.startsWith('#') ? 'none' : '#fff'};padding:0 2px">${esc(l)}</span></span>`; };
function labelMeaning(c) {
  if (c[0] === '1') return 'Explosiva ämnen och föremål (t.ex. ammunition).';
  return { '2.1': 'Brandfarlig gas.', '2.2': 'Icke brandfarlig, icke giftig gas.', '2.3': 'Giftig gas.', '3': 'Brandfarlig vätska (t.ex. bensin, diesel).', '4.1': 'Brandfarligt fast ämne.', '4.2': 'Självantändande ämne.', '4.3': 'Ger brandfarlig gas med vatten.', '5.1': 'Oxiderande ämne.', '5.2': 'Organisk peroxid.', '8': 'Frätande ämne (t.ex. batterisyra).' }[c]
    || (c.startsWith('6.1') ? 'Giftigt ämne.' : c.startsWith('6.2') ? 'Smittförande ämne.' : c[0] === '7' ? 'Radioaktivt material.' : c[0] === '9' ? 'Övriga farliga ämnen (t.ex. litiumbatterier).' : '');
}

// ---------- Böcker (länkar till officiella källor) ----------
const BOOKS = [
  ['SäkI Tp farligt gods 13', 'R Tp FG 2013, Försvarsmakten, M7739-351110', 'https://www.forsvarsmakten.se/globalassets/02-om-forsvarsmakten/myndighetsinformation/dokument/reglementen/r-tp-fg-2013.pdf'],
  ['H SÄK Vapen och Ammunition', 'Försvarsmakten, 2007 utg 2 (arkivkopia)', 'https://web.archive.org/web/2020id_/https://www.forsvarsmakten.se/siteassets/2-om-forsvarsmakten/dokument/handbocker/h-sak-vapam-2007.pdf'],
  ['IFTEX del 1', 'Försvarsmakten, 2011', 'https://www.forsvarsmakten.se/globalassets/02-om-forsvarsmakten/myndighetsinformation/dokument/handbocker/h-iftex-del-1-2011.pdf'],
  ['ADR-S 2027 (MCFFS 2026:15)', 'Myndigheten för civilt försvars föreskrifter om transport av farligt gods på väg och i terräng. Gäller från 2027-01-01.', 'https://www.mcf.se/sv/regler/gallande-regler/mcffs-202615/'],
  ['SFS 2006:311', 'Förordning om transport av farligt gods, Riksdagen', 'https://www.riksdagen.se/sv/dokument-och-lagar/dokument/svensk-forfattningssamling/forordning-2006311-om-transport-av-farligt-gods_sfs-2006-311/'],
];

// ---------- Vyer ----------
const src = s => `<div class="src">Källa: ${esc(s)}</div>`;
function adrHit(e, act) {
  return `<button class="hit" data-act="${act}" data-id="${esc(e.id)}"><b>UN ${esc(e.un)} · ${esc(nameOf(e))}</b><br><span class="muted">${esc(variant(e))} · Kat ${catOf(e) >= 0 ? catOf(e) : '–'}${e.tun ? ' · Tunnel ' + esc(e.tun) : ''} · Etikett ${esc(e.lab || '–')}</span></button>`;
}
function ownHit(a, i) {
  return `<button class="hit" data-act="addown" data-i="${i}"><b>${esc(a.fben)}</b><br><span class="muted">${esc(a.fbet)} · UN ${esc(a.un)} · ${esc(a.cl)}${a.kg ? ' · ' + fmt(a.kg) + ' kg/st' : ''}</span></button>`;
}

// Nödläge: korta åtgärder med källa.
const NOD = [
  ['🆘', 'Larma 112', [
    ['Ring 112', 'Säg: var du är, vad som har hänt, UN-nummer och farlighetsnummer (orange skylt eller etikett), antal skadade.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Ha papper klara', 'Ha transportdokument och godsdeklaration klara för räddningstjänsten.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Militär last', 'Larma också egen chef enligt order. Ammunition: begär ammunitionsröjning.', 'SäkI 13, H SÄK VapAm']]],
  ['💥', 'Olycka', [
    ['Gör så här', '1. Bromsa, stäng av motorn, bryt batteriet. 2. Ingen rökning, inga gnistor, ingen el-utrustning. 3. Larma 112. 4. Ta på varselväst, sätt ut varningsanordningar. 5. Gå bort från platsen. Be andra gå bort. Följ räddningstjänsten.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Ammunition', 'Rör inte skadad ammunition. Spärra av. Kontakta ammunitionsröjning.', 'H SÄK VapAm']]],
  ['💧', 'Läckage', [
    ['Skydda dig', 'Gå inte i spill. Rör det inte. Andas inte in ånga, rök eller damm. Stå med vinden i ryggen (uppvind).', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Hindra spridning', 'Om det är säkert: använd utrustning på fordonet. Stoppa spill från brunnar, diken och vatten.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Smutsiga kläder', 'Ta av förorenade kläder och skyddsutrustning. Lägg dem åt sidan säkert.', 'ADR-S 5.4.3 (skriftliga instruktioner)']]],
  ['🔥', 'Brand', [
    ['Liten brand', 'Om det är säkert: släck liten brand i däck, bromsar eller motorrum med brandsläckaren.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Brand i lasten', 'Släck inte brand i lastutrymmet. Gå bort från platsen. Larma 112.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Klass 1', 'Brand nära explosiva varor: risk för explosion. Utrym långt bort. Ta skydd.', 'ADR-S 5.4.3, H SÄK VapAm']]],
  ['🌊', 'Vattenskydd', [
    ['Vad är det?', 'Område som skyddar dricksvatten. Kommun eller länsstyrelse kan ha egna regler för farligt gods där, t.ex. förbud eller anmälan.', 'Miljöbalken 7 kap 21–22 §'],
    ['Före resan', 'Kontrollera vägen. Kontrollera lokala föreskrifter hos kommunen eller länsstyrelsen.', 'Miljöbalken 7 kap 22 §'],
    ['Vid läckage', 'Larma 112 direkt. Säg att det är ett vattenskyddsområde. Stoppa spill från brunnar och diken om det är säkert.', 'ADR-S 5.4.3 (skriftliga instruktioner)']]],
  ['🚇', 'Tunnel, skyltar', [
    ['C9 + T23', 'Förbud för fordon med farligt gods (orange skylt). Tavla T23 visar tunnelkategori B, C, D eller E.', 'Vägmärkesförordningen (2007:90)'],
    ['Tunnelkod', 'Tabell A kolumn 15 visar tunnelkod för ämnet, t.ex. (D/E). Lasten får inte köra i tunnel med förbjuden kategori.', 'ADR-S 8.6, tabell A'],
    ['D12 och F32', 'D12: påbjuden körriktning för fordon med farligt gods. F32: rekommenderad väg för farligt gods.', 'Vägmärkesförordningen (2007:90)']]],
];

function viewSearch() {
  const q = S.q;
  let h = `<h1>FM-ADR<span class="sp"></span><span class="tb">v${VERSION} · Testbuild</span><button class="small" data-act="upd">Uppdatera</button></h1><p class="muted">Sök på UN-nummer, namn, M-nr eller fråga (t.ex. "brandsläckare", "diesel", "orange skylt").</p>
  <input type="search" id="q" aria-label="Sök" placeholder="Sök…" value="${esc(q)}" autocomplete="off">`;
  if (!q.trim()) {
    h += `<div class="card"><b>Vid nödläge</b><div class="nod">${NOD.map((n, i) => `<button data-act="nod" data-i="${i}">${n[0]} ${n[1]}</button>`).join('')}</div></div>
    <details><summary>💡 Tips</summary><div>
    <div class="para"><b>Du kan använda FM-ADR utan internet.</b>Gör så här en gång, med internet:</div>
    <div class="para"><b>iPhone (Safari)</b>1. Öppna sidan i Safari.<br>2. Tryck på Dela (fyrkant med pil upp).<br>3. Tryck på "Lägg till på hemskärmen".<br>4. Tryck på "Lägg till".</div>
    <div class="para"><b>Android (Chrome)</b>1. Öppna sidan i Chrome.<br>2. Tryck på menyn (tre punkter).<br>3. Tryck på "Installera app" eller "Lägg till på startskärmen".</div>
    <div class="para"><b>Starta sedan från ikonen</b>Appen fungerar nu utan internet. Data finns i telefonen.</div>
    <div class="para"><b>OBS</b>• Öppna appen en gång med internet först. Annars finns inga data i telefonen.<br>• Nya versioner kommer bara när du har internet. Öppna appen med internet ibland.<br>• Om du tömmer webbläsarens data, tas appens data bort. Din last och egna lista tas också bort.<br>• Länkar under Böcker kräver internet.</div>
    </div></details>` + apkBox() + infoBody();
  } else {
    const info = searchInfo(q), ow = searchOwn(q, 10), adr = searchAdr(q, 15);
    if (info.length) h += `<h2>Svar från inbyggd text</h2>` + info.map(({ s, p }) => `<div class="card"><b>${esc(p.t)}</b><div>${esc(p.x)}</div>${src(p.s)}<div class="src">${esc(s.title)}</div></div>`).join('');
    if (ow.length) h += `<h2>Egen lista</h2>` + ow.map(a => ownHit(a, a.i)).join('');
    if (adr.length) h += `<h2>Tabell A</h2>` + adr.map(e => adrHit(e, 'add')).join('') + src(DB.edition);
    if (!info.length && !ow.length && !adr.length) h += `<div class="card">Ingen träff. Prova ett annat ord eller UN-nummer.</div>`;
  }
  if (expired()) h = `<div class="card"><b class="no">${esc(DB.rules)} gäller inte längre (slut ${esc(DB.validTo)}). Använd inte poäng och data i appen.</b></div>` + h;
  return h;
}

// Android-appen (APK) ligger i mappen apk/. apk.json säger vilken fil som gäller. Sparas inte för offline.
let APK = null;
async function loadApk() {
  APK = await fetch('apk/apk.json').then(r => r.ok ? r.json() : null).catch(() => null);
  const el = $('#apk'); if (el) el.innerHTML = apkLink();
}
function apkLink() {
  return APK ? `<a class="hit btn" href="apk/${esc(APK.file)}" download style="text-decoration:none"><b>Ladda ner APK</b><br><span class="muted">${esc(APK.file)} · ${Math.round(APK.bytes / 1e6)} MB</span></a>` : '<p class="muted">Kräver internet. Öppna sidan igen med internet.</p>';
}
function apkBox() {
  return `<details class="grp"><summary>🤖 Android-app (APK)</summary><div><div id="apk">${apkLink()}</div>
    <div class="para"><b>Installera</b>1. Tryck på "Ladda ner APK".<br>2. Öppna filen när den är klar.<br>3. Om telefonen frågar: tillåt installation från webbläsaren.<br>4. Tryck på "Installera".</div>
    <div class="para"><b>OBS</b>• Bara för Android 8 eller senare. iPhone: använd webbappen, se Tips.<br>• Testversion. Webben är huvudversionen och får nya funktioner först.<br>• Om installationen stoppas: ta bort en äldre FM-ADR-app först. Då försvinner mallar och listor i den.<br>• Appen uppdateras inte själv. Ladda ner den nya filen här.</div></div></details>`;
}

function infoBody() {
  return `<details class="grp"><summary>📘 ADR-info</summary><div>` + INFO.map(s => `<details><summary>${esc(s.title)}</summary><div>${s.paras.map(p => `<div class="para"><b>${esc(p.t)}</b>${esc(p.x)}${src(p.s)}</div>`).join('')}</div></details>`).join('') + `</div></details>`
    + `<details class="grp"><summary>📚 Böcker</summary><div><p class="muted">Officiella källor. Öppnas på internet.</p>` + BOOKS.map(b => `<a class="hit btn" href="${b[2]}" target="_blank" rel="noopener" style="text-decoration:none"><b>${esc(b[0])}</b><br><span class="muted">${esc(b[1])}</span></a>`).join('') + `</div></details>`
    + `<h2>Om</h2><div class="card muted">FM-ADR webb v${VERSION}. ${esc(DB.edition)}<br><b class="${expired() ? 'no' : ''}">${esc(expired() ? `${DB.rules} gäller inte längre. Använd inte poäng och data i appen.` : `${DB.rules}${DB.validTo ? ` får användas till och med ${DB.validTo}` : ''}. ${DB.validNote || ''}`)}</b><br><br>Appen är ett hjälpmedel. SäkI Tp farligt gods och beslut av chef/säkerhetsrådgivare gäller alltid först.<br><br><button class="small" data-act="light">Ljust / mörkt läge</button> <button class="small" data-act="upd">Uppdatera appen</button></div><p class="src" style="text-align:center;margin:16px 0">Skapad av Johan Rosenhed</p>`;
}

function seg(name, opts, cur) { return `<div class="seg">${opts.map(([v, t]) => `<button data-act="${name}" data-v="${v}" class="${v === cur ? 'on' : ''}">${t}</button>`).join('')}</div>`; }

const stepNav = (back, next) => `<div class="stepnav">${back ? `<button data-act="${back[0]}" ${back[2] || ''}>‹ Bakåt<small>${back[1]}</small></button>` : '<span></span>'}${next ? `<button data-act="${next[0]}" ${next[2] || ''}>Nästa ›<small>${next[1]}</small></button>` : '<span></span>'}</div>`;
function viewRakna() {
  const r = calc();
  const pct = Math.min(100, r.points / 10);
  let h = `<h1>Räkna<span class="sp"></span><button class="small" data-act="tpl">Mallar</button></h1>`;
  const LV = { SPECIAL: 'Speciell', VALUE: S.mode === 'MIL' ? 'Värdeberäknad' : '1.1.3.6', FULL: 'ADR fullt' };
  h += `<div class="ctl"><div class="seg sm"><button data-act="mode" data-v="MIL" class="${S.mode === 'MIL' ? 'on' : ''}">Militär</button><button data-act="mode" data-v="CIV" class="${S.mode === 'CIV' ? 'on' : ''}">Civil</button></div>
  <button class="dd" data-act="lvlsheet"><span class="muted">Nivå:</span> <b>${LV[r.level]}</b><span class="sp"></span>▾</button>
  <div class="row2"><button data-act="tgltank" class="${S.tank ? 'on' : ''}">${S.tank ? '☑' : '☐'} Tank</button><button data-act="tglheavy" class="${S.heavy ? 'on' : ''}">${S.heavy ? '☑' : '☐'} Fordon &gt;7,5 t</button></div></div>`;
  h += `<div class="card res"><div class="row"><b class="grow">${esc(r.name)}</b><b class="${r.over ? 'no' : 'ok'}">${r.level === 'FULL' ? fmt(r.points) : fmt(r.points) + ' / 1000'}</b></div>
  ${r.level !== 'FULL' ? `<div class="bar"><div style="width:${pct}%;background:${r.over ? 'var(--no)' : 'var(--ok)'}"></div></div>` : ''}
  <div class="src${r.over ? ' no' : ''}">${esc(r.reason)} · Källa: ${esc(r.src)}</div></div>`;
  h += `<h2>Last${S.tpl ? ' – mall: ' + esc(S.tpl) : ''}</h2>`;
  if (!r.items.length) h += `<div class="card muted">Ingen last. Sök och lägg till artikel nedan.</div>`;
  h += r.items.map(i => {
    const idx = i.idx, e = i.e;
    const pc = i.kgpc > 0;
    return `<div class="card item"><div class="row"><div class="grow"><b>${esc(i.name || nameOf(e))}</b><div class="muted">UN ${esc(e.un)} · ${esc(variant(e))} · Kat ${catOf(e) >= 0 ? catOf(e) : '–'} × ${facOf(e)}</div></div><button class="small" data-act="del" data-i="${idx}" aria-label="Ta bort">✕</button></div>
    ${pc ? `<div class="qty"><button data-act="pcs" data-i="${idx}" data-d="-1">−</button><input type="number" inputmode="decimal" step="any" aria-label="Antal stycken" data-act="setpcs" data-i="${idx}" value="${i.pcs > 0 ? dec(i.pcs) : ''}"><button data-act="pcs" data-i="${idx}" data-d="1">+</button><span class="muted">st × ${fmt(i.kgpc)} kg</span></div>` : ''}
    <div class="qty"><button data-act="qty" data-i="${idx}" data-d="-1">−</button><input type="number" inputmode="decimal" step="any" placeholder="Skriv" aria-label="Mängd" data-act="setqty" data-i="${idx}" value="${i.qty > 0 ? dec(i.qty) : ''}"><button data-act="qty" data-i="${idx}" data-d="1">+</button><span class="muted" style="min-width:90px">${esc(unitFor(e))}</span></div>
    <div class="src">${i.qty > 0 ? `Poäng: ${fmt(i.qty)} × ${facOf(e)} = <b>${fmt(ptsOf(i))}</b>` : '<b class="no">Mängd saknas. Skriv mängden.</b>'}</div></div>`;
  }).join('');
  h += `<h2>Lägg till artikel</h2><input type="search" id="addq" aria-label="Sök artikel" placeholder="UN-nr, namn eller M-nr…" value="${esc(S.addQ)}" autocomplete="off"><div id="addres">${addResults()}</div>`;
  h += `<h2>Egen lista (materiel)</h2><div class="card"><div>${AMKAT.length ? `<b>${AMKAT.length} artiklar</b> från AMKAT (FMV) finns inbyggda. ` : ''}${store.get('own', []).length ? `<b>${store.get('own', []).length} egna artiklar</b> i telefonen.` : 'Ingen egen lista.'}</div>
  <div class="muted">Importera CSV (fbet;fben;un;klassificering;kg_per_st). Filen stannar i telefonen. Den skickas inte till internet.</div>
  <div class="row" style="margin-top:8px"><label class="btn grow" style="display:flex;align-items:center;justify-content:center">Importera fil<input type="file" id="csv" accept=".csv,.txt,text/csv,text/plain" hidden></label>${store.get('own', []).length ? '<button data-act="clearown">Ta bort</button>' : ''}</div></div>`;
  if (S.items.length) h += `<button class="big" data-act="clear">Töm lasten</button>`;
  h += exCard(r);
  if (r.warn.length) h += `<div class="card"><b class="no">Varningar</b>${r.warn.map(w => `<div>• ${esc(w.t)}</div>${src(w.s)}`).join('')}</div>`;
  return h;
}
function addResults() {
  const q = S.addQ;
  if (!q.trim()) return '';
  const ow = searchOwn(q, 15);
  return ow.map(a => ownHit(a, a.i)).join('') + searchAdr(q, 15).map(e => adrHit(e, 'add')).join('');
}

function viewSummary() {
  const r = calc();
  let h = `<h1>Sammanfattning<span class="sp"></span><button class="small" data-act="tpl">Mallar</button></h1>`;
  h += `<div class="card"><div class="row"><div class="grow">${r.items.length} artiklar · ${esc(r.name)}<br><span class="muted">Regler: ${S.mode === 'MIL' ? 'Militär (SäkI 13)' : 'Civil (ADR-S)'}</span></div><b class="${r.over ? 'no' : 'ok'}" style="font-size:20px">${r.level === 'FULL' ? fmt(r.points) : fmt(r.points) + ' / 1000'}</b><button class="info-btn" data-act="explain">i</button></div></div>`;
  h += `<button class="big" data-act="dg" ${r.items.length ? '' : 'disabled'}>📄 Godsdeklaration (svenska / English) – PDF</button>`;
  if (!r.items.length) h += `<div class="card muted">Ingen last än. Gå till Räkna och lägg till artiklar, eller ladda en mall.</div>`;
  const mk = marking(r);
  h += `<h2>Fordonet och märkning</h2><div class="seg wrap">${VEH.map(([v, t]) => `<button data-act="veh" data-v="${v}" class="${v === S.veh ? 'on' : ''}">${t}</button>`).join('')}</div>`;
  if (r.items.length) h += `<div class="card">${vehSvg(mk)}${mk.txt.map(([t, s]) => `<div class="para">${esc(t)}${src(s)}</div>`).join('')}
  <div style="margin-top:6px">Etiketter på kolli:</div>${r.labels.map(l => `<div class="row">${labHtml(l)}<span>${esc(l)} – ${esc(labelMeaning(l))}</span></div>`).join('') || '<div class="muted">–</div>'}${src('ADR-S 5.2.2')}</div>`;
  h += exCard(r);
  if (r.warn.length) h += `<div class="card"><b class="no">Varningar</b>${r.warn.map(w => `<div>• ${esc(w.t)}</div>${src(w.s)}`).join('')}</div>`;
  h += `<h2>Lastlista</h2><div class="card">${r.items.map(i => `<div class="para">UN ${esc(i.e.un)} ${esc(i.name || nameOf(i.e))}<br><span class="muted">${esc(i.e.lab ? 'Etikett ' + i.e.lab : '')} · ${esc(variant(i.e))} · ${i.pcs ? fmt(i.pcs) + ' st · ' : ''}${fmt(i.qty)} ${esc(unitFor(i.e))} · ${fmt(ptsOf(i))} p</span></div>`).join('') || '<span class="muted">–</span>'}
  <div style="margin-top:8px"><b>Totalt: ${fmt(r.points)}</b></div></div>`;
  h += `<h2>Gör på fordonet</h2>` + r.req.map((q, n) => `<div class="card row"><b style="min-width:26px">${n + 1}</b><div class="grow">${esc(q.t)}${src(q.s)}</div></div>`).join('');
  h += `<button class="big" data-act="print" ${r.items.length ? '' : 'disabled'}>Spara sammanfattning som PDF</button>`;
  if (inApp()) h += `<div class="card no">Du har öppnat sidan i en app (t.ex. Instagram). Där fungerar inte alltid PDF och offline. Tryck på ⋮ och välj "Öppna i Chrome" / "Öppna i webbläsare".</div>`;
  h += `<p class="muted">Appen är ett hjälpmedel. SäkI Tp farligt gods och beslut av chef/säkerhetsrådgivare gäller alltid först.</p>`;
  return h;
}


// ---------- Godsdeklaration (ADR-S 5.4.1) + PDF ----------
const T = {
  sv: { page: 'Sida', carrier: 'Transportör / förband', c_un: 'UN-nr', c_name: 'Officiell transportbenämning', c_lab: 'Etikett / klass.kod', c_pg: 'FG', c_tun: 'Tunnel-kod', c_pk: 'Antal och typ av kollin', c_qty: 'Mängd', c_cat: 'T-kat', nexs: 'netto expl.', totals: 'Summor', other: 'Övriga uppgifter', recv: 'Mottaget av förare (namn, underskrift)', place: 'Ort', title: 'GODSDEKLARATION', sub: 'Transportdokument för farligt gods (ADR-S 5.4.1)', from: 'Avsändare', to: 'Mottagare', date: 'Datum', veh: 'Fordon / reg.nr', goods: 'Farligt gods', pk: 'Antal kollin', qty: 'Mängd', nex: 'Nettovikt explosivämne', tot1: 'Total nettovikt explosivämne, klass 1', lvl: 'Transport enligt', cat: 'Transportkategori', val: 'Beräknat värde', sign: 'Avsändarens namn och underskrift', foot: 'Skapad med FM-ADR webb v', chk: 'Kontrollera alla uppgifter före transport.', nolang: '' },
  en: { page: 'Page', carrier: 'Carrier / unit', c_un: 'UN No.', c_name: 'Proper shipping name', c_lab: 'Label / class. code', c_pg: 'PG', c_tun: 'Tunnel code', c_pk: 'Number and type of packages', c_qty: 'Quantity', c_cat: 'T-cat', nexs: 'net expl.', totals: 'Totals', other: 'Other information', recv: 'Received by driver (name, signature)', place: 'Place', title: 'TRANSPORT DOCUMENT', sub: 'Dangerous goods (ADR 5.4.1)', from: 'Consignor', to: 'Consignee', date: 'Date', veh: 'Vehicle / reg. no.', goods: 'Dangerous goods', pk: 'Number of packages', qty: 'Quantity', nex: 'Net explosive mass', tot1: 'Total net explosive mass, Class 1', lvl: 'Carriage under', cat: 'Transport category', val: 'Calculated value', sign: "Consignor's name and signature", foot: 'Created with FM-ADR web v', chk: 'Check all data before carriage.', nolang: 'Name in Swedish: English name not yet in the app.' },
};
const LVL_EN = { 'Speciell tillämpning': 'Special application (SäkI Tp FG 13)', 'Värdeberäknad mängd': 'Calculated quantity, max 1000 (SäkI Tp FG 13 / ADR 1.1.3.6)', 'Undantag 1.1.3.6': 'Exemption ADR 1.1.3.6', 'ADR fullt ut': 'Full ADR' };
function dgLine(e, lang) {
  const l = labelsOf(e), en = lang === 'en' && DB.en && DB.en[e.id];
  const nm = en || e.sv;
  let c;
  if (e.c === '1') { const sub = l.filter(x => !['1', '1.4', '1.5', '1.6'].includes(x)); c = e.cl + (sub.length ? ' (' + sub.join(', ') + ')' : ''); }
  else c = l.length ? l[0] + (l.length > 1 ? ' (' + l.slice(1).join(', ') + ')' : '') : e.c;
  return `UN ${e.un} ${nm}, ${c}${e.pg && /^I{1,3}$/.test(e.pg) ? ', ' + (lang === 'en' ? 'PG ' : 'FG ') + e.pg : ''}${e.tun ? ', (' + e.tun + ')' : ', (-)'}`;
}
function dgDoc(lang) {
  const r = calc(), t = T[lang], d = store.get('dg', {}), out = [];
  const L = (x, o = {}) => out.push({ t: x, ...o });
  L(t.title, { size: 18, bold: true }); L(t.sub, { size: 10 }); L('');
  L(`${t.from}: ${d.from || '…'}`, { bold: true }); L(`${t.to}: ${d.to || '…'}`, { bold: true });
  L(`${t.date}: ${today()}     ${t.veh}: ${d.veh || '…'}`); L('');
  L(t.goods, { size: 13, bold: true });
  r.items.forEach((i, n) => {
    L(`${n + 1}. ${dgLine(i.e, lang)}`, { bold: true });
    const pk = i.pk ? `${t.pk}: ${fmt(i.pk)} ${i.pkd || ''}` : '';
    const q = i.e.c === '1' ? `${t.nex}: ${fmt(i.qty)} kg` : `${t.qty}: ${fmt(i.qty)} ${i.e.c === '3' ? 'l' : 'kg / l'}`;
    L(`    ${[pk, q].filter(Boolean).join('   ·   ')}${i.name && i.name !== nameOf(i.e) ? '   ·   ' + i.name : ''}`);
  });
  const ex = r.items.filter(i => i.e.c === '1');
  if (ex.length) { L(''); [...new Set(ex.map(i => i.e.un))].forEach(un => L(`${t.nex} UN ${un}: ${fmt(ex.filter(i => i.e.un === un).reduce((a, i) => clean(a + i.qty), 0))} kg`)); L(`${t.tot1}: ${fmt(ex.reduce((a, i) => clean(a + i.qty), 0))} kg`, { bold: true }); }
  L('');
  L(`${t.lvl}: ${lang === 'en' ? LVL_EN[r.name] || r.name : r.name + (S.mode === 'MIL' && r.level !== 'FULL' ? ' (SäkI Tp FG 13)' : '')}`, { bold: true });
  if (r.level !== 'FULL') {
    catSums(r.items).forEach(([c, f, q]) => L(`${t.cat} ${c}: ${fmt(q)} × ${f} = ${fmt(clean(q * f))}`));
    L(`${t.val}: ${fmt(r.points)}`, { bold: true });
  }
  if (lang === 'en' && !(DB.en && r.items.every(i => DB.en[i.e.id]))) { L(''); L(t.nolang, { size: 9 }); }
  L(''); L(''); L(`${t.sign}: ______________________________`); L('');
  L(`${t.foot}${VERSION}. ${t.chk}`, { size: 8 });
  return out;
}
const PDFENC = s => String(s).replace(/[^\x20-\xff]/g, c => ({ '•': '\x95', '–': '\x96', '—': '\x97', '…': '\x85', '’': '\x92', '·': '\xb7', '×': '\xd7', '≤': '<=' }[c] || '?')).replace(/([\\()])/g, '\\$1');
// pages: [[op]], op = {t,x,y,size,bold} | {r:[x,y,w,h], fill} | {l:[x1,y1,x2,y2], w}
function pdfWrite(pages) {
  const W = 595, H = 842, objs = [], add = o => { objs.push(o); return objs.length; };
  const fR = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fB = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const pagesId = add(null), kids = [];
  pages.forEach(pg => {
    const c = pg.map(o => o.r ? `${o.fill ? o.fill + ' rg ' : ''}0.7 w ${o.r.map(v => v.toFixed(1)).join(' ')} re ${o.fill ? 'B' : 'S'} 0 g`
      : o.l ? `${o.w || 0.7} w ${o.l[0].toFixed(1)} ${o.l[1].toFixed(1)} m ${o.l[2].toFixed(1)} ${o.l[3].toFixed(1)} l S`
      : `BT /${o.bold ? 'F2' : 'F1'} ${o.size || 10} Tf 1 0 0 1 ${o.x.toFixed(1)} ${o.y.toFixed(1)} Tm (${PDFENC(o.t)}) Tj ET`).join('\n');
    const cs = add(`<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${fR} 0 R /F2 ${fB} 0 R >> >> /Contents ${cs} 0 R >>`));
  });
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map(k => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`;
  const cat = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  let out = '%PDF-1.4\n'; const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${x}\n%%EOF`;
  return Uint8Array.from(out, c => c.charCodeAt(0) & 255);
}
const tw = (s, size, bold) => String(s).length * size * (bold ? 0.58 : 0.53);
function wrapW(s, size, w, bold) { const out = []; let cur = ''; for (const word of String(s).split(' ')) { const t = cur ? cur + ' ' + word : word; if (tw(t, size, bold) > w && cur) { out.push(cur); cur = word; } else cur = t; } if (cur) out.push(cur); return out.length ? out : ['']; }
// Enkel textlista -> PDF (sammanfattning)
function pdfBytes(lines) {
  const H = 842, M = 50, pages = [[]]; let y = H - M;
  for (const l of lines) { const size = l.size || 11; for (const part of wrapW(l.t || ' ', size, 495, l.bold)) { if (y < M + size) { pages.push([]); y = H - M; } pages[pages.length - 1].push({ x: M, y, size, bold: l.bold, t: part }); y -= size * 1.45; } }
  return pdfWrite(pages);
}
const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
// Underskriften gäller bara den last och de uppgifter som fanns när den skrevs.
const sigKey = () => JSON.stringify([S.items.map(i => [i.id, i.cl, i.qty, i.name, i.pk, i.pkd]), S.mode, S.level, S.veh, S.tank, Object.entries(store.get('dg', {})).filter(x => x[1]).sort()]);
function sigs() {
  const a = store.get('dgsig', {});
  if ((a.s21 || a.s22) && a.key !== sigKey()) { store.set('dgsig', {}); return {}; }
  return a;
}
// Godsdeklaration: layout enligt ADR-S 5.4.5 (formulär för multimodal transport av farligt gods, UN/ECE)
const MF = {
  sv: { h: 'FORMULÄR FÖR MULTIMODAL TRANSPORT AV FARLIGT GODS', cont: 'Fortsättning', f1: '1. Avsändare', f2: '2. Godsdeklarationsnummer', f3: (a, b) => `3. Sida ${a} av ${b} sidor`, f4: '4. Transportörens referensnummer', f5: '5. Speditörens referensnummer', f6: '6. Mottagare', f7: '7. Transportör (ifylles av transportören)',
    decl: 'AVSÄNDARDEKLARATION', declT: 'Härmed intygar jag att innehållet i denna sändning är fullständigt och noggrant beskrivet av nedan angivna officiella transportbenämning och är rätt klassificerat, förpackat, märkt och etiketterat, och att det enligt tillämpliga internationella och nationella bestämmelser i alla avseenden befinner sig i ett för transporten lämpligt tillstånd.',
    f8: '8. Denna sändning uppfyller föreskrivna gränsvärden för (stryk det ej tillämpliga)', air: 'PASSAGERAR- OCH FRAKTFLYG     ENDAST FRAKTFLYG', f9: '9. Övrig hanteringsinformation', f10: '10. Fartygs-/flight nummer och datum', f11: '11. Hamn/lastningsplats', f12: '12. Hamn/lossningsplats', f13: '13. Bestämmelseort',
    f14: '14. Transportmärkning', f14b: '* Antal och slag av kollin, godsbeskrivning', gross: 'Bruttovikt (kg)', net: 'Nettovikt', cube: 'Volym (m3)', star: '* FÖR FARLIGT GODS: UN-nummer, officiell transportbenämning, klass, förpackningsgrupp (om sådan finns) och alla andra uppgifter som föreskrivs i gällande regelverk.',
    f15: '15. Containerns märkningsnummer / Fordonets registreringsnummer', f16: '16. Sigillnummer', f17: '17. Mått och typ av container/fordon', f18: '18. Taravikt (kg)', f19: '19. Total bruttovikt (taravikt inräknad) (kg)',
    pack: 'STUVNINGSINTYG', packT: 'Härmed förklarar jag att ovan beskrivet gods stuvats i ovan angiven container/ovan angivet fordon enligt gällande bestämmelser.', packM: 'SKA FÖR VARJE LASTNING I CONTAINER/FORDON KOMPLETTERAS OCH UNDERTECKNAS AV DEN PERSON SOM ÄR ANSVARIG FÖR STUVNINGEN/LASTNINGEN',
    f20: '20. Firmanamn', f21: '21. MOTTAGNINGSBEKRÄFTELSE', f21T: 'Ovan beskrivna antal kollin/containrar/släp har mottagits i gott skick, med undantag av följande: NOTERINGAR AV MOTTAGANDE ORGANISATION:', f22: '22. Firmanamn (för avsändaren som iordningställer detta dokument)',
    nf: 'Den intygandes namn och funktion', pd: 'Ort och datum', sg: 'Den intygandes underskrift', hn: 'Transportörens namn', vr: 'Fordonets registreringsnummer', sd: 'Underskrift och datum', drv: 'FORDONSFÖRARENS UNDERSKRIFT',
    nex: 'netto explosivämne', tot1: 'Total nettovikt explosivämne, klass 1', cat: 'Transportkategori', val: 'Beräknat värde (ADR-S 1.1.3.6.4)', lvl: 'Transport enligt', road: 'Ej tillämpligt (vägtransport)' },
  en: { h: 'MULTIMODAL DANGEROUS GOODS FORM', cont: 'Continuation', f1: '1. Shipper/Consignor/Sender', f2: '2. Transport document number', f3: (a, b) => `3. Page ${a} of ${b} pages`, f4: "4. Shipper's reference", f5: "5. Freight forwarder's reference", f6: '6. Consignee', f7: '7. Carrier (to be completed by the carrier)',
    decl: "SHIPPER'S DECLARATION", declT: 'I hereby declare that the contents of this consignment are fully and accurately described below by the proper shipping name, and are classified, packaged, marked and labelled/placarded and are in all respects in proper condition for transport according to the applicable international and national governmental regulations.',
    f8: '8. This shipment is within the limitations prescribed for (delete non-applicable)', air: 'PASSENGER AND CARGO AIRCRAFT     CARGO AIRCRAFT ONLY', f9: '9. Additional handling information', f10: '10. Vessel/flight No. and date', f11: '11. Port/place of loading', f12: '12. Port/place of discharge', f13: '13. Destination',
    f14: '14. Shipping marks', f14b: '* Number and kind of packages; description of goods', gross: 'Gross mass (kg)', net: 'Net mass', cube: 'Cube (m3)', star: '* DANGEROUS GOODS: you must specify: UN No., proper shipping name, hazard class, packing group (where assigned) and any other element of information required under applicable regulations.',
    f15: '15. Container identification No. / vehicle registration No.', f16: '16. Seal number(s)', f17: '17. Container/vehicle size & type', f18: '18. Tare mass (kg)', f19: '19. Total gross mass (including tare) (kg)',
    pack: 'CONTAINER/VEHICLE PACKING CERTIFICATE', packT: 'I hereby declare that the goods described above have been packed/loaded into the container/vehicle identified above in accordance with the applicable provisions.', packM: 'MUST BE COMPLETED AND SIGNED FOR ALL CONTAINER/VEHICLE LOADS BY PERSON RESPONSIBLE FOR PACKING/LOADING',
    f20: '20. Name of company', f21: '21. RECEIVING ORGANIZATION RECEIPT', f21T: 'Received the above number of packages/containers/trailers in apparent good order and condition unless stated hereon: RECEIVING ORGANIZATION REMARKS:', f22: '22. Name of company (OF SHIPPER PREPARING THIS NOTE)',
    nf: 'Name/status of declarant', pd: 'Place and date', sg: 'Signature of declarant', hn: "Haulier's name", vr: 'Vehicle reg. no.', sd: 'Signature and date', drv: "DRIVER'S SIGNATURE",
    nex: 'net explosive mass', tot1: 'Total net explosive mass, Class 1', cat: 'Transport category', val: 'Calculated value (ADR 1.1.3.6.4)', lvl: 'Carriage under', road: 'Not applicable (road)' },
};
function dgForm(lang) {
  const r = calc(), t = MF[lang], d = store.get('dg', {}), pages = [], sig = sigs();
  const drawSig = (st, x, y, w, h) => (st || []).forEach(line => { for (let k = 1; k < line.length; k++) P.push({ l: [x + line[k - 1][0] * w, y + (1 - line[k - 1][1]) * h, x + line[k][0] * w, y + (1 - line[k][1]) * h], w: 1.1 }); });
  const X = 30, W = 535, TOP = 812, BOT = 30;
  let P;
  const txt = (x, y, s, size = 8, bold = false) => P.push({ t: s, x, y, size, bold });
  const box = (x, y, w, h, fill) => P.push({ r: [x, y, w, h], fill });
  const para = (x, y, w, s, size, bold, max = 99) => { const ls = wrapW(s, size, w, bold).slice(0, max); ls.forEach((l, k) => txt(x, y - k * size * 1.2, l, size, bold)); return ls.length * size * 1.2; };
  const cell = (x, yT, w, h, lab, val, o = {}) => { box(x, yT - h, w, h); let used = para(x + 3, yT - 7, w - 6, lab, 5.8, false, 3); if (val) para(x + 4, yT - 9 - used, w - 8, val, o.size || 8.5, o.bold !== false, Math.max(1, Math.floor((h - used - 6) / ((o.size || 8.5) * 1.2)))); };
  // Varulista
  const rows = r.items.map(i => {
    const e = i.e, l = labelsOf(e), en = lang === 'en' && DB.en && DB.en[e.id];
    const lab = e.c === '1' ? e.cl + l.filter(x => !['1', '1.4', '1.5', '1.6'].includes(x)).map(x => ` (${x})`).join('') : (l.length ? l[0] + (l.length > 1 ? ' (' + l.slice(1).join(', ') + ')' : '') : e.c);
    const pg = /^I{1,3}$/.test(e.pg) ? ', ' + (lang === 'en' ? 'PG ' : 'FG ') + e.pg : '';
    const desc = `${i.pk ? fmt(i.pk) + ' ' + (i.pkd || (lang === 'en' ? 'packages' : 'kollin')) + ', ' : ''}UN ${e.un} ${en || e.sv}, ${lab}${pg}, ${e.tun ? '(' + e.tun + ')' : '(-)'}`;
    const net = !(i.qty > 0) ? '…' : e.c === '1' ? `${fmt(i.qty)} kg ${t.nex}` : `${fmt(i.qty)} ${e.c === '3' ? 'l' : 'kg'}`;
    return { mark: i.name && i.name !== nameOf(e) && i.name !== e.sv ? i.name : '', desc, net, gross: i.gw ? fmt(i.gw) : '' };
  });
  const ex = r.items.filter(i => i.e.c === '1'), sums = [];
  if (ex.length) { [...new Set(ex.map(i => i.e.un))].forEach(un => sums.push(`UN ${un}: ${fmt(ex.filter(i => i.e.un === un).reduce((a, i) => clean(a + i.qty), 0))} kg ${t.nex}`)); sums.push(`${t.tot1}: ${fmt(ex.reduce((a, i) => clean(a + i.qty), 0))} kg`); }
  if (r.level !== 'FULL') { catSums(r.items).forEach(([c, f, q]) => sums.push(`${t.cat} ${c}: ${fmt(q)} × ${f} = ${fmt(clean(q * f))}`)); sums.push(`${t.val}: ${fmt(r.points)}`); }
  const C = [[t.f14, 95], [t.f14b, 270], [t.gross, 55], [t.net, 80], [t.cube, 35]];
  const rowH = rw => Math.max(16, Math.max(wrapW(rw.desc, 8, C[1][1] - 8, true).length, wrapW(rw.mark, 7.5, C[0][1] - 6).length, wrapW(rw.net, 8, C[3][1] - 6).length) * 9.6 + 6);
  // Dela rader på sidor
  const firstAvail = 300, contAvail = 640; const chunks = [[]]; let left = firstAvail;
  rows.forEach(rw => { const h = rowH(rw); if (h > left) { chunks.push([]); left = contAvail; } chunks[chunks.length - 1].push(rw); left -= h; });
  const N = chunks.length;
  const head = (n) => {
    P = []; pages.push(P);
    txt(X, TOP + 6, t.h + (n > 1 ? ' – ' + t.cont : ''), 11, true);
    let y = TOP;
    cell(X, y, W / 2, 50, t.f1, d.from);
    cell(X + W / 2, y, W / 2, 17, t.f2, d.docnr, { size: 8 }); cell(X + W / 2, y - 17, W / 4, 17, t.f3(n, N), ''); cell(X + 3 * W / 4, y - 17, W / 4, 17, t.f4, d.ref, { size: 7.5 }); cell(X + W / 2, y - 34, W / 2, 16, t.f5, '');
    y -= 50; return y;
  };
  const table = (y, list, withSums) => {
    let cx = X; C.forEach(([n, w]) => { box(cx, y - 20, w, 20, '0.92 0.92 0.92'); para(cx + 3, y - 7, w - 6, n, 5.8, true, 2); cx += w; }); y -= 20;
    const y0 = y;
    list.forEach(rw => { const h = rowH(rw); let cx = X; [rw.mark, rw.desc, rw.gross, rw.net, ''].forEach((v, k) => { box(cx, y - h, C[k][1], h); para(cx + 3, y - 10, C[k][1] - 7, v, k === 1 ? 8 : 7.5, k === 1, 9); cx += C[k][1]; }); y -= h; });
    if (withSums && sums.length) { const h = sums.length * 10 + 8; box(X, y - h, W, h); sums.forEach((s2, k) => txt(X + 98, y - 10 - k * 10, s2, 8, k === sums.length - 1)); y -= h; }
    // svart randad högerkant (farligt gods)
    for (let yy = y0; yy > y + 4; yy -= 8) P.push({ l: [X + W - 6, yy, X + W, yy - 6], w: 1.4 });
    P.push({ l: [X + W, y0, X + W, y], w: 2 });
    return y;
  };
  chunks.forEach((list, n) => {
    let y = head(n + 1);
    if (n === 0) {
      cell(X, y, W / 2, 46, t.f6, d.to); cell(X + W / 2, y, W / 2, 46, t.f7, d.carrier); y -= 46;
      box(X, y - 44, W / 2, 44); txt(X + 3, y - 8, t.decl, 7, true); para(X + 3, y - 16, W / 2 - 6, t.declT, 5.6, false, 6);
      cell(X + W / 2, y, W / 2, 44, t.f9, `${t.lvl}: ${lang === 'en' ? (LVL_EN[r.name] || r.name) : r.name + (S.mode === 'MIL' && r.level !== 'FULL' ? ' (SäkI Tp FG 13)' : '')}${d.note ? '. ' + d.note : ''}`, { size: 7.5 }); y -= 44;
      box(X, y - 22, W / 2, 22); para(X + 3, y - 7, W / 2 - 6, t.f8, 5.8, false, 1); txt(X + 6, y - 18, t.air, 6.5); P.push({ l: [X + 4, y - 16, X + W / 2 - 4, y - 16], w: 0.8 });
      cell(X + W / 2, y, W / 2, 22, t.f13, d.dest, { size: 8 }); y -= 22;
      cell(X, y, W / 4, 22, t.f10, t.road, { size: 6.5, bold: false }); cell(X + W / 4, y, W / 4, 22, t.f11, d.load, { size: 7.5 }); cell(X + W / 2, y, W / 2, 22, t.f12, d.dest, { size: 7.5 }); y -= 26;
    } else y -= 4;
    y = table(y, list, n === N - 1);
    para(X, y - 7, W, t.star, 5.6, false, 2); y -= 16;
    if (n === N - 1) {
      const w5 = [140, 60, 120, 75, 140];
      let cx = X; [[t.f15, d.veh], [t.f16, ''], [t.f17, (VEH.find(v => v[0] === S.veh) || [, ''])[1]], [t.f18, ''], [t.f19, '']].forEach(([a, b], k) => { cell(cx, y, w5[k], 28, a, b, { size: 7.5 }); cx += w5[k]; }); y -= 28;
      const w3 = W / 3, h3 = 150;
      // 20 Stuvningsintyg
      box(X, y - h3, w3, h3); txt(X + 3, y - 8, t.pack, 6.5, true); let u = para(X + 3, y - 16, w3 - 6, t.packT, 5.6, false, 5); para(X + 3, y - 18 - u, w3 - 6, t.packM, 5.2, true, 4);
      // 21 Mottagning
      box(X + w3, y - h3, w3, h3); txt(X + w3 + 3, y - 8, t.f21, 6.5, true); para(X + w3 + 3, y - 16, w3 - 6, t.f21T, 5.6, false, 5);
      // 22 Avsändare
      box(X + 2 * w3, y - h3, w3, h3); para(X + 2 * w3 + 3, y - 8, w3 - 6, t.f22, 5.8, true, 2);
      const yy = y - 62;
      cell(X, yy, w3, 22, t.f20, d.packer || d.carrier, { size: 7.5 }); cell(X, yy - 22, w3, 22, t.nf, ''); cell(X, yy - 44, w3, 22, t.pd, ''); cell(X, yy - 66, w3, 22, t.sg, '');
      cell(X + w3, yy, w3, 22, t.hn, d.carrier, { size: 7.5 }); cell(X + w3, yy - 22, w3, 22, t.vr, d.veh, { size: 7.5 }); cell(X + w3, yy - 44, w3, 22, t.sd, sig.s21 ? sig.d_s21 : '', { size: 7.5 }); cell(X + w3, yy - 66, w3, 22, t.drv, '');
      cell(X + 2 * w3, y - 20, w3, 42, '', d.from, { size: 7.5 }); cell(X + 2 * w3, yy, w3, 22, t.nf, d.signer || '', { size: 7.5 }); cell(X + 2 * w3, yy - 22, w3, 22, t.pd, sig.s22 ? `${d.load ? d.load + ', ' : ''}${sig.d_s22}` : '', { size: 7.5 }); cell(X + 2 * w3, yy - 44, w3, 44, t.sg, '');
      drawSig(sig.s22, X + 2 * w3 + 6, yy - 84, w3 - 12, 32);
      if (sig.s21) { drawSig(sig.s21, X + w3 + 50, yy - 86, w3 - 56, 14); }
      y -= h3 + 6;
    }
    txt(X, BOT - 10, `FM-ADR webb v${VERSION} · ${lang === 'en' ? 'Layout: ADR 5.4.5 (UN/ECE). Check all data before carriage.' : 'Layout: ADR-S 5.4.5 (UN/ECE). Kontrollera alla uppgifter före transport.'}${lang === 'en' && !(DB.en && r.items.every(i => DB.en[i.e.id])) ? ' Proper shipping names shown in Swedish.' : ''}`, 6);
  });
  return pages;
}
function formSvg(pg) {
  const col = f => 'rgb(' + f.split(' ').map(v => Math.round(v * 255)).join(',') + ')';
  return `<svg viewBox="0 0 595 842" width="100%" xmlns="http://www.w3.org/2000/svg" style="background:#fff;display:block;border-radius:6px"><g font-family="Helvetica,Arial,sans-serif">${pg.map(o => o.r ? `<rect x="${o.r[0]}" y="${842 - o.r[1] - o.r[3]}" width="${o.r[2]}" height="${o.r[3]}" fill="${o.fill ? col(o.fill) : 'none'}" stroke="#000" stroke-width=".7"/>`
    : o.l ? `<line x1="${o.l[0]}" y1="${842 - o.l[1]}" x2="${o.l[2]}" y2="${842 - o.l[3]}" stroke="#000" stroke-width="${o.w || .7}" stroke-linecap="round"/>`
    : `<text x="${o.x}" y="${842 - o.y}" font-size="${o.size || 10}" font-weight="${o.bold ? 700 : 400}">${esc(o.t)}</text>`).join('')}</g></svg>`;
}
function dgPreview() { const el = $('#dgprev'); if (el) el.innerHTML = dgForm(S.dgLang || 'sv').map(formSvg).join('<div style="height:8px"></div>'); }
function sigPad(id, key) {
  const c = $('#' + id); if (!c) return;
  const ctx = c.getContext('2d'), all = sigs(); let st = all[key] || [], cur = null;
  const draw = () => { ctx.clearRect(0, 0, c.width, c.height); ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.lineCap = ctx.lineJoin = 'round'; st.forEach(l => { ctx.beginPath(); l.forEach(([x, y], k) => k ? ctx.lineTo(x * c.width, y * c.height) : ctx.moveTo(x * c.width, y * c.height)); ctx.stroke(); }); };
  const pt = e => { const b = c.getBoundingClientRect(); return [Math.round((e.clientX - b.left) / b.width * 1000) / 1000, Math.round((e.clientY - b.top) / b.height * 1000) / 1000]; };
  c.onpointerdown = e => { c.setPointerCapture(e.pointerId); cur = [pt(e)]; st.push(cur); e.preventDefault(); };
  c.onpointermove = e => { if (!cur) return; cur.push(pt(e)); draw(); e.preventDefault(); };
  c.onpointerup = c.onpointercancel = () => { if (!cur) return; cur = null; const a = sigs(); a[key] = st; a['d_' + key] = today(); a.key = sigKey(); store.set('dgsig', a); dgPreview(); };
  draw();
}
function dgPdf(lang) { const stop = calc().stop; if (stop) { toast(stop); return; } savePdf(pdfWrite(dgForm(lang)), `${lang === 'en' ? 'Transport-document' : 'Godsdeklaration'}-${today()}.pdf`); }

function sumPdf() {
  const r = calc(), L = [], mk = marking(r);
  const A = (t, o = {}) => L.push({ t, ...o });
  A('FM-ADR – Sammanfattning', { size: 16, bold: true }); A(`${today()} · ${r.name} · ${S.mode === 'MIL' ? 'Militär (SäkI 13)' : 'Civil (ADR-S)'} · ${r.level === 'FULL' ? fmt(r.points) : fmt(r.points) + ' / 1000'}`, { size: 10 }); A('');
  A('Last', { size: 13, bold: true });
  r.items.forEach(i => A(`UN ${i.e.un} ${i.name || nameOf(i.e)} · ${variant(i.e)} · ${fmt(i.qty)} ${unitFor(i.e)} · ${fmt(ptsOf(i))} p`));
  if (r.warn.length) { A(''); A('Varningar', { size: 13, bold: true }); r.warn.forEach(w => A(`• ${w.t} (${w.s})`)); }
  A(''); A(`Fordon: ${(VEH.find(v => v[0] === S.veh) || [, ''])[1]}`, { size: 13, bold: true }); mk.txt.forEach(([t, s]) => A(`• ${t} (${s})`));
  A(''); A('Gör på fordonet', { size: 13, bold: true }); r.req.forEach((q, n) => A(`${n + 1}. ${q.t} (${q.s})`));
  A(''); A(`FM-ADR webb v${VERSION}. Appen är ett hjälpmedel. SäkI Tp farligt gods och beslut av chef/säkerhetsrådgivare gäller alltid först.`, { size: 8 });
  savePdf(pdfBytes(L), `FM-ADR-sammanfattning-${today()}.pdf`);
}
const inApp = () => /Instagram|FBAN|FBAV|FB_IAB|Messenger|Snapchat|Line\/|TikTok|; wv\)/i.test(navigator.userAgent);
function savePdf(bytes, name) {
  const blob = new Blob([bytes], { type: 'application/pdf' });
  if (inApp()) toast('Öppna sidan i Chrome eller Safari om PDF inte sparas.');
  const f = new File([blob], name, { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [f] }) && /iPhone|iPad|Android/i.test(navigator.userAgent)) { navigator.share({ files: [f], title: name }).catch(() => dl()); return; }
  dl();
  function dl() { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); }
}
function dgSheet(lang = S.dgLang || 'sv') {
  S.dgLang = lang;
  const d = store.get('dg', {}), r = calc();
  const inp = (k, ph) => `<input type="text" data-act="dgf" data-k="${k}" placeholder="${ph}" value="${esc(d[k] || '')}">`;
  sheet(`<h2>Godsdeklaration</h2>${r.stop ? `<div class="card"><b class="no">${esc(r.stop)}</b><div>PDF kan inte sparas än.</div></div>` : ''}${seg('dglang', [['sv', 'Svenska'], ['en', 'English']], lang)}
  <div class="col">${inp('from', 'Avsändare: namn och adress')}${inp('to', 'Mottagare: namn och adress')}${inp('carrier', 'Transportör / förband (frivilligt)')}${inp('veh', 'Fordon / reg.nr (frivilligt)')}${inp('docnr', '2. Godsdeklarationsnummer (frivilligt)')}${inp('ref', '4. Referensnummer (frivilligt)')}${inp('load', '11. Lastningsplats')}${inp('dest', '12–13. Lossningsplats / bestämmelseort')}${inp('note', '9. Övrig hanteringsinformation (frivilligt)')}</div>
  <h2>Kollin</h2>${r.items.map(i => `<div class="card"><b>UN ${esc(i.e.un)}</b> <span class="muted">${esc(i.name || nameOf(i.e))}</span><div class="row" style="margin-top:6px"><input type="number" inputmode="numeric" style="width:90px" data-act="dgpk" data-i="${i.idx}" placeholder="Antal" value="${i.pk || ''}"><input type="text" class="grow" data-act="dgpkd" data-i="${i.idx}" placeholder="Typ, t.ex. lådor (4G)" value="${esc(i.pkd || '')}"></div></div>`).join('')}
  <h2>Underskrift</h2><div class="muted">Skriv under sist. Om du ändrar lasten eller uppgifterna tas underskriften bort. Avsändare (ruta 22) och förare (ruta 21).</div>
  ${inp('signer', 'Den intygandes namn och funktion (ruta 22)')}
  ${['s22', 's21'].map(k => `<div class="row" style="margin-top:8px"><b class="grow">${k === 's22' ? 'Avsändare' : 'Förare'}</b><button class="small" data-act="sigclr" data-k="${k}">Rensa</button></div><canvas id="sig_${k}" width="600" height="200" class="sig"></canvas>`).join('')}
  <h2>Förhandsvisning</h2><div class="muted">Formulär enligt ADR-S 5.4.5 (UN/ECE, används i hela EU).</div><div id="dgprev" class="card" style="padding:6px;background:#fff"></div>
  ${stepNav(['close', 'Sammanfattning'], null)}<button class="big" data-act="dgpdf" ${r.stop ? 'disabled' : ''}>Ladda ner PDF (${lang === 'en' ? 'English' : 'svenska'})</button>${src('ADR-S 5.4.1.1.1, 5.4.1.2.1, 5.4.2.2, 5.4.5')}`);
  dgPreview(); sigPad('sig_s22', 's22'); sigPad('sig_s21', 's21');
}

async function updateApp() {
  if (!navigator.onLine) { toast('Ingen internet. Försök igen senare.'); return; }
  toast('Uppdaterar…');
  try { const rs = await navigator.serviceWorker?.getRegistrations?.() || []; await Promise.all(rs.map(r => r.unregister())); } catch (e) {}
  try { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); } catch (e) {}
  // Hämta alla filer från nätet (förbi webbläsarens cache), sedan ladda om.
  const F = ['./', 'index.html', 'style.css', 'app.js', 'sw.js', 'manifest.json', 'data/adr.json', 'data/info.json', 'data/amkat.csv', 'data/en_names.json'];
  try { await Promise.all(F.map(f => fetch(f, { cache: 'reload' }))); } catch (e) {}
  location.replace(location.pathname + '?v=' + Date.now());
}
// ---------- Popup ----------
function sheet(html) { $('#sheet-body').innerHTML = html + `<button class="big" data-act="close">Stäng</button>`; $('#sheet').hidden = false; }
function closeSheet() { $('#sheet').hidden = true; }
function tplSheet() {
  const list = store.get('tpl', []).sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  sheet(`<h2>Mallar</h2><div class="row"><input type="text" id="tplname" class="grow" placeholder="Namn på mall" value="${esc(S.tpl || '')}"><button data-act="tplsave">Spara</button></div>
  <h2>Sparade (A–Ö)</h2><div class="muted">Tryck på namnet: byt last. Tryck +: lägg till i lasten.</div>${list.map(t => `<div class="row"><button class="hit grow" data-act="tplload" data-n="${esc(t.name)}"><b>${esc(t.name)}</b><br><span class="muted">${t.items.length} artiklar</span></button><button class="small" data-act="tpladd" data-n="${esc(t.name)}" aria-label="Lägg till i lasten">+</button><button class="small" data-act="tpldel" data-n="${esc(t.name)}">✕</button></div>`).join('') || '<div class="muted">Inga mallar.</div>'}`);
}
function explainSheet() {
  const r = calc();
  sheet(`<h2>Din last förklarad</h2><div class="card"><b>Nivå: ${esc(r.name)}</b><div>${esc(r.reason)}</div>${src(r.src)}</div>`
    + r.items.map(i => `<div class="card"><b>${esc(i.name || nameOf(i.e))} (UN ${esc(i.e.un)})</b><div>${esc(variant(i.e))}. Transportkategori ${catOf(i.e) >= 0 ? catOf(i.e) : '–'}: ${fmt(i.qty)} × ${facOf(i.e)} = ${fmt(ptsOf(i))}. Etiketter: ${esc(labelsOf(i.e).map(l => `${l} (${labelMeaning(l)})`).join(', '))}</div>${src('ADR-S tabell A, SäkI 13 mom 71')}</div>`).join('')
    + `<div class="card"><b>Så räknas värdet</b><div>Kategori 1 × 50${x20() ? ` (× 20 för UN ${X20.join(', ')} till och med ${X20_TO})` : ''}, kategori 2 × 3, kategori 3 × 1, kategori 4 × 0. Summan får vara högst 1000 för värdeberäknad mängd.</div>${src(`SäkI 13 mom 71, ADR-S 1.1.3.6.4${x20() ? ', 1.6.1.61' : ''}`)}</div>`);
}

// ---------- Händelser ----------
function addItem(id, name = '', kgpc = 0, extra = {}) {
  // Utan känd vikt är mängden tom. Användaren måste skriva den.
  S.items.push({ id, qty: kgpc > 0 ? kgpc : 0, name, pcs: kgpc > 0 ? 1 : 0, kgpc, ...extra });
  S.addQ = ''; S.tab = 1; save(); render();
  toast(kgpc > 0 ? 'Tillagd i Räkna' : 'Tillagd. Skriv mängden.');
}
function addOwn(o, id, cl) {
  const e = byId(id), ok = cl || (e.cl || e.c) === o.cl;
  addItem(id, `${o.fben}${o.fbet ? ' (' + o.fbet + ')' : ''}`, o.kg || 0, { ...(cl ? { cl } : {}), ...(ok ? {} : { acl: o.cl }) });
}
// Artikeln passar inte exakt en rad i tabell A: användaren väljer rad.
function pickSheet(i, o, m) {
  sheet(`<h2>Välj rätt rad</h2><div class="card">${m.mismatch ? `<b class="no">Klassen stämmer inte.</b><div>Listan anger ${esc(o.cl || '–')} för UN ${esc(o.un)}. Den klassen finns inte för detta UN-nummer i tabell A.</div>` : `<b>Flera rader passar UN ${esc(o.un)} ${esc(o.cl)}.</b>`}<div>Se märkningen på kollit. Välj sedan raden.</div></div>`
    + m.rows.map(e => `<button class="hit" data-act="pick" data-i="${i}" data-id="${esc(e.id)}"><b>UN ${esc(e.un)} · ${esc(variant(e))}</b><br><span class="muted">${esc(e.sv)} · Kat ${catOf(e) >= 0 ? catOf(e) : '–'} · Etikett ${esc(e.lab || '–')}</span></button>`).join(''));
}
function toast(t) { document.querySelectorAll('.toast').forEach(x => x.remove()); const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; d.style.cssText = 'position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#3a3a3a;color:#fff;padding:10px 16px;border-radius:12px;z-index:10'; document.body.appendChild(d); setTimeout(() => d.remove(), 1600); }

document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act],[data-tab]');
  if (!b) { if (ev.target.id === 'sheet') closeSheet(); return; }
  if (b.dataset.tab) { closeSheet(); S.tab = +b.dataset.tab; save(); render(); window.scrollTo(0, 0); return; }
  const a = b.dataset.act, i = +b.dataset.i;
  const it = S.items[i];
  switch (a) {
    case 'q': S.q = b.dataset.q; render(); break;
    case 'nod': { const n = NOD[+b.dataset.i]; sheet(`<h2>${n[0]} ${n[1]}</h2>` + n[2].map(([t, x, k]) => `<div class="para"><b>${esc(t)}</b>${esc(x)}${src(k)}</div>`).join('')); break; }
    case 'add': addItem(b.dataset.id); break;
    case 'addown': { const o = own()[i], m = adrFor(o); if (!m.rows.length) { toast('UN ' + o.un + ' finns inte i tabell A'); break; } if (m.sure) addOwn(o, m.sure.id, m.cl); else pickSheet(i, o, m); break; }
    case 'pick': { const o = own()[i]; closeSheet(); addOwn(o, b.dataset.id); break; }
    case 'mode': S.mode = b.dataset.v; if (S.mode === 'CIV' && S.level === 'SPECIAL') S.level = 'VALUE'; save(); render(); break;
    case 'level': S.level = b.dataset.v; closeSheet(); save(); render(); break;
    case 'lvlnext': { const L = S.mode === 'MIL' ? ['SPECIAL', 'VALUE', 'FULL'] : ['VALUE', 'FULL']; S.level = L[(L.indexOf(calc().level) + 1) % L.length]; save(); render(); break; }
    case 'lvlsheet': sheet(`<h2>Välj nivå</h2><div class="muted">Appen byter aldrig nivå själv.</div>` + (S.mode === 'MIL' ? [['SPECIAL', 'Speciell tillämpning', 'Särskilda regler A/B/C. SäkI 13.'], ['VALUE', 'Värdeberäknad mängd', 'Högst 1000 poäng. Lättnader. SäkI 13 mom 44.'], ['FULL', 'ADR fullt ut', 'Alla ADR-krav. Ingen poänggräns.']] : [['VALUE', '1.1.3.6 (undantag)', 'Högst 1000 poäng. Lättnader. ADR-S 1.1.3.6.'], ['FULL', 'ADR fullt ut', 'Alla ADR-krav. Ingen poänggräns.']]).map(([v, t, x]) => `<button class="big menu-it lv ${v === S.level ? 'on' : ''}" data-act="level" data-v="${v}"><b>${v === S.level ? '● ' : '○ '}${t}</b><small>${x}</small></button>`).join('')); break;
    case 'tgltank': S.tank = !S.tank; render(); break;
    case 'tglheavy': S.heavy = !S.heavy; render(); break;
    case 'veh': S.veh = b.dataset.v; save(); render(); break;
    case 'del': S.items.splice(i, 1); save(); render(); break;
    case 'qty': it.qty = clean(Math.max(0, it.qty + +b.dataset.d)); if (it.kgpc) it.pcs = it.qty / it.kgpc; save(); render(); break;
    case 'pcs': it.pcs = Math.max(0, (it.pcs || 0) + +b.dataset.d); it.qty = clean(it.pcs * it.kgpc); save(); render(); break;
    case 'clear': if (confirm('Töm lasten?')) { S.items = []; S.tpl = null; save(); render(); } break;
    case 'clearown': if (confirm('Ta bort egen lista från telefonen?')) { store.set('own', []); render(); } break;
    case 'tpl': tplSheet(); break;
    case 'tplsave': { const n = $('#tplname').value.trim(); if (!n) break; const l = store.get('tpl', []).filter(t => t.name !== n); l.push({ name: n, items: S.items }); store.set('tpl', l); S.tpl = n; closeSheet(); toast('Mall sparad'); render(); break; }
    case 'tpladd': { const t = store.get('tpl', []).find(t => t.name === b.dataset.n); if (t) { S.items = S.items.concat(JSON.parse(JSON.stringify(t.items))); save(); toast(`${t.name} lagd till lasten`); } closeSheet(); render(); break; }
    case 'tplload': { const t = store.get('tpl', []).find(t => t.name === b.dataset.n); if (t && S.items.length && !confirm(`Ladda mallen "${t.name}"?\n\nDin nuvarande last (${S.items.length} artiklar) tas bort.\n\nTryck + i stället för att lägga till mallen.`)) break; if (t) { S.items = JSON.parse(JSON.stringify(t.items)); S.tpl = t.name; save(); } closeSheet(); render(); break; }
    case 'tpldel': if (confirm('Ta bort mall?')) { store.set('tpl', store.get('tpl', []).filter(t => t.name !== b.dataset.n)); tplSheet(); } break;
    case 'explain': explainSheet(); break;
    case 'close': closeSheet(); break;
    case 'menu': menuSheet(); break;
    case 'go2': case 'go3': closeSheet(); S.tab = b.dataset.act === 'go2' ? 1 : 2; save(); render(); window.scrollTo(0, 0); break;
    case 'upd': if (confirm('Uppdatera till senaste versionen?\n\nKräver internet.\n\nMallar, last och egen lista finns kvar.')) updateApp(); break;
    case 'dg': dgSheet(); break;
    case 'dglang': dgSheet(b.dataset.v); break;
    case 'sigclr': { const a = store.get('dgsig', {}); delete a[b.dataset.k]; store.set('dgsig', a); sigPad('sig_' + b.dataset.k, b.dataset.k); dgPreview(); break; }
    case 'dgpdf': dgPdf(S.dgLang || 'sv'); break;
    case 'print': sumPdf(); break;
    case 'light': document.body.classList.toggle('light'); store.set('light', document.body.classList.contains('light')); break;
  }
});
document.addEventListener('change', ev => {
  const t = ev.target, a = t.dataset.act, i = +t.dataset.i;
  if (a === 'tank') { S.tank = t.checked; render(); }
  else if (a === 'heavy') { S.heavy = t.checked; render(); }
  else if (a === 'setqty') { S.items[i].qty = Math.max(0, num(t.value)); if (S.items[i].kgpc) S.items[i].pcs = S.items[i].qty / S.items[i].kgpc; save(); render(); }
  else if (a === 'setpcs') { const x = S.items[i]; x.pcs = Math.max(0, num(t.value)); x.qty = clean(x.pcs * x.kgpc); save(); render(); }
  else if (a === 'dgf') { const d = store.get('dg', {}); d[t.dataset.k] = t.value.trim(); store.set('dg', d); dgSheet(); }
  else if (a === 'dgpk') { S.items[i].pk = Math.max(0, num(t.value)); save(); dgSheet(); }
  else if (a === 'dgpkd') { S.items[i].pkd = t.value.trim(); save(); dgSheet(); }
  else if (t.id === 'csv' && t.files[0]) importCsv(t.files[0]);
});
document.addEventListener('input', ev => {
  if (ev.target.id === 'q') { S.q = ev.target.value; const pos = ev.target.selectionStart; render(); const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos); }
  if (ev.target.id === 'addq') { S.addQ = ev.target.value; $('#addres').innerHTML = addResults(); }
});

function parseCsv(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const c = line.split(/[;\t]/).map(x => x.trim().replace(/^"|"$/g, ''));
    if (c.length < 4 || /^fbet$/i.test(c[0])) continue;
    const un = c[2].replace(/\D/g, '').padStart(4, '0');
    if (un.length !== 4) continue;
    out.push({ fbet: c[0], fben: c[1], un, cl: c[3], kg: num(c[4] || '') });
  }
  return out;
}
async function importCsv(file) {
  const out = parseCsv(await file.text());
  store.set('own', out);
  toast(`${out.length} artiklar importerade`);
  render();
}

const TABN = ['Start', 'Räkna', 'Sammanfattning'];
const TABI = ['<path d="M3 11l9-8 9 8M5 9v12h5v-6h4v6h5V9"/>', '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 12h2M14 12h2M8 16h2M14 16h2"/>', '<rect x="2" y="7" width="13" height="10"/><path d="M15 10h4l3 3v4h-7z"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>'];
function navBar() {
  const t = S.tab, hasLoad = S.items.length > 0;
  const back = t > 0 ? `<button data-tab="${t - 1}">‹ Bakåt<small>${TABN[t - 1]}</small></button>` : '<button disabled>‹ Bakåt<small>&nbsp;</small></button>';
  const next = t < 2 ? `<button data-tab="${t + 1}">Nästa ›<small>${TABN[t + 1]}</small></button>` : `<button data-act="dg" ${hasLoad ? '' : 'disabled'}>Nästa ›<small>Godsdeklaration</small></button>`;
  return back + `<button class="menu" data-act="menu" aria-label="Meny"><svg viewBox="0 0 24 24">${TABI[t]}</svg><small>${TABN[t]}</small></button>` + next;
}
function menuSheet() {
  sheet(`<h2>Gå till</h2>${TABN.map((n, i) => `<button class="big menu-it ${i === S.tab ? 'on' : ''}" data-tab="${i}"><svg viewBox="0 0 24 24">${TABI[i]}</svg> ${n}</button>`).join('')}<button class="big menu-it" data-act="dg" ${S.items.length ? '' : 'disabled'}>📄 Godsdeklaration</button>`);
}
function render() {
  $('#tabs').innerHTML = navBar();
  $('#view').innerHTML = [viewSearch, viewRakna, viewSummary][S.tab]();
}

(async function init() {
  if (store.get('light', false)) document.body.classList.add('light');
  const [a, i] = await Promise.all([fetch('data/adr.json').then(r => r.json()), fetch('data/info.json').then(r => r.json())]);
  AMKAT = parseCsv(await fetch('data/amkat.csv').then(r => r.ok ? r.text() : '').catch(() => ''));
  DB = a; DB.byId = new Map(a.rows.map(r => [r.id, r])); INFO = i;
  DB.en = await fetch('data/en_names.json').then(r => r.ok ? r.json() : null).catch(() => null);
  S.items = S.items.filter(x => DB.byId.has(x.id));
  render();
  loadApk();
  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !window._rl) { window._rl = 1; location.reload(); } });
  }
})();
