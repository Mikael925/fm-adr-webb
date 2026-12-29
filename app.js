'use strict';
// FM-ADR webb. All data finns i webbläsaren. Inget skickas till server.
const VERSION = '0.27.0';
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
  // Tar bort allt som appen har sparat. Annat på samma webbadress (utan "fmadr.") är kvar.
  wipe() { Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(k => k.startsWith('fmadr.')).forEach(k => localStorage.removeItem(k)); },
};

let DB = null, INFO = [];
const start = () => ({
  tab: Math.min(2, store.get('tab', 0)), q: '', addQ: '',
  items: store.get('items', []), // {id, qty, name, pcs, kgpc}
  mode: store.get('mode', 'MIL'), level: store.get('level', 'VALUE'),
  heavy: store.get('heavy', false), tpl: null, veh: store.get('veh', 'truck'), grp: new Set(),
});
const S = start();
let AMKAT = [];
const own = () => [...store.get('own', []), ...AMKAT];
const save = () => { store.set('items', S.items); store.set('mode', S.mode); store.set('level', S.level); store.set('tab', S.tab); store.set('veh', S.veh); store.set('heavy', S.heavy); if (DB) chkPrune(); };

// ---------- Data ----------
const byId = id => DB.byId.get(id);
const nameOf = e => DB.names[e.un] || e.sv;
const labelsOf = e => (e.lab || '').split(/[ +]+/).filter(x => /^\d(\.\d)?[A-Z]?$/.test(x)); // inte "Se 5.2.2.1.12", "Ingen"
const forbidden = e => /FÖRBJUDEN/.test(e.pg || '');
// Hur godset är förpackat (i.how): begränsad mängd, reducerad mängd eller tömd förpackning. Saknas how gäller de vanliga reglerna.
const HOW = { LQ: 'Begränsad mängd (LQ)', EQ: 'Reducerad mängd (EQ)', TOM: 'Tömd, ej rengjord' };
const free = e => e.how === 'LQ' || e.how === 'EQ'; // räknas inte (ADR-S 1.1.3.4, 1.1.3.6.5)
const variant = e => [`Klass ${e.c}`, e.cl && e.cl !== e.c ? e.cl : null, forbidden(e) ? 'TRANSPORT FÖRBJUDEN' : SPEC55[e.un] ? `Bara ADR-S ${SPEC55[e.un]}` : spOf(e) ? `Bara särbestämmelse ${spOf(e)}` : /^I/.test(e.pg || '') ? `FG ${e.pg}` : e.pg || null, HOW[e.how] || null].filter(Boolean).join(' · ');
// SäkI 13 kap 1 mom 44 och tabell 2:9: UN 2810 och 2927 är kategori 0 i Försvarsmakten.
const MIL0 = ['2810', '2927'];
const catOf = e => S.mode === 'MIL' && MIL0.includes(e.un) ? 0 : (e.cat === undefined || e.cat === null || e.cat === '') ? -1 : Number(e.cat);

// Handelsnamn som inte står i tabell A. [ord, text, UN, källa]. UN kommer från säkerhetsdatablad för en produkt, därför alltid "kontrollera".
const SDS = ' Kontrollera avsnitt 14 i säkerhetsdatabladet för din produkt.';
const HINT = [
  [/^(aspen|alkylat)/, 'Aspen (alkylatbensin): säkerhetsdatabladet för Aspen 4 anger UN 1203, klass 3, FG II.' + SDS, ['1203'], 'Säkerhetsdatablad Aspen 4 (2016), avsnitt 14'],
  [/^(e ?85|etanolbränsle)/, 'E85 är etanol och bensin med mer än 10 % etanol: UN 3475.' + SDS, ['3475'], 'ADR-S tabell A, UN 3475'],
  [/^hvo/, 'HVO100: ett säkerhetsdatablad anger UN 1202, klass 3, FG III. Andra leverantörer kan ha annan uppgift.' + SDS, ['1202'], 'Säkerhetsdatablad HVO100 (DCC Energi), avsnitt 14'],
  [/^spolar/, 'Spolarvätska är olika. Koncentrat med etanol kan vara UN 1987 eller UN 1170. Färdigblandad kan ha annan klassning.' + SDS, ['1987', '1170'], 'Säkerhetsdatablad spolarvätska koncentrat, avsnitt 14'],
  [/^motorolj/, 'Appen vet inte om motoroljan är farligt gods. Det beror på flampunkt och innehåll.' + SDS, [], 'ADR-S 2.2.3, 2.2.9'],
  [/^(adblue|ad blue|urea ?lösning)/, 'AdBlue: säkerhetsdatabladet anger att det inte är farligt gods.' + SDS, [], 'Säkerhetsdatablad AdBlue (DCC Energi), avsnitt 14'],
];
const hintFor = q => HINT.find(h => h[0].test(q.trim().toLowerCase()));
function searchAdr(q, limit = 30) {
  q = q.trim().toLowerCase();
  if (!q) return DB.rows.filter(e => DB.names[e.un]).slice(0, limit);
  const kl = q.match(/^klass\s*(\d(?:\.\d)?)$/);
  if (kl) return DB.rows.filter(e => e.c === kl[1] || (e.c === '1' ? (e.cl || '').startsWith(kl[1]) : labelsOf(e)[0] === kl[1])).slice(0, 100);
  const d = q.replace(/^un\s*/, ''), hint = hintFor(q);
  if (hint) return hint[2].flatMap(u => DB.rows.filter(e => e.un === u));
  if (/^\d+$/.test(d)) return DB.rows.filter(e => e.un.startsWith(d) || e.un.includes(d)).slice(0, limit);
  const al = new Set(Object.entries(DB.aliases).filter(([k]) => k.includes(q) || q.includes(k)).flatMap(([, v]) => v));
  const hits = DB.rows.filter(e => al.has(e.un) || (DB.names[e.un] || '').toLowerCase().includes(q) || e.sv.toLowerCase().includes(q));
  // Ordning: ämnet som heter så (eller handelsnamnet) först. "gasol" ska ge gasol, inte diesel (GASOLJA). Samma träffar som förut, bara annan ordning.
  const exakt = new Set(Object.hasOwn(DB.aliases, q) ? DB.aliases[q] : []), start = new Set(Object.entries(DB.aliases).filter(([k]) => q.startsWith(k)).flatMap(([, v]) => v));
  const rank = e => {
    const n = [DB.names[e.un] || '', e.sv].map(x => x.toLowerCase());
    if (exakt.has(e.un)) return -1;
    if (n.some(x => x.startsWith(q) && !/[a-zåäöé0-9]/.test(x[q.length] || ''))) return 0;
    return start.has(e.un) || n.some(x => x.startsWith(q)) ? 1 : al.has(e.un) || DB.names[e.un] ? 2 : 3;
  };
  return hits.map(e => [rank(e), e]).sort((a, b) => a[0] - b[0]).map(x => x[1]).slice(0, limit);
}
// Ett helt UN-nummer: ämnet i tabell A visas före egna artiklar.
const isUn = q => { const m = q.trim().toLowerCase().match(/^(?:un\s*)?(\d{4})$/); return !!m && DB.rows.some(e => e.un === m[1]); };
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
// LQ och EQ: ingen kategori. Tömd förpackning: kategori 4, men kategori 0 är kvar i 0 (ADR-S 1.1.3.6.1, SäkI 13 tabell 2:9).
const howOk = e => ['LQ', 'EQ', 'TOM'].filter(k => !forbidden(e) && !notAdr({ ...e, how: '' }) && (k === 'LQ' ? e.lq : k === 'EQ' ? e.eq : e.c !== '7' && !BAT[e.un]));
function entryOf(i) {
  const e = baseOf(i);
  if (!e || !i.how || !howOk(e).includes(i.how)) return e && i.rn ? { ...e, rn: i.rn } : e;
  return { ...e, ...(i.rn ? { rn: i.rn } : {}), how: i.how, cat: i.how !== 'TOM' ? '' : catOf(e) > 0 || e.un === '3316' ? 4 : e.cat };
}
function baseOf(i) {
  const e = byId(i.id);
  if (e && i.bat === 'farl' && BAT[e.un]) return { ...e, cat: 0 }; // särbestämmelse 677
  if (e && e.un === '3316' && i.fg) return { ...e, cat: { I: 1, II: 2, III: 3 }[i.fg] || 2, pg: i.fg === '-' ? '' : i.fg }; // särbestämmelse 671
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
// Enhet enligt ADR-S 1.1.3.6.3. st i adr.json: L vätska, S fast ämne eller kondenserad gas, A föremål, G komprimerad gas. Saknas st väljer användaren (i.st).
const stOf = i => i.e.c === '1' ? 'X' : i.e.un === '1845' ? 'S' : i.e.un === '3359' ? 'A' : i.e.st || i.st || '';
const act = items => items.filter(i => !notAdr(i.e)); // det som räknas som farligt gods
const unitFor = i => i.e.how === 'LQ' ? 'kg brutto (alla kollin)' : i.e.how === 'EQ' ? 'kollin' : ({ X: 'kg nettoexplosiv', L: 'liter', S: 'kg netto', A: 'kg (föremål)', G: 'liter kärlvolym' })[stOf(i)] || 'kg eller liter?';
const qtyTxt = i => i.e.how === 'TOM' ? 'Tömd' : `${fmt(i.qty)} ${unitFor(i)}`;
const unitShort = (i, en) => ({ L: 'l', S: 'kg', A: 'kg', G: en ? 'l (water capacity)' : 'l (kärlvolym)' })[stOf(i)] || (en ? '(kg or l?)' : '(kg eller l?)');
function calc() {
  const items = S.items.map((i, idx) => ({ ...i, idx, e: entryOf(i) })).filter(i => i.e).map(i => i.e.how === 'TOM' ? { ...i, qty: 0, pcs: 0 } : i);
  const mil = S.mode === 'MIL';
  const points = clean(items.reduce((a, i) => a + ptsOf(i), 0));
  const adr = act(items), gone = S.items.map((i, idx) => ({ ...i, idx })).filter(i => !entryOf(i));
  const hasCat0 = adr.some(i => catOf(i.e) === 0), noCat = adr.filter(i => catOf(i.e) < 0 && !forbidden(i.e));
  const level = S.level === 'FULL' ? 'FULL' : (mil && S.level === 'SPECIAL' ? 'SPECIAL' : 'VALUE');
  const veh = vehOf(S.veh), tank = veh.kind === 'tank' || (mil && veh.kind === 'ibc'); // Civil: IBC är kolli i ADR
  const lvlOver = level !== 'FULL' && (hasCat0 || noCat.length > 0 || tank || points > 1000);
  const forb = items.filter(i => forbidden(i.e)), noQty = adr.filter(i => !(i.qty > 0) && i.e.how !== 'TOM' && i.e.un !== '3509'); // UN 3509: mängden behövs inte (5.4.1.1.19)
  const mix = mixCheck(adr, items.filter(i => i.e.how === 'LQ')), split = S.veh === 'trailer' && mix.conf.length ? splitLoad(items, mix.conf) : null;
  const block = vehBlock(items, S.veh, mix);
  const over = lvlOver || !!block || noQty.length > 0 || gone.length > 0;
  const name = level === 'SPECIAL' ? 'Speciell tillämpning' : level === 'VALUE' ? (mil ? 'Värdeberäknad mängd' : 'Undantag 1.1.3.6') : 'ADR fullt ut';
  const src = block ? block.s : level === 'SPECIAL' ? 'SäkI 13 kap 1 mom 41–43' : level === 'VALUE' ? (mil ? 'SäkI 13 kap 1 mom 44' : tank ? 'ADR-S 1.1.3.6.2' : 'ADR-S 1.1.3.6') : (mil ? 'SäkI 13 kap 1 mom 45' : 'ADR-S 1.1.3.6');
  const reason = block ? blockPre(block) + block.t
    : gone.length ? `${gone.length} artikel i lasten finns inte längre i tabell A. Ta bort den och lägg till rätt UN-nummer.`
    : noQty.length ? `Mängd saknas för ${unqOf(noQty)}. Skriv mängden. Värdet är inte klart.`
    : level === 'FULL' ? 'Du valde ADR fullt ut. Ingen gräns för mängden. Alla krav i ADR gäller.'
    : hasCat0 ? `Lasten har ett ämne i transportkategori 0. Det får inte köras som ${name}. Ta bort det eller välj ADR fullt.`
    : noCat.some(i => i.e.un === '3316') ? 'UN 3316: välj förpackningsgrupp i Räkna. Den bestämmer transportkategorin.'
    : noCat.length ? `${unqOf(noCat)} saknar transportkategori i tabell A. ${name} går inte att räkna. Kontrollera särbestämmelserna i ADR-S 3.3, eller välj ADR fullt.`
    : tank ? `${veh.t}: ${name} gäller inte. Välj ADR fullt.`
    : points > 1000 ? `Värdet ${fmt(points)} är över 1000. Du får inte lasta mer än 1000 med ${name}. Minska lasten eller välj ADR fullt.`
    : items.length && !adr.length ? friText(items) + (items.some(i => SPEC55[i.e.un]) ? ' Se kraven i sammanfattningen.' : '')
    : level === 'SPECIAL' ? `Värdet ${fmt(points)} är högst 1000. Gränsen 1000 gäller Speciell tillämpning A. B har ingen värdegräns. C: högst 60 liter bränsle i dunkar.`
    : `Värdet ${fmt(points)} är högst 1000. ${name} gäller.`;
  const req = [], warn = [];
  const R = (t, s, g) => req.push({ t, s, g }), W = (t, s) => warn.push({ t, s });
  const tankV = veh.kind === 'tank', exc = adr.length > 0 && adr.every(i => EXC7.includes(i.e.un)); // bara undantagna kollin i klass 7 (ADR-S 1.7.1.5, 8.5 S5)
  if (items.length) {
    if (!tankV) R(exc ? 'Märk alla kolli med UN-nummer och avsändarens eller mottagarens namn och adress. Bruttovikt om den är över 50 kg.' : 'Märk och etikettera alla kolli (UN-nummer + etiketter).', exc ? 'ADR-S 5.1.5.4.1' : 'ADR-S 5.2', 'K');
    if (!tankV && adr.length && level !== 'SPECIAL') kolliReq(adr, veh, mil, exc).forEach(([t, s, g]) => R(t, s, g));
    if (!tankV) R('Lastsäkra alla kolli.' + (exc ? '' : ' Var försiktig när ni lastar och lossar, så att kollina inte skadas. Släpa dem inte.'), exc ? 'ADR-S 7.5.11 CV33 (3.1)' : 'ADR-S 7.5.7.1, 7.5.7.3', 'L!'); else if (veh.cont) R('Lastsäkra tankcontainern på fordonet.', 'ADR-S 7.5.7.4', 'L!');
    if (exc || !adr.length || level === 'SPECIAL') R('Transportdokument (fraktsedel / lastlista) med i fordonet.', exc ? 'ADR-S 5.1.5.4.2' : 'ADR-S 5.4.1', 'P');
    else R('Godsdeklaration (transportdokument) i förarhytten. Digital form går bra om den är lika lätt att komma åt som papper.', (mil ? 'SäkI 13 kap 1 mom 40, ' : '') + 'ADR-S 5.4.1, 5.4.0.2, 8.1.2.1 (a)', 'P');
  }
  const slack = () => R(`Brandsläckare: hel plomb, och datum för nästa kontroll får inte ha gått ut.${mil ? ' Kontrollerad inom 1 år.' : ''} Lätt att nå och skyddad mot väder.${mil || level === 'FULL' ? ' Alla i besättningen ska kunna använda den.' : ''}`, [mil && 'SäkI 13 kap 2 mom 40', level !== 'SPECIAL' && 'ADR-S 8.1.4.4, 8.1.4.5' + (level === 'FULL' ? ', 8.3.2' : '')].filter(Boolean).join(', '), 'U');
  if (level !== 'FULL') {
    R('Minst 1 brandsläckare med ABC-pulver, minst 2 kg.', mil ? 'SäkI 13 kap 1 mom 44, kap 2 mom 40' : 'ADR-S 1.1.3.6.2, 8.1.4.2', 'U');
    slack();
    if (!lvlOver) R('Inga orange skyltar på fordonet.', mil ? 'SäkI 13 kap 1 mom 44' : 'ADR-S 1.1.3.6.2', 'U');
    if (mil) R('Föraren: minst utbildning för värdeberäknad mängd. Ta med bevis: förarbevis med "FM FG 1000" eller utbildningsintyg. Behörigheten gäller i 10 år, med minst en repetitionsutbildning under tiden.', 'SäkI 13 kap 1 mom 17, 19, 21, 44', 'F');
    else R('Föraren: utbildning för farligt gods efter sitt ansvar och sina uppgifter. ADR-intyg krävs inte.', 'ADR-S 1.3.1, 1.3.2, 8.2.3', 'F');
    if (mil) R('Skriftliga instruktioner i kontrollboken. Läs dem före transport.', level === 'SPECIAL' ? 'SäkI 13 kap 1 mom 41' : 'SäkI 13 kap 1 mom 44, tabell 2:10', 'P');
    if (mil && level === 'VALUE' && items.some(i => i.e.c === '1')) {
      R('Övervaka uppställt fordon med ammunition.', 'SäkI 13 kap 1 mom 44, tabell 2:10, H SÄK VapAm', 'W');
      R('Täckt fordon eller presenning över lasten.', 'SäkI 13 kap 2 mom 90', 'L');
    }
  } else {
    if (!exc) R('Orange skylt fram och bak (reflekterande).', mil ? 'SäkI 13 kap 2 mom 43' : 'ADR-S 5.3.2', 'U');
    if (!exc) R(`Ta bort eller täck orange skyltar, storetiketter, miljömärken och stora LQ-märken som inte hör till lasten eller till rester av den. Gör det också efter lossningen. Täcker ni en orange skylt ska täckningen tåla brand i 15 minuter.${tankV ? ' Tömd, ej rengjord tank: skyltarna och storetiketterna ska sitta kvar.' : ''}`, (mil ? `SäkI 13 kap 2 mom 50${veh.kind === 'pkg' ? '' : ', 125'}, ` : '') + 'ADR-S 3.4.15, 5.3.1.1.6, 5.3.2.1.8' + (tankV ? ', 5.3.1.6.1, 5.3.2.1.7' : ''), 'U');
    R('Minst 2 brandsläckare med ABC-pulver, varje på minst 2 kg. ' + (S.heavy ? 'Totalt minst 12 kg, varav en på minst 6 kg.' : 'Räkna högsta tillåtna totalvikt för bil och släp tillsammans. Högst 3,5 t: totalt minst 4 kg. Över 3,5 t till och med 7,5 t: totalt minst 8 kg, varav en på minst 6 kg. Över 7,5 t: totalt minst 12 kg, varav en på minst 6 kg.'), (mil ? 'SäkI 13 kap 2 mom 40, ' : '') + 'ADR-S 8.1.4.1', 'U');
    slack();
    R('Utrustning: 1 stoppklots per fordon, 2 varningsanordningar. Per person: varselväst, ficklampa, skyddshandskar, ögonskydd.', mil ? 'SäkI 13 kap 2 mom 41, ADR-S 8.1.5.2' : 'ADR-S 8.1.5.2', 'U');
    const labs = i => { const l = labelsOf(i.e); return l.length ? l : [i.e.c]; }, has = (...x) => adr.some(i => labs(i).some(l => x.includes(l.replace(/^9A$/, '9'))));
    if (adr.some(i => labs(i).some(l => !['1', '1.4', '1.5', '1.6', '2.1', '2.2', '2.3'].includes(l)))) R('Vätska för ögonsköljning.', mil ? 'SäkI 13 kap 2 mom 41, ADR-S 8.1.5.2' : 'ADR-S 8.1.5.2', 'U');
    if (has('2.3', '6.1')) R('Flyktutrustning (mask med filter) för varje person i fordonet.', 'ADR-S 8.1.5.3', 'U');
    if (adr.some(i => !['1', '2'].includes(i.e.c) && labs(i).some(l => ['3', '4.1', '4.3', '8', '9', '9A'].includes(l)))) R('Skyffel, brunnstätning och uppsamlingskärl.', 'ADR-S 8.1.5.3', 'U');
    if (!exc) R('Skriftliga instruktioner i hytten, på ett språk som alla i besättningen kan läsa och förstå. Ny text från 2027. Den gamla får användas till och med 2027-12-31.', 'ADR-S 5.4.3, 1.6.1.58', 'P');
    if (adr.some(i => ['3536', '3563', '3564'].includes(i.e.un))) R('Batterier installerade i lastbärare: orange skylt med farlighetsnummer och UN-nummer även på lastbärarens båda sidor.', 'ADR-S 5.3.2.1.4', 'U');
    if (exc) R('Föraren: utbildning för uppgiften. ADR-intyg krävs inte för undantagna kollin i klass 7.', 'ADR-S 8.2.3, 8.5 S5', 'F');
    else R('Föraren: ADR-intyg. Det gäller i 5 år.' + (mil ? ' Ta också med militärt förarbevis med "FM FG 1000" eller utbildningsintyg.' : ''), mil ? 'SäkI 13 kap 1 mom 19, 22, 45, ADR-S 8.2.2.8.2' : 'ADR-S 8.2.1, 8.2.2.8.2', 'F');
    if (!exc) R('Övningskör inte med fordonet när lasten kräver ADR-intyg.', 'ADR-S bilaga S 10.8', 'F');
    R('Id-handling med foto för varje person i fordonet.', mil ? 'SäkI 13 kap 2 mom 60, ADR-S 1.10.1.4, 8.1.2.1 (d)' : 'ADR-S 1.10.1.4, 8.1.2.1 (d)', 'F');
    R('Stäng av motorn vid lastning och lossning, om den inte behövs för pump eller annan utrustning.', mil ? 'SäkI 13 kap 2 mom 63, ADR-S 8.3.6' : 'ADR-S 8.3.6', 'U');
    if (tank && !block) R(mil ? 'Föraren: ADR-intyget ska ha behörighet för tank.' : 'Föraren: behörighet för tank i ADR-intyget (fast tank över 1 m³, tankcontainer över 3 m³).', mil ? 'SäkI 13 kap 1 mom 38, kap 2 mom 98' : 'ADR-S 8.2.1.3', 'F');
    if (adr.some(i => i.e.c === '1' && (mil || i.e.cl !== '1.4S'))) R('Föraren: ADR-intyget ska ha behörighet för klass 1.', mil ? 'SäkI 13 kap 2 mom 73, ADR-S 8.2.1.4' : 'ADR-S 8.2.1.4', 'F');
    if (adr.some(i => i.e.c === '7' && !['2908', '2909', '2910', '2911'].includes(i.e.un))) R('Föraren: ADR-intyget ska ha behörighet för klass 7.', 'ADR-S 8.2.1.4', 'F');
    if (mil && adr.some(i => i.e.c === '1')) R('Fordonet ska ha dieselmotor.', 'SäkI 13 kap 1 mom 46, kap 2 mom 90', 'U');
    if (adr.some(i => i.e.c === '1')) R('Lås dörrar och luckor till lastutrymmet under transporten.', 'ADR-S 8.5 S1(7)', 'W');
    if (tank && !block && mil && items.some(i => i.e.c === '3')) R('Lastplan för tank med i fordonet.', 'SäkI 13 kap 2 mom 39, 112', 'P');
  }
  if (adr.length && level !== 'SPECIAL') watchReq(adr, veh.kind === 'tank').forEach(([t, s, g]) => R(t, s, g));
  if (adr.length && mil && level !== 'SPECIAL') R('Ställ upp fordonet på en lämplig plats, avskild från huvudvägar och bebyggelse, där allmänheten normalt inte kör eller samlas.', 'SäkI 13 kap 2 mom 57', 'W');
  if (mil && level !== 'SPECIAL' && adr.some(i => i.e.c === '1')) R('Skyddad transport av ammunition, uppehåll över natten: ställ inte upp fordonet vid en drivmedelsanläggning eller ett drivmedelsfordon. Kaserngårdar är oftast olämpliga. Inhägnade garageområden kan vara lämpliga.', 'H SÄK VapAm 5.1.6', 'W');
  if (adr.length) {
    const ex = adr.some(i => i.e.c === '1');
    R(mil ? 'Rök inte och använd inte öppen eld närmare än 15 m från fordonet. Gäller också e-cigaretter.' : ex ? 'Rök inte och använd inte öppen eld i eller nära fordonet. Gäller också e-cigaretter.' : 'Rök inte i eller nära fordonet vid lastning, lossning och annan hantering. Gäller också e-cigaretter.', (mil ? 'SäkI 13 kap 2 mom 56, ' : '') + 'ADR-S 8.3.5' + (ex ? ', 8.5 S1(3), 7.5.11 CV2(2)' : ''), 'F!');
    specialS(adr, level, tankV, mil).forEach(([t, s, g]) => R(t, s, g));
    if (level !== 'SPECIAL' && !exc) kontrollReq(adr, veh, mil).forEach(([t, s, g]) => R(t, s, g));
    if (level !== 'SPECIAL' && !exc && !tankV) packReq(adr.filter(i => i.e.how !== 'TOM'), veh, mil).forEach(([t, s, g]) => R(t, s, g));
    if (tankV) tuReq(adr, veh).forEach(([t, s, g]) => R(t, s, g));
    if (mil && adr.some(i => i.e.c === '1')) {
      R(KLICK, 'SäkI 13 kap 1 mom 35', 'L!');
      R('Lasta inte materiel som kan antända lasten på samma fordon, till exempel heta tältspisar.', 'SäkI 13 kap 1 mom 36', 'L!');
    }
    if (mil) milVarme(adr, level === 'FULL' || lvlOver || tank, veh).forEach(([t, s, g]) => R(t, s, g));
    const hn = adr.filter(i => isHn(i.e) && i.e.how !== 'TOM');
    if (hn.length) R(`${unqOf(hn)}: skriv också handelsnamnet på kollit.${mil && level !== 'SPECIAL' ? ' Det ska också stå i godsdeklarationen.' : ''}`, (mil ? `SäkI 13 kap 2 mom 79${level !== 'SPECIAL' ? ', 84' : ''}, ` : '') + 'ADR-S 3.3 (617)', 'K');
    loadReq(adr, level, veh, mil, exc, exCheck({ items })).forEach(([t, s, g]) => R(t, s, g));
    if (level !== 'SPECIAL') R(RESA + (tankV ? '' : ` Har något läckt ut: rengör ${veh.cont ? 'containern' : 'fordonet'} innan ni lastar igen.`), 'ADR-S 1.4.2.2.4' + (tankV ? '' : ', 7.5.8.1'), 'F!');
  }
  if (level !== 'SPECIAL') {
    const hr = highRisk(adr, level === 'FULL', tankV), h1 = hr.filter(i => i.e.c === '1'), hx = hr.filter(i => i.e.c !== '1');
    if (h1.length && mil && level === 'VALUE') R(`${unqOf(h1)}: SäkI kräver inte skyddsplan vid värdeberäknad mängd. Reglerna för skyddad transport i H SÄK VapAm gäller ändå. Kontrollera dem.`, 'SäkI 13 kap 1 mom 47, kap 2 mom 60', 'W!');
    else if (h1.length) R(`${unqOf(h1)}: gods med hög riskpotential. Skyddsplan krävs. ${stold(mil)}${mil ? ' Skyddad transport i transportnivå 2–4 enligt H SÄK VapAm motsvarar skyddsplanen.' : ''}`, (mil ? 'SäkI 13 kap 2 mom 60, ' : '') + 'ADR-S 1.10.3.1.2, 1.10.3.2, 1.10.3.3' + (level === 'FULL' ? '' : ', 1.1.3.6.2'), 'W!');
    if (h1.length && !mil && level === 'VALUE') R('Id-handling med foto för varje person i fordonet.', 'ADR-S 1.10.1.4, 1.1.3.6.2', 'F');
    if (hx.length) R(`${unqOf(hx)}: gods med hög riskpotential. Skyddsplan krävs. ${stold(mil)} Fråga säkerhetsrådgivaren.`, (mil ? 'SäkI 13 kap 2 mom 60, ' : '') + 'ADR-S 1.10.3.1.2, 1.10.3.2, 1.10.3.3', 'W!');
    const c7 = adr.filter(i => i.e.c === '7' && ![...EXC7, '2912'].includes(i.e.un));
    if (level === 'FULL' && c7.length) R(`${unqOf(c7)}: skyddsplan och stöldskydd för fordon och last krävs om aktiviteten i ett kolli når gränsvärdet (3000 A2, eller tabell 1.10.3.1.3). Appen vet inte aktiviteten. Kontrollera.`, 'ADR-S 1.10.3.1.3, 1.10.3.2, 1.10.3.3', 'W!');
  }
  if (items.length && !adr.length) { req.length = 0; if (!items.some(i => SPEC55[i.e.un] || spOf(i.e) || i.e.how)) R('Lastsäkra godset. ADR ställer inga krav på fordon och förare för den här lasten.', 'ADR-S tabell A', 'L!'); }
  spec55(items).forEach(([t, s, g]) => R(t, s, g));
  spec33(items.filter(i => !i.e.how), tankV, items.filter(i => !i.e.how || i.e.how === 'LQ')).forEach(([t, s, g]) => R(t, s, g));
  howReq(items, adr, veh, mil, req.some(q => /inte tål fukt/.test(q.t))).forEach(([t, s, g]) => R(t, s, g));
  if (mil && items.some(i => i.e.un === '2037' && /F/.test(i.e.cl || ''))) R('UN 2037, engångsbehållare med brandfarlig gas: den får inte sitta på kök eller annan utrustning under transporten. Skydda ventilen. Lägg behållaren i en ytterförpackning, så att den inte kan välta eller falla. Kasta den inte och utsätt den inte för stötar. Hantera tömda som fyllda: samla dem i en ytterförpackning och förvara dem separat. Ta inte med skadade behållare där personal åker.', 'SäkI 13 kap 1 mom 39', 'L!');
  if (level !== 'SPECIAL') docReq(items, adr, level, veh, mil, exc).forEach(([t, s, g]) => R(t, s, g));
  const lq0 = items.filter(i => i.e.how && free(i.e) && !(i.qty > 0));
  if (lq0.length) W(`${unqOf(lq0)}: skriv ${lq0.some(i => i.e.how === 'LQ') ? 'bruttovikten för begränsad mängd. Över 8 ton gäller fler regler' : 'antalet kollin för reducerad mängd. Högst 1000 kollin är tillåtet'}.`, lq0.some(i => i.e.how === 'LQ') ? 'ADR-S 3.4.12, 3.4.14' : 'ADR-S 3.5.5');
  const bat0 = adr.filter(i => BAT[i.e.un] && !i.bat), m363 = items.filter(i => spOf(i.e) === '363'), m1000 = m363.filter(big363);
  if (bat0.length) W(`${unqOf(bat0)}: svara i Räkna om batteriet är skadat eller defekt. Skadade batterier har andra regler. Farligt skadade batterier är transportkategori 0.`, 'ADR-S 3.3 (376, 677)');
  if (m363.some(i => !i.big)) W(`${unqOf(m363.filter(i => !i.big))}: svara i Räkna om ${over1000(m363.filter(i => !i.big))}. Då krävs godsdeklaration.`, 'ADR-S 3.3 (363 l)');
  if (m1000.length) W(`${unqOf(m1000)}, ${over1000(m1000)}: går färden genom en tunnel med restriktion krävs orange skyltar fram och bak, och tunnelkoden gäller (${[...new Set(m1000.map(i => i.e.tun))].join(', ')}).`, 'ADR-S 3.3 (363 l), 5.3.2, 8.6.4');
  if (items.some(i => i.e.c === '1') && items.some(i => spOf(i.e))) W(`${unqOf(items.filter(i => spOf(i.e)))} tillsammans med klass 1: särbestämmelsen har inget förbud mot samlastning, men bränsle och batterier ökar risken. Fråga säkerhetsrådgivare.`, 'ADR-S 3.3 (363, 666)');
  const c1 = class1Div(items);
  const placards = level === 'FULL' && !block ? placardsOf(adr, veh.cont || veh.kind === 'tank') : [];
  if (placards.length) R(`Storetiketter (${placards.join(', ')}) ${veh.cont ? `på ${veh.kind === 'tank' ? 'tankcontainern' : 'containern'}: båda sidor och båda gavlar` : 'på båda sidor och bak'}.`, veh.cont ? 'ADR-S 5.3.1.2, 5.3.1.3' : veh.kind === 'tank' ? 'ADR-S 5.3.1.4.1' : 'ADR-S 5.3.1.1.2, 5.3.1.5', 'U');
  if (c1 && c1.mixed) W(`Klass 1 med olika underklasser (${c1.divs.join(', ')}). Hela lasten räknas och märks som ${c1.div}${c1.grp}.${c1.rule15 ? ' Regel: 1.5D tillsammans med 1.2 räknas som 1.1.' : ' Farligaste underklassen gäller (1.1, 1.5, 1.2, 1.3, 1.6, 1.4).'}`, 'ADR-S 5.3.1.1.2, 7.5.5.2.2');
  const expl = items.filter(i => i.e.c === '1');
  mix.forEach(m => m.bad ? (split && split.ok ? W('Inte på samma fordon: ' + m.t, m.s) : warn.unshift({ t: 'FÖRBJUDET: ' + m.t, s: m.s })) : W(m.t, m.s));
  if (split && split.ok) warn.unshift({ t: `Dela lasten. Förslag: ${splitText(split)} Gör en godsdeklaration för varje fordon.`, s: (mil ? 'SäkI 13 kap 2 mom 54, 91, ' : '') + 'ADR-S 7.5.2.1, 7.5.2.2, 5.4.1.4.2' });
  const exr = exCheck({ items });
  if (level === 'FULL' && exr && !exr.over && exr.iiiOnly && !exr.free) W(`${fmt(exr.kg)} kg explosivämne (${exr.key}): fordonet måste vara EX/III.`, 'ADR-S 7.5.5.2.1');
  const px = perox(adr);
  if (px.l && px.q <= PEROX && px.q * 1.5 > PEROX) W(`${unqOf(px.g)}: högst 20 000 kg får vara på transportenheten. Kontrollera vikten, för appen har mängden i liter.`, 'ADR-S 7.5.5.3, 7.5.11 CV15');
  const bk = tankV || level === 'SPECIAL' ? [] : adr.filter(i => i.e.bk && i.e.how !== 'TOM');
  if (bk.length) W(`${unqOf(bk)}: appen räknar godset som kollin. Den stöder inte bulktransport (löst gods utan förpackning). Då gäller andra regler, och ${mil ? 'värdeberäknad mängd' : 'undantaget 1.1.3.6'} får inte användas.`, 'ADR-S 7.3, 1.1.3.6.2');
  if (expl.length) W('Klass 1: kontrollera transportskydd för ammunition.', 'H SÄK VapAm kap 5');
  const vat = items.filter(i => ['2794', '2795', '2800', '3028'].includes(i.e.un) && !i.e.how);
  if (vat.length) W(`${unqOf(vat)}: ADR gäller inte om batterierna är hela, rena från syra och lut på utsidan, säkrade så att de inte kan flytta sig eller välta (till exempel på pall) och skyddade mot kortslutning. Förbrukade batterier får inte heller läcka. Nya batterier som inte står på pall ska ha handtag eller liknande. Är allt detta uppfyllt: ta bort raden. Annars gäller kraven här.`, (mil ? 'SäkI 13 kap 2 mom 65, ' : '') + 'ADR-S 3.3 (598)');
  const fri = items.filter(i => notAdr(i.e));
  const fri0 = fri.filter(i => !SPEC55[i.e.un] && !spOf(i.e) && !i.e.how);
  if (fri0.length) W(`${unqOf(fri0)} omfattas inte av ADR. Det räknas inte.`, 'ADR-S tabell A');
  if (fri.some(i => i.e.un === '1845')) W('UN 1845 (torris) blir koldioxid: risk för kvävning i fordonet. Räknas inte i värdet, men ADR-S 5.5.3 gäller alltid, också när torris är last.', 'ADR-S 5.5.3.1.1');
  if (fri.some(i => i.e.un === '3359')) W('UN 3359: giftig gas kan finnas kvar i lastbäraren. Räknas inte i värdet, men ADR-S 5.5.2 gäller alltid.', 'ADR-S 5.5.2.1.1');
  const noK = noCat.filter(i => i.e.un !== '3316');
  if (noK.length < noCat.length) W('UN 3316: välj förpackningsgrupp i Räkna. FG I är kategori 1, FG II är 2, FG III är 3. Utan förpackningsgrupp: kategori 2.', 'ADR-S 3.3 (671)');
  if (noK.length) W(`${unqOf(noK)} saknar transportkategori. Kontrollera särbestämmelserna i ADR-S 3.3. De säger om och hur ADR gäller.`, 'ADR-S tabell A kolumn 6 och 15');
  gone.forEach(i => warn.unshift({ t: `Artikeln ${i.name ? `"${i.name}" ` : ''}finns inte längre i tabell A (rad ${i.id}). Den räknas inte. Ta bort den i Räkna och lägg till rätt UN-nummer.`, s: 'ADR-S tabell A' }));
  if (mil && level === 'SPECIAL') {
    W('Speciell tillämpning A gäller bara när trupp har med farligt gods för övning eller strid, eller inom avspärrat övningsområde. Är syftet att transportera farligt gods får A inte användas. Välj då värdeberäknad mängd eller ADR fullt.', 'SäkI 13 kap 1 mom 41');
    const l3 = clean(adr.filter(i => i.e.c === '3').reduce((a, i) => a + i.qty, 0));
    if (l3 > 60) W(`${fmt(l3)} liter brandfarlig vätska: Speciell tillämpning C gäller inte. C tillåter högst 60 liter i dunkar per transportenhet.`, 'SäkI 13 kap 1 mom 43');
  }
  if (level !== 'FULL' && S.mode === 'MIL' && adr.some(i => MIL0.includes(i.e.un))) W('UN 2810 och UN 2927 får inte köras som värdeberäknad mängd i Försvarsmakten. Fråga säkerhetsrådgivare.', 'SäkI 13 kap 1 mom 44, tabell 2:9');
  if (items.some(i => i.e.c === '1' && !i.e.cl)) W('Klass saknas för UN 0190. Samlastning och storetiketter kontrolleras inte. Kontrollera klassen.', 'ADR-S 2.2.1');
  items.filter(i => i.acl).forEach(i => W(`${i.name}: listan anger ${i.acl}, men du valde ${i.e.cl || 'klass ' + i.e.c} (UN ${i.e.un}). Kontrollera märkningen på kollit.`, 'ADR-S tabell A'));
  if (noQty.length) warn.unshift({ t: `Mängd saknas för ${unqOf(noQty)}.`, s: 'ADR-S 1.1.3.6.3, 5.4.1.1.1' });
  if (block && block.k !== 'mix') warn.unshift({ t: blockPre(block) + block.t, s: block.s });
  if (!DB.tank) warn.unshift({ t: 'Tankdata saknas. Appen kan inte kontrollera tank. Tryck på Uppdatera.', s: 'ADR-S 7.4.1' });
  if (lvlOver && !block) warn.unshift({ t: `Lasten får inte köras som ${name}. ${(tank || noCat.length) && !hasCat0 && points <= 1000 ? 'Välj ADR fullt.' : 'Minska lasten eller välj ADR fullt.'}`, s: src });
  if (tank && level !== 'FULL') W(mil ? 'Tank och fordonsburen tankutrustning (IBC): värdeberäknad mängd gäller inte.' : 'Tank: undantaget 1.1.3.6 gäller bara kollin.', mil ? 'SäkI 13 kap 1 mom 44, kap 2 mom 100' : 'ADR-S 1.1.3.6.2');
  const tun = level === 'FULL' && !block ? tunnelOf(adr.length ? [...adr, ...m1000] : adr, veh.kind === 'tank') : null;
  if (tun) W(tun.ban ? `Tunnelkod för hela lasten: ${tun.code}. Förbjudet att köra i tunnel av kategori ${tun.ban}.${tun.all.length > 1 ? ` Koder i lasten: ${tun.all.join(', ')}. Den strängaste gäller.` : ''}` : lqKg(items) > 8000 ? 'Godset utanför LQ har ingen tunnelrestriktion. Men LQ är över 8 ton: har transportenheten totalvikt över 12 ton är tunnlar i kategori E förbjudna.' : 'Ingen tunnelrestriktion för lasten.', 'ADR-S 8.6.3.2, 8.6.4');
  if (level === 'FULL' && adr.some(i => ['2919', '3331'].includes(i.e.un))) W('UN 2919 och 3331: tunnlar kan ha egna restriktioner i den särskilda överenskommelsen.', 'ADR-S 8.6.3.1');
  const res = { items, points, level, name, src, reason, req, warn, placards, over, lvlOver, block, split, mix, gone, stop: block ? block.stop : gone.length ? 'En artikel finns inte längre i tabell A. Ta bort den i Räkna.' : items.length && !adr.length && !m1000.length ? friText(items) + (m363.some(i => !i.big) ? ` Godsdeklaration krävs om ${over1000(m363.filter(i => !i.big))}. Svara i Räkna.` : items.some(i => SPEC55[i.e.un]) ? ' Formuläret för godsdeklaration används inte. Uppgifterna som ska stå i en handling finns i sammanfattningen.' : ' Godsdeklaration behövs inte.') : noQty.length ? 'Mängd saknas. Skriv mängden i Räkna.' : '', c1, labels: [...new Set(items.filter(i => !spOf(i.e) && !free(i.e)).flatMap(i => labelsOf(i.e)))] };
  signReq(res);
  return res;
}

// Grupper för kraven. Varje rad har en kod: bokstaven är gruppen, "!" är en viktig rad ("Viktigt för lasten"). En rad utan känd kod hamnar i "Övrigt", som alltid syns.
const GRP = { U: 'Åtgärder på fordonet', '!': 'Viktigt för lasten', F: 'Föraren', W: 'Övervakningsregler', P: 'Papper', T: 'Tanken', L: 'Lastning och lossning', K: 'Kollin och märkning' };
const grpOf = ({ g = '' }) => (g[1] === '!' && GRP[g[0]] ? '!' : g.length === 1 && g !== '!' && GRP[g] ? g : '');
function reqGroups(req) {
  const of = grpOf, ks = Object.keys(GRP);
  let n = 0;
  return [...ks, ''].map(k => ({ k, t: GRP[k] || 'Övrigt', show: !k, rows: req.filter(q => of(q) === k).sort((a, b) => ks.indexOf((a.g || '')[0]) - ks.indexOf((b.g || '')[0])).map(q => ({ ...q, n: ++n })) })).filter(x => x.rows.length);
}
// Strängaste tunnelkoden för hela lasten (ADR-S 8.6.3.2, 8.6.4). Första bokstaven: tank, eller över 1000/5000 kg netto explosivt. Andra: övrigt.
const TUNN = ['B', 'B1000C', 'B/D', 'B/E', 'C', 'C5000D', 'C/D', 'C/E', 'D', 'D/E', 'E'];
function tunnelOf(items, tank) {
  const nem = clean(items.filter(i => i.e.c === '1').reduce((a, i) => a + i.qty, 0)), all = TUNN.filter(c => items.some(i => i.e.tun === c));
  if (!all.length) return items.length ? { ban: '' } : null;
  const first = c => { const [a, b] = [c[0], c.slice(-1)]; return c === 'B1000C' ? (nem > 1000 ? a : b) : c === 'C5000D' ? (nem > 5000 ? a : b) : c.includes('/') ? (tank ? a : b) : a; };
  const min = all.map(first).sort()[0], L = 'BCDE'.slice('BCDE'.indexOf(min)).split('');
  return { code: all.find(c => first(c) === min), all, ban: L.length > 1 ? L.slice(0, -1).join(', ') + ' och ' + L[L.length - 1] : L[0] };
}
const EXC7 = ['2908', '2909', '2910', '2911'];
// Fler S-koder i kolumn 19 (sk i adr.json, ADR-S 8.5). S2(1) och S4 gäller också vid 1.1.3.6 (1.1.3.6.2).
function specialS(items, level, tank, mil) {
  const out = [], g = n => items.filter(i => (i.e.sk || []).includes(n)), full = level === 'FULL';
  if (g(2).length && !tank) out.push(['Täckt fordon: gå bara in i lastutrymmet med en lampa som inte kan antända ångor eller gas.', (mil ? 'SäkI 13 kap 2 mom 56, ' : '') + 'ADR-S 8.5 S2(1)', 'F!']);
  if (g(2).length && tank && full) out.push(['Jorda fordonet innan tanken fylls eller töms. Begränsa fyllningshastigheten.' + (mil ? '' : ' Förbränningsvärmare (till exempel dieselvärmare) är förbjuden vid lastning och lossning och på lastningsplatser.'), mil ? 'SäkI 13 kap 2 mom 127, ADR-S 8.5 S2(3)' : 'ADR-S 8.5 S2(2), S2(3)', 'T!']);
  if (mil && full && vehOf(S.veh).kind === 'ibc' && g(2).length) out.push(['FoBu: koppla ihop IBC-behållaren och fyllningssystemet elektriskt före fyllning och tömning. Begränsa fyllningshastigheten.', 'SäkI 13 kap 2 mom 127', 'L!']);
  if (mil && full && vatTank(items, vehOf(S.veh))) out.push(
    ['Fyllning och tömning: lämna inte fordonet utan tillsyn. Kontrollera att varan är rätt. Hindra spill. Arbetet ska snabbt kunna avbrytas. Kontrollera före avfärd att slangar och rör är tömda.', 'SäkI 13 kap 2 mom 127', 'L!'],
    ['Drivmedelsfordon: ta med märkmaterielsats enligt TO MF DRIVMAT 700-016143.', 'SäkI 13 kap 2 mom 102', 'U']);
  if (g(4).length && level !== 'SPECIAL') out.push([`${unqOf(g(4))}: temperaturkontroll krävs eller kan krävas. Kontrollera kontrolltemperatur och nödtemperatur. Skydda lasten mot sol och värme.`, 'ADR-S 8.5 S4, 7.1.7', 'L!']);
  if (!full) return out;
  const s9 = [...g(9)], q8 = clean(g(8).reduce((a, i) => a + i.qty, 0));
  // S8 gäller över 2000 kg. En vätska kan väga mer än 1 kg per liter.
  if (s9.length) out.push([`${unqOf(s9)}: stanna så långt möjligt inte för service nära bebodda eller besökta platser. Längre stopp där kräver medgivande från behörig myndighet.`, 'ADR-S 8.5 S9', 'W']);
  if (q8 > 2000 || (g(8).some(i => stOf(i) !== 'S') && q8 * 3 > 2000)) out.push([`${unqOf(g(8))} över 2000 kg: stanna så långt möjligt inte för service nära bebodda eller besökta platser. Längre stopp där kräver medgivande från behörig myndighet.${q8 > 2000 ? '' : ' Kontrollera vikten, för appen har mängden i liter.'}`, 'ADR-S 8.5 S8', 'W']);
  if (g(10).length) out.push([`${unqOf(g(10))}: april till oktober, skydda kollina mot solen när fordonet står uppställt.`, 'ADR-S 8.5 S10', 'L!']);
  return out;
}
const stold = mil => `Stöldskydd för fordon och last${mil ? ' (larm och system för övervakning)' : ''} ska finnas, vara inkopplat och fungera.`;
// Sprängämnen där handelsnamnet också ska anges (särbestämmelse 617, SäkI 13 kap 2 mom 79 och 84).
const isHn = e => ['0081', '0082', '0083', '0084', '0241', '0331', '0332'].includes(e.un);
// Brandfarlig vätska i tank, tankcontainer eller fordonsburen tankutrustning (IBC).
const vatTank = (items, veh) => veh.kind !== 'pkg' && items.some(i => labelsOf(i.e).includes('3'));
// Uppvärmning av fordonet (SäkI 13 kap 1 mom 37, kap 2 mom 93 och 128). over: mer än värdeberäknad mängd, eller tank.
function milVarme(items, over, veh) {
  const c1 = items.some(i => i.e.c === '1'), v3 = vatTank(items, veh), F = 'Förbränningsvärmare (till exempel dieselvärmare) är förbjuden vid lastning och lossning och på lastningsplatser.';
  if (over && (c1 || v3)) return [[`Värm fordonet bara med elektrisk motorvärmare. ${F}`, `SäkI 13 kap 1 mom 37, kap 2 mom ${[c1 && '93', v3 && '128'].filter(Boolean).join(', ')}`, 'F!']];
  return [[`${F} ${over ? 'Värm inte fordonet med blåslampa.' : 'Blåslampa är bara tillåten med Motorvärmare 271. Lämna den inte utan bevakning, och ha en brandsläckare framme.'}`, 'SäkI 13 kap 1 mom 37' + (c1 ? ', kap 2 mom 93' : ''), 'F!']];
}
const KLICK = 'Klickad eller skadad ammunition: lasta den inte som vanlig ammunition. Den får bara köras från skjutplatsen till närmaste lämpliga plats för förvaring eller destruktion, och bara om allt är gjort så att det är helt säkert. Utanför övnings- eller skjutfält: tillstånd av HKV i samråd med MSB (nu MCF). Finkalibrig: enligt MSB:s tillstånd. OXA: rör den inte. Reglerna finns i H Am- och minröj.';
// Kontroll före lastning: handlingar, fordon, tank, IBC och kollin.
const RESA = 'Ser ni ett fel under resan som kan påverka säkerheten, till exempel läckage eller lös last: stanna så snart det går på en säker plats. Kör vidare först när felet är rättat, eller när myndigheten har gett tillstånd.';
const UTG = 'Avfall efter datumet: välj Avfall och att kontrollen har gått ut i godsdeklarationen.';
function kontrollReq(items, veh, mil) {
  const out = [], P = (t, s, g) => out.push([t, s, g]), m = (mom, s) => (mil ? `SäkI 13 kap 1 mom ${mom}, ` : '') + s, full = items.some(i => i.e.how !== 'TOM');
  P(`Före lastning: kontrollera handlingarna, fordonet${veh.cont ? ', containern' : ''} och utrustningen. ${veh.kind === 'tank' ? 'Titta efter skador och läckage.' : `Titta på ${veh.cont ? 'containern' : 'fordonet'} både invändigt och utvändigt: inga skador och inga rester som kan reagera med lasten.`} Fordonet får inte bli överlastat. Är något fel: lasta inte. Kontrollera igen före lossning, och lossa inte om ett fel påverkar säkerheten.`, (mil ? 'SäkI 13 kap 2 mom 51, ' : '') + 'ADR-S 7.5.1.2, 7.5.1.3, 1.4.2.2.1', 'U');
  if (veh.cont) P(`${veh.kind === 'tank' ? 'Tankcontainern' : 'Containern'} ska vara godkänd enligt CSC eller UIC, om de reglerna gäller den. En container som är godkänd enligt CSC har en skylt.`, 'ADR-S 7.1.3', 'U');
  if (veh.kind === 'tank') {
    if (full) {
      P('Kontrollera att tanken är godkänd för ämnet. Se tankens skylt och handlingar. Appen vet bara om ämnet får vara i tank.', 'ADR-S 4.3.2.1.5' + (veh.cont ? ', 4.2.5.1.1' : ''), 'T!');
      if (new Set(items.map(i => i.e.id + (i.tech || ''))).size > 1) P(`Olika ämnen i tanken: ämnen som kan reagera farligt med varandra får inte vara i samma tankfack eller i tankfack bredvid varandra. Fråga avsändaren. Bredvid varandra går bra om väggen mellan facken är minst lika tjock som tankskalet, eller om ett tomt fack eller tomt utrymme är mellan dem.${veh.cont ? ' UN-tank: där räcker det inte med en tjock vägg.' : ''}`, 'ADR-S 4.3.2.3.6' + (veh.cont ? ', 4.2.1.6' : ''), 'T!');
      P(`Kontrollera datum för nästa kontroll på tankens skylt. Har datumet gått ut: fyll inte tanken. Längsta tid mellan kontroller: ${veh.cont ? '5 år, och täthet 2½ år' : '6 år, och täthet 3 år'}.`, m(33, `ADR-S 4.3.2.3.7, 6.8.2.4.2, 6.8.2.4.3${veh.cont ? ', 6.7.2.19' : ''}`), 'T');
      P(`Fylldes tanken före datumet? Då får den köras högst 1 månad efter datumet om nästa kontroll är den återkommande, och högst 3 månader om den är den mellanliggande (täthet). Till bortskaffande eller återvinning: högst 3 månader.${veh.cont ? ' UN-tank: högst 3 månader, och högst 6 månader till bortskaffande eller återvinning.' : ''} ${UTG}`, `ADR-S 4.3.2.3.7${veh.cont ? ', 6.7.2.19.6.1' : ''}, 5.4.1.1.11`, 'T');
      P('Efter fyllning: kontrollera att alla ventiler och lock är stängda, att inget läcker och att inget ämne finns på utsidan. Sitter flera ventiler efter varandra: stäng den som är närmast ämnet först.', 'ADR-S 4.3.2.3.3, 4.3.2.3.4, 4.3.2.3.5', 'T!');
      const un = veh.cont ? items.filter(i => /U/.test(i.e.tk || '') && i.e.how !== 'TOM') : [], g2 = un.filter(i => i.e.c === '2'), ky = g2.filter(i => /^3/.test(i.e.cl || '')), k8 = un.filter(i => i.e.c === '8');
      if (un.length) P(`UN-tank: blockera gaffeltunnlarna när tanken är fylld, om tanken inte är gjord så att det inte behövs.${k8.length ? ` ${unqOf(k8)}: tryckavlastningen ska kontrolleras minst en gång per år.` : ''}${ky.length ? ` ${unqOf(ky)}: ska tanken lastas om, mellanlagras eller fortsätta med båt eller tåg, så ska hålltiden vara beräknad för resan och stå på tanken. Resan får inte ta längre tid än hålltiden, också med förseningar.` : ''}`, 'ADR-S ' + [un.length > g2.length && '4.2.1.9.7', k8.length && '4.2.1.17.1', g2.length > ky.length && '4.2.2.9', ky.length && '4.2.3.7, 4.2.3.8 (e), (f), 4.2.3.9'].filter(Boolean).join(', '), 'T');
    } else P('Har datum för tankens kontroll gått ut? Tömd, ej rengjord tank får då bara köras till kontroll. Välj det i godsdeklarationen.' + (veh.cont ? ' UN-tank: texten behövs inte.' : ''), 'ADR-S 4.3.2.3.7, 4.3.2.4.4, 5.4.1.1.6.4' + (veh.cont ? ', 6.7.2.19.6.1 (a)' : ''), 'T');
    return out;
  }
  const brg = items.filter(i => isBrg(i.e)), bk = brg.filter(i => isFlaska(i.e)), bf = brg.filter(i => !isFlaska(i.e));
  P('Kontrollera att kollina är hela, rena och täta. Lasta inte kollin som är skadade eller läcker.' + (bf.length ? ' De får bara köras i en godkänd bärgningsförpackning, eller i en större, lämplig och godkänd förpackning.' : '') + (bk.length ? ' Skadade gasflaskor får bara köras i ett godkänt bärgningstryckkärl.' : '') + (brg.length ? ` På ${[bf.length && 'bärgningsförpackningen', bk.length && 'bärgningstryckkärlet'].filter(Boolean).join(' och ')} ska det stå "BÄRGNING" med minst 12 mm höga bokstäver.` : '') + (brg.length && full ? ' Välj det i godsdeklarationen.' : ''), (brg.length && mil ? 'SäkI 13 kap 2 mom 32, ' : '') + 'ADR-S 1.4.2.2.1 c' + (brg.length ? ', 5.2.1.3' : '') + (items.some(i => !['2', '6.2', '7'].includes(i.e.c)) ? ', 4.1.1.9' : '') + (bf.length ? ', 4.1.1.19' : '') + (bk.length ? ', 4.1.1.20' : ''), 'L!');
  const gas = items.filter(i => isFlaska(i.e)), kryo = gas.filter(i => isKryo(i.e)), fl = gas.filter(i => !isKryo(i.e)), opp = kryo.filter(i => OPPEN.includes(i.e.un));
  if (fl.length) {
    P(`${unqOf(fl)}, gasflaskor och andra tryckkärl: ventilerna ska vara stängda under hela transporten. Skydda ventilerna med skyddskåpa, krage, ram eller låda, om de inte är gjorda för att tåla skador. Flaskpaket: ventilerna på de enskilda flaskorna får ibland vara öppna, se 4.1.6.5.`, 'ADR-S 4.1.6.5, 4.1.6.8', 'L!');
    P(`${unqOf(fl)}: märkningen på kärlet ska gå att läsa, också datum för återkommande kontroll. Har datumet gått ut: fyll inte kärlet. Det får då bara köras till kontroll, bortskaffning eller återvinning.${fl.some(i => i.e.c === '2' && i.e.how !== 'TOM') ? ' Välj det i godsdeklarationen (klass 2).' : ''}`, 'ADR-S 4.1.6.10, 4.1.6.13 d' + (fl.some(i => i.e.c === '2') ? ', 5.4.1.2.2 b' : ''), 'K');
  }
  const eng = fl.filter(i => i.e.how !== 'TOM'), far = eng.filter(i => labelsOf(i.e).some(l => ['2.1', '2.3'].includes(l)));
  if (eng.length) P(`Engångsflaskor (gasflaskor som inte får fyllas igen): kör dem i en ytterförpackning, till exempel en låda.${far.length ? ` ${unqOf(far)}: högst 1,25 liter per engångsflaska.` : ''}${far.some(i => labelsOf(i.e).includes('2.3')) ? ' Mycket giftig gas (LC50 högst 200 ml/m³) får inte vara i engångsflaska.' : ''}`, 'ADR-S 4.1.6.9', 'K');
  if (kryo.length) P(`${unqOf(kryo)}, kyld gas i slutna kryokärl: ventilerna ska vara stängda och skyddade mot skador. Stäng inte av tryckavlastningen. Kontrollera datum för återkommande kontroll.`, 'ADR-S 4.1.6.5, 4.1.6.8, 4.1.4.1 P203 (6), (8)', 'L!');
  if (opp.length) P(`${unqOf(opp)} i öppna kryokärl (högst 450 liter): gasen ska kunna komma ut. Täta inte öppningen. Håll kärlet upprätt.`, 'ADR-S 4.1.4.1 P203 (öppna kryokärl 2, 7, 8)', 'L!');
  const slutna = kryo.filter(i => !OPPEN.includes(i.e.un));
  if (slutna.length) P(`${unqOf(slutna)}: får inte vara i öppna kryokärl.`, 'ADR-S 4.1.4.1 P203', 'K!');
  const pl = items.filter(i => ['3', '4.1', '4.2', '4.3', '5.1', '5.2', '6.1', '8', '9'].includes(i.e.c) && stOf(i) !== 'A' && !BAT[i.e.un] && !P200X.includes(i.e.un));
  if (pl.length) P('Dunkar och fat av plast, och IBC-behållare av plast: högst 5 år från tillverkningen, om inte en kortare tid gäller. Titta på märkningen.', 'ADR-S 4.1.1.15', 'K');
  if (pl.some(i => /I/.test(i.e.tk || ''))) P(`${veh.kind === 'ibc' ? 'FoBu och andra IBC-behållare' : 'IBC-behållare'}: kontrollera datum för senaste kontroll. Är den äldre än 2½ år: fyll inte behållaren. Fylldes den innan tiden gick ut får den köras i högst 3 månader till, eller högst 6 månader till bortskaffande eller återvinning. Tömd behållare får köras till kontroll. ${UTG}`, m(32, 'ADR-S 4.1.2.2, 5.4.1.1.11'), 'K');
  const ibc = pl.filter(i => /I/.test(i.e.tk || '')), stat = [ibc.some(i => stOf(i) === 'L' && labelsOf(i.e).includes('3')) && 'vätska som har flampunkt högst 60 °C', ibc.some(i => stOf(i) === 'S' && i.e.c !== '5.1') && 'pulver som kan ge dammexplosion'].filter(Boolean);
  if (stat.length) P(`IBC-behållare med ${stat.join(' eller ')}: hindra farlig statisk elektricitet, till exempel när ni fyller och tömmer.`, 'ADR-S 4.1.2.1', 'L!');
  return out;
}
// Tryckkärl: gas i klass 2 (inte aerosoler, föremål och prov) och ämnen i andra klasser med P200 (4.1.6). OPPEN: gaser som får vara i öppna kryokärl (P203).
const P200X = ['1051', '1052', '1745', '1746', '2495'], OPPEN = ['1913', '1951', '1963', '1970', '1977', '2591', '3136', '3158'];
const isFlaska = e => (e.c === '2' && /^[1-489]/.test(e.cl || '')) || P200X.includes(e.un), isKryo = e => e.c === '2' && /^3/.test(e.cl || '');
const isBrg = e => !['1', '6.2', '7'].includes(e.c) && !BAT[e.un]; // bärgningsförpackning (4.1.1.19) och bärgningstryckkärl (4.1.1.20)
// Märkning och etiketter på kollin (kap 5.2) och overpack (5.1.2). Gäller också vid 1.1.3.6. exc: bara undantagna kollin i klass 7 (1.7.1.5.1).
function kolliReq(items, veh, mil, exc) {
  const out = [], P = (t, s, g) => out.push([t, s, g]), sm = (mom, s) => (mil ? `SäkI 13 kap 2 mom ${mom}, ` : '') + s;
  const OP = 'Flera kollin i en enhet, till exempel en inplastad pall eller en låda, är en overpack. Syns inte märkningen på alla kollin utifrån: skriv "OVERPACK" på utsidan med minst 12 mm höga bokstäver, och ';
  if (exc) { P(OP + 'sätt dit UN-numret.', 'ADR-S 5.1.2.1, 1.7.1.5.1', 'K'); return out; }
  // UN 3373 har ett eget märke (P650), se spec33. FoBu är en IBC-behållare över 450 liter, inte ett vanligt kolli.
  const full = items.filter(i => i.e.how !== 'TOM' && i.e.un !== '3373'), g = f => full.filter(f), lost = i => veh.kind !== 'ibc' || !inTank(i.e, 'fobu'), c1 = g(i => i.e.c === '1'), c7 = g(i => i.e.c === '7' && !EXC7.includes(i.e.un)), fl = g(i => i.e.c === '2' && isFlaska(i.e)), an = g(i => !isFlaska(i.e)), env = g(isEnv);
  const stor = an.some(i => i.e.c !== '7'), sma = [an.some(lost) && 'kollin på högst 30 liter eller 30 kg', full.some(i => isFlaska(i.e)) && 'gasflaskor på högst 60 liter'].filter(Boolean); // stor: får vara i IBC-behållare eller storförpackning
  if (full.length) P(`UN-numret ska vara minst 12 mm högt.${sma.length ? ` På ${sma.join(' och ')} räcker 6 mm.` : ''}${an.some(lost) ? ' På kollin på högst 5 liter eller 5 kg räcker det att det går att läsa.' : ''} Etiketterna ska vara minst 100 × 100 mm och sitta bredvid varandra på samma sida.${full.some(lost) ? ' Är kollit för litet får de vara mindre.' : ''}${fl.length ? ' Gasflaskor i klass 2: om formen kräver det får mindre etiketter sitta på flaskans övre del.' : ''} Täck inte märkning och etiketter.${stor ? ` IBC-behållare över 450 liter${veh.kind === 'ibc' ? ' (också FoBu)' : ''} och storförpackningar: märkning och etiketter på två motsatta sidor.` : ''}${mil && full.some(i => i.e.c === '3' && lost(i)) ? ' Jeepdunkar i Sverige: etiketterna får sitta i snöre och vara minst 50 × 50 mm.' : ''}`, sm(stor ? '23, 25, 26' : '23, 25', 'ADR-S 5.2.1.1, 5.2.2.1.6, 5.2.2.2.1.1' + (fl.length ? ', 5.2.2.2.1.2' : '') + (stor ? ', 5.2.1.4, 5.2.2.1.7' : '')), 'K');
  if (env.length) P(`${unqOf(env)}, miljöfarligt: sätt miljömärket (fisk och träd) bredvid UN-numret.${env.some(lost) ? ' Det behövs inte om varje innerförpackning, eller varje förpackning utan innerförpackning, har högst 5 liter eller 5 kg.' : ''}`, sm(25, 'ADR-S 5.2.1.8.1, 5.2.1.8.2'), 'K');
  if (c1.length) P(`${unqOf(c1)}: skriv också det officiella namnet på kollit, samma namn som i godsdeklarationen. Etiketten ska visa riskgrupp och samhanteringsgrupp, till exempel 1.1D. I Sverige räcker svenska. Utomlands: också på engelska${mil ? '' : ', franska eller tyska'}.`, sm('79, 80', 'ADR-S 5.2.1.5, 5.2.2.2.1.4, bilaga S 10.4'), 'K');
  if (fl.length) P(`${unqOf(fl)}, kärl som får fyllas igen: UN-nummer, gasens namn och år för nästa kontroll ska stå på kärlet. Kondenserad gas, och gas som fylls efter vikt: också tomvikt och högsta fyllningsvikt, eller bruttovikt.`, sm(28, 'ADR-S 5.2.1.6'), 'K');
  if (c7.length) P(`${unqOf(c7)}: på kollit ska det också stå avsändarens eller mottagarens namn och adress, godsets namn och typ av kolli, till exempel "TYP A". Över 50 kg: också högsta tillåtna bruttovikt. Sätt etikett 7A, 7B eller 7C på två motsatta sidor, med innehåll och aktivitet, och transportindex på 7B och 7C. Klyvbart (fissilt) gods: också etikett 7E med kriticitetssäkerhetsindex.`, 'ADR-S 5.2.1.7.1–5.2.1.7.5, 5.2.2.1.11', 'K');
  if (items.some(i => lost(i) && (i.e.how !== 'TOM' || !KATA.includes(i.e.un)))) P(OP + 'sätt dit UN-nummer, etiketter och andra märken för varje sorts gods. Har kollina riktningspilar: ställ dem med pilarna uppåt, och visa pilarna på två motsatta sidor. Gods som inte får lastas tillsammans får inte heller vara i samma overpack.', sm(29, 'ADR-S 5.1.2.1, 5.1.2.3, 5.1.2.4'), 'K');
  return out;
}
// Förpackning, IBC och stapling (pi i adr.json, ADR-S 4.1.1.3, 4.1.4, 7.5.7).
function packReq(items, veh, mil) {
  const out = [], P = (t, s, g) => out.push([t, s, g]), g = (...k) => items.filter(i => k.some(x => pi(i.e, x))), kolli = items.filter(i => veh.kind !== 'ibc' || !inTank(i.e, 'fobu')), sm = (mom, s) => (mil ? `SäkI 13 kap 2 mom ${mom}, ` : '') + s;
  const all = items.filter(i => !['2', '6.2', '7'].includes(i.e.c) || [...KATA, '1950'].includes(i.e.un)).filter(i => !P200X.includes(i.e.un)), katA = items.filter(i => KATA.includes(i.e.un));
  if (all.length) P(`${STANG[0].toUpperCase() + STANG.slice(1)} Slaget av förpackning, till exempel fat, låda eller säck, ska vara tillåtet för godset. Det står i tabell A kolumn 8 och i 4.1.4.`, sm('19', 'ADR-S 4.1.1.1, 4.1.1.2, 4.1.3.7'), 'K');
  const fast = all.filter(i => stOf(i) === 'S' && !['1', '2'].includes(i.e.c));
  if (fast.length) P(`${unqOf(fast)}: är smältpunkten högst 45 °C kan ämnet bli flytande på vägen. Använd då inte låda, säck eller fat av papp eller plywood som enda förpackning. Använd inte heller storsäck, storförpackning av mjuk plast, eller IBC-behållare av trä, av papp eller med innerbehållare av mjuk plast. Några integrerade förpackningar (kärl av plast eller glas i ett ytterhölje) är också förbjudna, se 4.1.3.4.${fast.some(i => i.e.pg === 'I') ? ' FG I: ingen IBC-behållare, och fat eller dunk med avtagbart lock bara om de är godkända för vätska i FG I.' : ''} Smältpunkten står i säkerhetsdatabladet.`, 'ADR-S 4.1.3.4', 'K');
  if (katA.length) P(`${unqOf(katA)}: lägg en innehållsförteckning mellan sekundärförpackningen och ytterförpackningen. Är ämnet okänt, men kan höra till kategori A: skriv "Misstanke om smittförande ämne i kategori A" inom parentes efter namnet i den. Tömd förpackning: ${DESINF}`, 'ADR-S 4.1.8.3, 4.1.8.4', 'K');
  const typ = kolli.filter(i => ['I', 'II', 'III'].includes(i.e.pg) && !['1', '2', '6.2', '7'].includes(i.e.c) && stOf(i) !== 'A' && i.e.un !== '3509' && !P200X.includes(i.e.un)), fg = f => typ.filter(i => i.e.pg === f);
  if (typ.length) P(`Förpackningen ska vara typgodkänd (UN-märkt) för rätt förpackningsgrupp. ${[['I', 'X'], ['II', 'X eller Y'], ['III', 'X, Y eller Z']].filter(([f]) => fg(f).length).map(([f, b]) => `${unqOf(fg(f))} (FG ${f}): märkt ${b}.`).join(' ')} Några ämnen har egna undantag i 4.1.4.`, sm('20, 22', 'ADR-S 4.1.1.3, 6.1.3.1'), 'K');
  const t2 = kolli.filter(i => i.e.c === '1' || isSR(i.e)), t1 = t2.filter(i => i.e.c === '1'), sr = t2.filter(i => i.e.c !== '1');
  if (t1.length) P(`${unqOf(t1)}: förpackningen ska vara typgodkänd (UN-märkt) och märkt X eller Y. Undantag: stora, robusta militära föremål som får köras utan förpackning, förpackning som myndigheten har godkänt (P101) och gammalt gods (välj 1990–1996${mil ? ' eller före 1990' : ''} i godsdeklarationen).`, sm('20, 22', 'ADR-S 4.1.1.18, 4.1.5.5, 4.1.5.15, 4.1.5.18, 1.6.1.4' + (mil ? ', 1.6.1.3' : '')), 'K');
  if (sr.length) P(`${unqOf(sr)}: förpackningen ska vara typgodkänd (UN-märkt) och märkt X eller Y.${sr.some(i => stOf(i) === 'L') ? ' Vätska: använd inte metallförpackning som klarar vätsketryckprovet för FG I. Fråga tillverkaren.' : ''}`, sm('20, 22', 'ADR-S 4.1.1.18, 4.1.7.1.1'), 'K');
  const vat = kolli.filter(i => stOf(i) === 'L' && !['1', '2', '7'].includes(i.e.c) && !P200X.includes(i.e.un)), pil = kolli.filter(i => vat.includes(i) || isKryo(i.e) || i.e.un === '3363' || (i.e.c === '6.2' && !i.e.st) || (i.e.c === '1' && /VÄTSKA|FLYTANDE|, LÖSNING/i.test(i.e.sv)));
  if (pil.length) P(`Kollin med riktningspilar: lasta dem med pilarna uppåt. Förpackningar med vätska i innerförpackningar ska ha pilar på två motsatta sidor. Det finns undantag, till exempel för små innerförpackningar.${kolli.length > pil.length ? ' Lasta farliga vätskor under torrt farligt gods om det går.' : ''}`, sm(24, 'ADR-S 7.5.1.5, 5.2.1.10'), 'L');
  const fyll = items.filter(i => stOf(i) === 'L' && !['1', '2', '6.2', '7'].includes(i.e.c) && !P200X.includes(i.e.un)), ib = fyll.filter(i => /I/.test(i.e.tk || ''));
  if (fyll.length) P(`Fyller ni vätska: fyll aldrig behållaren helt. Högsta fyllning vid 15 °C beror på när vätskan börjar koka: under 60 °C: 90 %, under 100 °C: 92 %, under 200 °C: 94 %, under 300 °C: 96 %, annars 98 %. Kokpunkten står i säkerhetsdatabladet.${ib.length ? ` ${veh.kind === 'ibc' ? 'FoBu och andra IBC-behållare' : 'IBC-behållare'}: högst 98 % vid 50 °C.` : ''} Några ämnen har egna gränser.`, 'ADR-S 4.1.1.4', 'K!');
  // Samemballering. MP-koderna i kolumn 9b finns inte i adr.json.
  const olika = a => new Set(a.map(i => i.e.un)).size > 1, ej1 = kolli.filter(i => i.e.c !== '1'), k7 = ej1.some(i => i.e.c === '7'), ej7 = ej1.some(i => i.e.c !== '7');
  if (olika(ej1)) P(`Olika farligt gods i samma kolli: kontrollera reglerna först (tabell A kolumn 9b, MP-koder). Packa aldrig ihop gods som kan reagera farligt med varandra. Några ämnen får aldrig packas med annat gods. Märk kollit och sätt etiketter för varje sorts gods.${ej7 ? ' Kolli med blandat gods i låda av trä eller papp: högst 100 kg.' : ''}${k7 ? ' Klass 7: packa bara det som behövs för att använda ämnet i kollit.' : ''}`, 'ADR-S 4.1.1.6, 4.1.10, 5.1.4' + (k7 ? ', 4.1.9.1.3' : ''), 'K!');
  if (t1.length) P(`${unqOf(t1)}: packa bara gods med samma UN-nummer i samma kolli. Packa inte ihop klass 1 med andra klasser eller med vanligt gods. Några föremål har undantag, till exempel egna tändsystem och samhanteringsgrupp C, D och E. Kontrollera MP-koden i tabell A kolumn 9b först. Olika sorter i samma kolli: märk kollit och sätt etiketter för varje sort. Två sorter: skriv UN-nummer och namn för båda i godsdeklarationen. Fler än två: skriv "GODS MED UN-NUMMER" och alla numren.`, sm(6, 'ADR-S 4.1.10.4 (MP1, MP2, MP20–MP24), 5.1.4, 5.4.1.2.1 b'), 'K!');
  if (mil && kolli.length) P('Håll farligt gods åtskilt från andra kollin, så att det snabbt kan tas bort vid en olycka. Ställ det så att det är lätt att nå.', 'SäkI 13 kap 2 mom 55', 'L');
  if (kolli.length) P(`Stapla bara kollin som är gjorda för det.${mil ? ' Typgodkända kollin: högst 3 m.' : ''}${kolli.some(i => /I/.test(i.e.tk || '')) ? ' IBC-behållare: följ märket för stapling.' : ''} Dra inte spännband så hårt att kollina skadas.${mil ? ' Mjuka kollin, till exempel papplådor och plastdunkar: dra inte band över dem utan skydd som avlastar trycket.' : ''}`, sm(55, 'ADR-S 7.5.7.1, 7.5.7.2' + (kolli.some(i => /I/.test(i.e.tk || '')) ? ', 6.5.2.2.2' : '')), 'L');
  const s4 = g('BB4', 'B7'), b8 = g('B8').filter(i => renEj(i.e)), b2 = fyll.filter(i => pi(i.e, 'BB2')), at = ib.filter(i => !(i.e.c === '3' && i.e.pg === 'III') && i.e.rn !== 'ren'), p2 = g('PP81'), a = g('P099'), b = g('IBC99').filter(i => !a.includes(i)), sk = g('PP37'), sk2 = g('PP38', 'P410'), bt = g('P801');
  if (s4.length) P(`${unqOf(s4)}: IBC-behållare får vara på högst 450 liter.`, `ADR-S 4.1.4.2 IBC02 (${[g('BB4').length && 'BB4', g('B7').length && 'B7'].filter(Boolean).join(', ')})`, 'K');
  if (b8.length) P(`${unqOf(b8)}: får inte vara i IBC-behållare i ren form. Ångtrycket är för högt.`, 'ADR-S 4.1.4.2 IBC02, IBC03 (B8)', 'K!');
  if (at.length) P(`${unqOf(at)} i IBC-behållare${veh.kind === 'ibc' ? ' (också FoBu)' : ''}: bara om ångtrycket är högst 110 kPa vid 50 °C eller högst 130 kPa vid 55 °C. Fråga leverantören.`, 'ADR-S 4.1.1.10' + (b2.length ? ', 4.1.4.2 IBC02 (BB2)' : ''), 'K');
  if (p2.length) P(`${unqOf(p2)}${p2.some(i => i.e.un === '2031' && i.e.cl === 'C1') ? ` (${p2.some(i => i.e.un !== '2031') ? 'UN 2031: ' : ''}över 55 % salpetersyra)` : ''}: fat och dunkar av plast som är enda förpackningen får vara högst 2 år gamla, inte 5 år.${g('B15').length ? `${p2.some(i => i.e.un !== '2031') ? ' UN 2031 över 55 %: samma' : ' Samma'} tid för IBC-behållare av styv plast eller med innerbehållare av plast.` : ''}`, 'ADR-S 4.1.4.1 P001 (PP81)' + (g('B15').length ? ', 4.1.4.2 IBC02 (B15)' : ''), 'K');
  const god = 'Ta med en kopia av godkännandet, eller välj i godsdeklarationen att förpackningen är godkänd.';
  if (a.length) P(`${unqOf(a)}: bara förpackning som myndigheten har godkänt${a.some(i => i.e.un === '1614') ? ` (${a.some(i => i.e.un !== '1614') ? 'UN 1614: ' : ''}eller förpackning enligt P601)` : ''}. ${god}`, 'ADR-S 4.1.4.1 P099' + (a.some(i => pi(i.e, 'IBC99')) ? ', 4.1.4.2 IBC99' : ''), 'K!');
  if (b.length) P(`${unqOf(b)} i IBC-behållare: bara behållare som myndigheten har godkänt. ${god}`, 'ADR-S 4.1.4.2 IBC99', 'K!');
  if (sk.length) P(`${unqOf(sk)} i säckar: ${veh.cont ? 'sluten container' : 'täckt fordon'}, eller säckarna i en sluten, styv overpack.`, 'ADR-S 4.1.4.1 P002 (PP37)', 'L');
  if (sk2.length) P(`${unqOf(sk2)} i säckar: bara ${veh.cont ? 'sluten container' : 'täckt fordon'}. Presenning räcker inte.`, 'ADR-S 4.1.4.1 ' + [g('PP38').length && 'P002 (PP38)', g('P410').length && 'P410 (c)'].filter(Boolean).join(', '), 'L');
  const pp11 = items.filter(i => i.e.un === '1362' || (i.e.un === '1309' && i.e.pg === 'III')), pp7 = items.filter(i => i.e.un === '2000');
  if (pp11.length) P(`${unqOf(pp11)} i säckar 5H1, 5L1 eller 5M1: säckarna ska ligga i en yttre plastsäck och vara inplastade på pall.`, 'ADR-S 4.1.4.1 P002 (PP11)', 'K');
  if (pp7.length) P(`${unqOf(pp7)} utan förpackning på pall: bara som komplett last i ${veh.cont ? 'sluten container' : 'täckt fordon'}. Plasta in pallen och säkra den, till exempel med stålband. Högst 1000 kg brutto per pall.`, 'ADR-S 4.1.4.1 P002 (PP7)', 'L');
  if (bt.length) P(`${unqOf(bt)}, begagnade batterier i batteribehållare: behållaren ska vara täckt, eller ${veh.cont ? 'containern sluten' : 'fordonet täckt'} eller med presenning. Lasta inte batterier högre än behållarens väggar.`, 'ADR-S 4.1.4.1 P801 (2)', 'L');
  return out;
}
// TU-koder för tank (tu i adr.json, tabell A kolumn 13, ADR-S 4.3.5). [kod, text för fylld tank, text för tömd tank]. TU6: se vehBlock.
const TU = [
  [1, 'Vänta med transporten tills ämnet har stelnat helt och är täckt med inert gas.', 'Fyll den tömda tanken med inert gas.'],
  [2, 'Täck ämnet med inert gas.', 'Fyll den tömda tanken med inert gas.'],
  [3, 'Håll tankens insida och allt som kommer i kontakt med ämnet rent. Använd inte smörjmedel som kan reagera med ämnet i pumpar och ventiler.'],
  [4, 'Täck ämnet med inert gas med minst 0,5 bar övertryck under hela transporten.', 'Fyll den tömda tanken med inert gas med minst 0,5 bar övertryck.'],
  [7, 'Använd bara tätningar och underhållsmaterial som tål ämnet.'],
  [8, 'Använd inte tank av aluminium, om den inte bara används för det här ämnet och acetaldehyden är fri från syra.'],
  [11, 'Högst 60 °C vid fyllning. Upp till 80 °C bara om ni hindrar glöd, trycksätter tanken efter fyllning, kontrollerar att den är tät och att trycket inte sjunker under transporten. Kontrollera trycket före tömning. Finns inget övertryck: fyll på inert gas först.'],
  [12, 'Ska tanken användas för något annat ämne: rengör tank och utrustning noggrant före och efter.', 'Ska tanken användas för något annat ämne: rengör tank och utrustning noggrant.'],
  [13, 'Tanken ska vara ren när den fylls. Töm ventiler och yttre rör efter fyllning och tömning.', 'Töm ventiler och yttre rör efter tömning.'],
  [14, 'Skyddslocket över ventilerna ska vara låst under transporten.', 'Skyddslocket över ventilerna ska vara låst under transporten.'],
  [15, 'Använd inte tanken för livsmedel, konsumtionsvaror eller djurfoder.', 'Använd inte tanken för livsmedel, konsumtionsvaror eller djurfoder.'],
  [16, '', 'Fyll den tömda tanken med kväve, med vatten och kväve, eller med vatten till 96–98 %. Kväve: trycket får aldrig bli lägre än lufttrycket, och tanken ska vara gastät. Bara vatten: tillsätt frostskydd vid kyla.'],
  [18, 'Fyll inte för mycket. Vätskan får ta högst 95 % av tanken vid den temperatur där säkerhetsventilen öppnar.'],
  [19, 'Fyll högst 98 % vid den temperatur och det tryck som gäller vid fyllningen.'],
  [21, 'Skydda ämnet med kväve (fyll högst 96 %), med vatten och kväve (högst 98 %) eller med minst 12 cm vatten (högst 98 %). Räkna med 60 °C och ta med vattnet. Kväve: trycket får aldrig bli lägre än lufttrycket, och tanken ska vara gastät. Vatten: tillsätt frostskydd vid kyla.'],
  [22, 'Fyll högst 90 %. Vätska: minst 5 % ska vara tomt vid 50 °C.'],
  [23, 'Fyll högst 0,93 kg per liter tank, eller högst 85 % om ni mäter volym.'],
  [24, 'Fyll högst 0,95 kg per liter tank, eller högst 85 % om ni mäter volym.'],
  [25, 'Fyll högst 1,14 kg per liter tank, eller högst 85 % om ni mäter volym.'],
  [26, 'Fyll högst 85 %.'],
  [27, 'Fyll högst 98 %.'],
  [28, 'Fyll högst 95 % vid 15 °C.'],
  [29, 'Fyll högst 97 %. Temperaturen efter fyllning får vara högst 140 °C.'],
  [30, 'Fyll enligt provningsrapporten för tankens typgodkännande, men högst 90 %.'],
  [31, 'Fyll högst 1 kg per liter tank.'],
  [32, 'Fyll högst 88 %.'],
  [33, 'Fyll minst 88 % och högst 92 %, eller 2,86 kg per liter tank.'],
  [34, 'Fyll högst 0,84 kg per liter tank.'],
  [35, '', 'Har ni tagit bort alla faror gäller inte ADR för den tömda tanken. Ta då bort raden.'],
  [36, 'Fyll högst 93 % vid 15 °C.'],
  [37, 'Tank får bara användas om smittämnet inte är en allvarlig fara och det finns effektiv behandling och förebyggande åtgärder. Fråga avsändaren.'],
  [39, 'En metod som myndigheten har godkänt ska visa att ämnet får köras i tank. Låt inte ämnet stå så länge i tanken att det klumpar sig.'],
  [41, 'Myndigheten i varje land på vägen ska få bevis för att ämnet får köras i tank. Låt inte ämnet stå så länge i tanken att det klumpar sig.'],
  [42, 'Tank av aluminium: bara om ämnets pH är 5,0–8,0.'],
];
function tuReq(items, veh) {
  const out = [], T = i => i.e.how === 'TOM', has = (i, n) => (i.e.tu || []).includes(n);
  TU.forEach(([n, f, t]) => [[f, items.filter(i => has(i, n) && !T(i))], [t, items.filter(i => has(i, n) && T(i))]].forEach(([x, g], k) => { if (x && g.length) out.push([`${unqOf(g)}${k ? ', tömd tank' : ''}: ${x}${!k && (n === 1 || n === 2 || n === 4) ? ` Efter tömning: ${t[0].toLowerCase() + t.slice(1)}` : ''}`, `ADR-S 4.3.5 TU${n}`, 'T!']); }));
  const b = items.filter(i => i.e.un === '1203' && !T(i));
  if (b.length) out.push(['UN 1203 från depå: lasta bara när slangen för gasåterföring är ansluten och kontrollenheten för jord och överfyllning ger klartecken. Normal hastighet: 1700–2000 liter per minut i varje ledning. Stäng tanken efter lastning och lossning, så att gas inte läcker ut.', 'ADR-S bilaga S 17.5', 'T!']);
  const u = veh.cont ? items.filter(i => (i.e.tu || []).length && /U/.test(i.e.tk || '')) : [];
  if (u.length) out.push([`${unqOf(u)}: är containern en UN-tank? Då gäller TP-koderna i stället för kraven med TU-kod. Appen visar inte TP-koderna.`, 'ADR-S 4.2.5.3, tabell A kolumn 11', 'T!']);
  return out;
}
// Lastning, passagerare och certifikat (v, cv och vt i adr.json: V-koder, CV-koder och fordon för tank).
// Vid 1.1.3.6 gäller inte V1, V2, CV1, 8.1.2.2 (a), 8.3.1, 8.3.7 och S1(4)–(5). Resten gäller också där (1.1.3.6.2).
function loadReq(items, level, veh, mil, exc, exr) {
  if (level === 'SPECIAL') return [];
  const out = [], P = (t, s, g) => out.push([t, s, g]), full = level === 'FULL', tank = veh.kind === 'tank';
  const v = n => items.filter(i => (i.e.v || []).includes(n)), cv = n => items.filter(i => (i.e.cv || []).includes(n));
  const c1 = items.filter(i => i.e.c === '1'), m = (mom, s) => (mil ? `SäkI 13 kap 2 mom ${mom}, ` : '') + s;
  const ihop = mil && !tank && full && !exc; // SäkI och ADR i samma rad, så att de inte säger emot varandra
  if (full && !exc) P(`Ta inte med passagerare. Bara fordonsbesättningen får åka med.${ihop ? ' Den får inte vara i samma utrymme som godset eller på flaket. Karosseriet för godset ska vara helt skilt från hytten.' : ''}${items.every(i => i.e.c === '7') ? ' Förbudet mot passagerare gäller inte om alla kollin har etikett 7A (I-VIT).' : ''}`, (ihop ? 'SäkI 13 kap 2 mom 53, ' : '') + 'ADR-S 8.3.1' + (items.every(i => i.e.c === '7') ? ', 8.5 S6' : ''), ihop ? 'F!' : 'F');
  if (mil && !tank && !ihop) P(full ? 'Personal och farligt gods får inte vara i samma utrymme eller på samma flak. Det ska finnas ett separat karosseri mellan dem.' : 'Personal och farligt gods får inte vara i passagerarutrymmet eller på flaket samtidigt. Lägg godset i last- eller bagageutrymmet.', 'SäkI 13 kap 2 mom 53', 'F!');
  if (full) P('Kör med högst ett släp. Har bilen ABS och släpet en totalvikt över 3,5 ton: kablarna mellan bil och släp ska vara anslutna under hela transporten.', 'ADR-S 8.1.1, 8.3.8', 'U');
  if (full) P(`Dra åt parkeringsbromsen när du parkerar.${S.veh === 'trailer' ? ' Släp utan broms: lägg minst en stoppkloss.' : ''}`, m(64, 'ADR-S 8.3.7'), 'U');
  if (!tank) P('Öppna inte kollin med farligt gods. Det gäller föraren och medhjälparen.', 'ADR-S 8.3.3', 'F');
  // Undantag: S3 (klass 6.2), S5 (UN 2908–2911) och S6 (klass 7 utan annan fara).
  if (items.some(i => i.e.c !== '6.2' && !EXC7.includes(i.e.un) && !(i.e.c === '7' && labelsOf(i.e).every(l => l[0] === '7')))) P('Använd bara lampor utan metallyta som kan ge gnistor.', full ? m(41, 'ADR-S 8.3.4') : 'ADR-S 8.3.4', 'F!');
  if (full) {
    const cert = (k, s) => P(`Certifikat om godkännande för ${k} i hytten. Kontrollera att det gäller (ett år).${veh.v === 'trailer' ? ' Släpets certifikat får vara på släpet.' : ''}`, s, 'P');
    if (tank) {
      const vt = ['EX/III', 'FL', 'AT'].find(k => items.some(i => i.e.vt === k));
      if (vt) cert(`${vt === 'AT' ? 'AT- eller FL-fordon' : vt + '-fordon'} (${veh.cont ? 'tankcontainer över 3 m³' : 'fast tank över 1 m³'})`, (mil && items.some(i => i.e.c === '3') ? 'SäkI 13 kap 2 mom 103, ' : '') + 'ADR-S 7.4.2, 8.1.2.2 (a), 9.1.1.2, 9.1.3');
    } else if (v(2).length && !(exr && exr.free)) cert(exr && exr.iiiOnly ? 'EX/III-fordon' : 'EX/II- eller EX/III-fordon', m(90, 'ADR-S 7.2.4 V2, 8.1.2.2 (a), 9.1.3'));
    const j = tank ? [] : c1.filter(i => /J$/.test(i.e.cl || ''));
    if (j.length) P(`${unqOf(j)}, samhanteringsgrupp J: kontrollera i fordonets certifikat att grupp J är tillåten. Punkt 10.1 ska säga "inklusive samhanteringsgrupp J".`, 'ADR-S 9.1.3.5, 9.3.7.2', 'P');
    if (cv(1).length) P(`${unqOf(cv(1))}: lasta och lossa inte på allmän plats i tättbebyggt område utan särskilt tillstånd. Utanför tättbebyggt område: meddela myndigheten först, om det inte är absolut nödvändigt av säkerhetsskäl.${mil && c1.length ? ' Klass 1: informera alltid polisen.' : ''} Skilj olika slags gods åt enligt etiketterna.`, (mil && c1.length ? 'SäkI 13 kap 2 mom 96, ' : '') + 'ADR-S 7.5.11 CV1' + (c1.length ? ', 8.5 S1(4)' : ''), 'L!');
    if (c1.length) P(`Klass 1: håll minst 50 m mellan transportenheterna i kolonn${mil ? ' och när de står uppställda' : ''}. Håll också minst 50 m mellan stillastående fordon som lastar eller lossar på allmän plats.`, m('96, 97', 'ADR-S 8.5 S1(4), S1(5)'), 'W!');
  }
  if (cv(21).length) P(`${unqOf(cv(21))}: kontrollera kylsystemet före lastning. Ta med en plan för om kylan slutar fungera och en lista över leverantörer av kylmedel längs vägen. Läs av och skriv upp temperaturen var 4–6 timme. Blir det varmare än kontrolltemperaturen: laga kylan eller fyll på kylmedel direkt. Vid nödtemperaturen: gör det som planen säger. Är kontrolltemperaturen under 25 °C ska lastutrymmet ha larm med ljus och ljud. Kyler ni med kylmedel: ta med så att det räcker också vid försening. Det får inte vara brandfarligt, och inte flytande syre eller luft. Sätt en varning på dörren: vädra innan någon går in.${tank ? '' : ' Lasta så att kollina är lätta att nå.'}`, 'ADR-S 7.5.11 CV21, 7.1.7.4.1–7.1.7.4.3, 7.1.7.4.5', 'L!');
  const sol = items.filter(i => i.e.how !== 'TOM' && (isSR(i.e) || POLYM.includes(i.e.un)));
  if (sol.length) P(`${unqOf(sol)}: skydda mot direkt sol och alla värmekällor. Lasta där luften kan röra sig.${tank ? '' : ' Mängden, kollina och staplingen får inte skapa risk för explosion. Fråga avsändaren.'}`, 'ADR-S 7.1.7.1' + (tank ? '' : ', 7.1.7.2'), 'L!');
  if (cv(13).length) P(`${unqOf(cv(13))}: har något läckt ut? Rengör och sanera ${veh.cont ? 'containern' : 'fordonet'} grundligt innan ni använder ${veh.cont ? 'den' : 'det'} igen. Kontrollera om annat gods har blivit förorenat.`, 'ADR-S 7.5.11 CV13', 'L!');
  // Klass 7: appen vet inte transportindex och dosrat, därför en kontroll. UN 2908–2911: 1.7.1.5.1.
  // CV33 (1.1) och (3.3 b) gäller också tank. Transportindex gäller kollin och containrar, alltså också tankcontainer men inte tankbil.
  const c7 = items.filter(i => i.e.c === '7' && !EXC7.includes(i.e.un));
  if (items.some(i => i.e.c === '7')) P(`Klass 7: lös radioaktiv förorening på utsidan av ${tank ? 'tanken' : 'kollina'} och på ${veh.cont ? 'containern och fordonet' : 'fordonet'} får vara högst 4 Bq/cm² (beta, gamma och alfa med låg giftighet) eller 0,4 Bq/cm² (annan alfa). Fråga avsändaren om mätningen. Är fordonet förorenat över gränsen: använd det inte förrän sakkunniga har sanerat det. ${tank ? 'Tank som har använts för klass 7 får inte användas till annat gods förrän den är sanerad' : 'Förpackningar, IBC-behållare och containrar som har använts för klass 7 får inte användas till annat gods förrän de är sanerade'} till under 0,4 Bq/cm² (beta, gamma och alfa med låg giftighet) och under 0,04 Bq/cm² (annan alfa).${tank && veh.cont ? ' UN-tank: aldrig.' : ''}`, `ADR-S 4.1.9.1.2, 4.1.9.1.4, 5.1.3.2, ${tank && veh.cont ? '4.2.1.16.1, ' : ''}7.5.11 CV33 (5.4)`, 'L!');
  if (c7.length) {
    if (!tank || veh.cont) P(`Klass 7: räkna ihop transportindex (TI)${tank ? '' : ' på etiketterna'}. Högst 50 per fordon eller container. Gäller inte komplett last och LSA-I.${tank ? '' : ' Ett kolli med TI över 10 får bara köras som komplett last.'} Klyvbart (fissilt) gods: summan av kriticitetssäkerhetsindex (CSI) högst 50, eller 100 som komplett last.`, 'ADR-S 7.5.11 CV33 (3.3)' + (tank ? '' : ', (3.4)'), 'L!');
    P(`Klass 7: dosraten får vara högst 2 mSv/h på ${tank ? 'fordonets eller tankens' : 'fordonets eller containerns'} utsida och högst 0,1 mSv/h på 2 meters avstånd.${tank ? '' : ' Varje kolli eller overpack: högst 2 mSv/h på ytan. Som komplett last: högst 10 mSv/h, men över 2 mSv/h bara om fordonet har en avgränsning mot obehöriga, kollit är säkrat och ni inte lastar eller lossar på vägen.'} Appen vet inte dosraten. Fråga avsändaren eller mät. Är ett gränsvärde överskridet: meddela avsändaren och behörig myndighet.`, `ADR-S ${tank ? '' : '4.1.9.1.11, 4.1.9.1.12, '}7.5.11 CV33 (3.3), (3.5), 1.7.6`, 'L!');
    const dist = 'Allmänheten, högst 50 timmar per år: 1 m vid TI 2, 4 m vid TI 20 och 6,5 m vid TI 50. Längre tid och personal: se tabell A. Håll också avstånd till film och postsäckar (tabell B).';
    P(tank ? `Klass 7 i tank: håll avstånd till andra människor. ${dist}${veh.cont ? ' Etikett II-GUL eller III-GUL: bara fordonsbesättningen får ha tillträde till fordonet.' : ''}` : `Klass 7, etikett II-GUL eller III-GUL: bara fordonsbesättningen får ha tillträde till fordonet. Håll avstånd till andra människor. ${dist}`, 'ADR-S 7.5.11 CV33 (1.1)' + (tank && !veh.cont ? '' : ', (1.3)'), 'L!');
  }
  if (tank) {
    const vat = items.filter(i => i.e.how !== 'TOM' && !['1963', '1966'].includes(i.e.un) && (i.e.c === '2' ? !/^[189]/.test(i.e.cl || '') : stOf(i) !== 'S'));
    if (full && vat.length) P(`Tank eller tankfack över 7,5 m³ utan skiljeväggar eller skvalpskott: fyll minst 80 % eller ${mil ? 'mindre än' : 'högst'} 20 %. Följ också högsta tillåtna fyllnadsgrad.${mil ? '' : ' Gäller inte mycket trögflytande vätskor (minst 2680 mm²/s).'}`, m('110, 127', 'ADR-S 4.3.2.2.4'), 'T!');
    return out;
  }
  if (full && !exc && (v(1).length || items.some(i => !isFlaska(i.e) && (veh.kind !== 'ibc' || !inTank(i.e, 'fobu'))))) {
    const T = veh.cont ? 'sluten container eller container med presenning' : 'täckt fordon eller fordon med presenning';
    P(v(1).length ? `${unqOf(v(1))}: alltid ${T}. Det gäller också andra kollin som inte tål fukt, till exempel papplådor.` : `Kollin som inte tål fukt, till exempel papplådor: ${T}.`, m(52, 'ADR-S 7.2.2' + (v(1).length ? ', 7.2.4 V1' : '')), v(1).length ? 'L!' : 'L');
  }
  // V-koder. V5 gäller också vid 1.1.3.6 (1.1.3.6.2).
  const ut = veh.cont ? 'sluten container' : 'täckt fordon';
  if (full) {
    const pr = `${ut} eller ${veh.cont ? 'container' : 'fordon'} med presenning`, ibc = [];
    if (v(10).length) ibc.push(`${unqOf(v(10))}: ${pr}.`);
    const b11 = v(11).filter(i => !v(10).includes(i)); if (b11.length) ibc.push(`${unqOf(b11)}: ${pr}, om IBC-behållaren inte är av metall eller styv plast.`);
    if (v(12).length) ibc.push(`${unqOf(v(12))}: ${ut}, om IBC-behållaren är av typ 31HZ2 (till exempel 31HA2).`);
    if (v(15).length) ibc.push(`${unqOf(v(15))}: ${ut}.`);
    if (ibc.length) P(`Bara för IBC-behållare. ${ibc.join(' ')}`, 'ADR-S 7.2.4 ' + [10, 11, 12, 15].filter(n => n === 11 ? b11.length : v(n).length).map(n => 'V' + n).join(', '), 'L');
    const sp327 = v(14).filter(i => i.avf); if (sp327.length) P(`${unqOf(sp327)} som avfall: bara ventilerat eller öppet fordon eller ventilerad eller öppen container.`, 'ADR-S 7.2.4 V14, 3.3 (327)', 'L!');
    if (veh.cont && v(3).length) P(`${unqOf(v(3))}, fyrverkerier eller pulver som kan rinna ut: containergolvet ska ha en yta som inte är av metall, eller vara övertäckt.`, 'ADR-S 7.2.4 V3', 'L!');
  }
  // V13 = PP12 (samma UN-nummer). V13 gäller inte vid 1.1.3.6, men PP12 gör det.
  if (v(13).length) P(`${unqOf(v(13))} i säckar 5H1, 5L1 eller 5M1: bara ${ut}. Presenning räcker inte.`, `ADR-S ${full ? '7.2.4 V13, ' : ''}4.1.4.1 P002 (PP12)`, 'L');
  if (v(5).length) P(`${unqOf(v(5))}: lasta inte kollina i småcontainer (högst 3 m³).`, 'ADR-S 7.2.4 V5', 'L');
  // CV-koder. Alla utom CV1 gäller också vid 1.1.3.6 (1.1.3.6.2).
  const c2 = cv(2), c24 = cv(24);
  if (c2.length || c24.length) P(`Rengör lastytan grundligt före lastning.${c24.length ? ` ${unqOf(c24)}: ta bort allt som kan brinna, till exempel halm, hö och papper. Använd inte lättantändligt material för stuvning.` : ''}`, 'ADR-S 7.5.11 ' + [c2.length && 'CV2(1)', c24.length && 'CV24'].filter(Boolean).join(', '), c24.length ? 'L!' : 'L');
  if (cv(23).length) P(`${unqOf(cv(23))}: kollina får inte komma i kontakt med vatten.`, 'ADR-S 7.5.11 CV23', 'L!');
  if (cv(29).length) P(`${unqOf(cv(29))}: håll kollina upprätt.`, 'ADR-S 7.5.11 CV29', 'L!');
  if (cv(22).length) P(`${unqOf(cv(22))}: lasta så att luft kan röra sig runt kollina. Över 5000 kg: dela lasten i delar på högst 5000 kg med minst 5 cm luft mellan.`, 'ADR-S 7.5.11 CV22', 'L!');
  if (cv(14).length) P(`${unqOf(cv(14))}: skydda mot sol och värme. Förvara kollina svalt, väl ventilerat och långt från värmekällor.`, 'ADR-S 7.5.11 CV14', 'L!');
  if (cv(11).length) P(`${unqOf(cv(11))}: lasta kärlen i det läge de är gjorda för. Skydda dem så att andra kollin inte kan skada dem.`, 'ADR-S 7.5.11 CV11', 'L');
  if (cv(12).length) P(`${unqOf(cv(12))} på staplade pallar: fördela vikten jämnt på pallen under. Lägg vid behov en stark skiva mellan.`, 'ADR-S 7.5.11 CV12', 'L');
  const kyl = items.filter(i => cv(25).includes(i) || cv(27).includes(i));
  if (kyl.length) P(`${unqOf(kyl)}: lasta så att kollina är lätta att nå. Kyld transport${cv(25).length ? ' eller högst 15 °C' : ''}: håll temperaturen också vid lossning och lagring, och kontrollera kylningen. Lagra svalt.`, 'ADR-S 7.5.11 ' + [25, 27].filter(n => cv(n).length).map(n => 'CV' + n).join(', '), 'L!');
  if (cv(26).length) P(`${unqOf(cv(26))}: trä i fordonet eller containern som har kommit i kontakt med ämnet ska tas bort och brännas.`, 'ADR-S 7.5.11 CV26', 'L!');
  if (cv(34).length) P(`${unqOf(cv(34))}: kontrollera före transporten att trycket i kärlen inte har ökat av vätgas.`, 'ADR-S 7.5.11 CV34', 'L!');
  if (cv(35).length) P(`${unqOf(cv(35))}: är säckar enda förpackningen, lasta dem med mellanrum så att värme kan komma ut.`, 'ADR-S 7.5.11 CV35', 'L!');
  if (cv(37).length) P(`${unqOf(cv(37))}: godset ska ha svalnat till omgivningens temperatur före lastning, om det inte är kalcinerat. Märk lastdörrarna på täckt fordon och sluten container "VARNING TÄCKT/SLUTEN INNESLUTNING ÖPPNAS FÖRSIKTIGT" med minst 25 mm höga bokstäver.`, 'ADR-S 7.5.11 CV37', 'L!');
  if (cv(37).length) P(`${unqOf(cv(37))} i täckt fordon eller sluten container: märk lastdörrarna "VARNING TÄCKT/SLUTEN INNESLUTNING ÖPPNAS FÖRSIKTIGT" (minst 25 mm höga bokstäver).`, 'ADR-S 7.5.11 CV37', 'U');
  if (cv(9).length) P(`${unqOf(cv(9))}: kasta inte kollina och utsätt dem inte för stötar. Stuva kärlen så att de inte kan välta eller falla.`, 'ADR-S 7.5.11 CV9', 'L!');
  if (cv(10).length) P(`${unqOf(cv(10))}, gasflaskor: lägg dem längs eller tvärs fordonet, men tvärs nära framväggen. Stabila flaskor får stå. Kila eller bind fast liggande flaskor. Korta flaskor med stor diameter (cirka 30 cm eller mer) får ligga längs överallt, med ventilskyddet mot mitten.`, 'ADR-S 7.5.11 CV10', 'L!');
  const MARK = '"VARNING INGEN VENTILATION ÖPPNAS FÖRSIKTIGT"', g36 = cv(36), gas = mil ? items.filter(i => i.e.c === '2' && !g36.includes(i) && labelsOf(i.e).some(l => ['2.1', '2.3'].includes(l))) : [];
  if (g36.length) P(`${unqOf(g36)}: välj helst ett öppet eller ventilerat fordon. Går det inte: hindra att gas kommer in i hytten, och märk lastdörrarna ${MARK} med minst 25 mm höga bokstäver.${g36.some(i => ['2211', '3314'].includes(i.e.un)) ? ' UN 2211 och 3314: märkningen behövs inte om fordonet är märkt enligt IMDG-koden 965.' : ''}`, m(52, 'ADR-S 7.5.11 CV36'), 'L!');
  if (gas.length) P(`${unqOf(gas)}: täckt fordon ska ha tillräcklig ventilation. Går det inte: märk lastdörrarna ${MARK}.`, 'SäkI 13 kap 2 mom 52', 'L!');
  const dorr = [...g36, ...gas];
  if (dorr.length) P(`${unqOf(dorr)} i täckt fordon utan tillräcklig ventilation: märk lastdörrarna ${MARK} (minst 25 mm höga bokstäver), och hindra att gas kommer in i hytten.${g36.some(i => ['2211', '3314'].includes(i.e.un)) ? ' UN 2211 och 3314: märkningen behövs inte om fordonet är märkt enligt IMDG-koden 965.' : ''}`, [g36.length && 'ADR-S 7.5.11 CV36', mil && 'SäkI 13 kap 2 mom 52'].filter(Boolean).join(', '), 'U');
  // 7.5.4 och SäkI mom 54 nämner också etikett 6.1 och 6.2 (UN 3373 har bara UN 3373-märket).
  const mat = items.filter(i => (i.e.cv || []).includes(28) || (i.e.un !== '3373' && labelsOf(i.e).some(l => ['6.1', '6.2'].includes(l))));
  if (mat.length) P(`${unqOf(mat)}: lasta inte på eller nära livsmedel, andra konsumtionsvaror eller djurfoder. Måste det ske: minst 0,8 m mellanrum, hel skiljevägg minst lika hög som kollina, annat gods utan CV28 emellan, eller helt täckta kollin.`, m(54, 'ADR-S 7.5.4, 7.5.11 CV28'), 'L!');
  return out;
}
// Gods med hög riskpotential (ADR-S tabell 1.10.3.1.2). Ger varorna som kräver skyddsplan. Vid 1.1.3.6 bara klass 1 (1.1.3.6.2).
// Kollin: gräns 0 kg för raderna med "0", annars gäller 1.10.3 inte (fotnot b). Tank: 0 eller 3000 liter, men aldrig under mängden i 1.1.3.6.3 (1.10.4).
function highRisk(all, full, tank) {
  const items = all.filter(i => i.e.how !== 'TOM'); // mängden 0 är inte större än gränsen
  const kind = e => {
    const cl = e.cl || '', pg1 = e.pg === 'I';
    if (e.c === '1') return /^1\.[1256]|^1\.3C/.test(cl) || !cl || S1_0.includes(e.un) ? 'P' : '';
    if (e.c === '2') return /T/.test(cl) && e.un !== '1950' ? 'P' : /^\dFC?$/.test(cl) ? 'F' : '';
    if (e.c === '3') return cl === 'D' ? 'P' : /^I{1,2}$/.test(e.pg || '') ? '3' : '';
    if (e.c === '4.1') return /^DT?$/.test(cl) ? 'P' : '';
    if (e.c === '4.2' || e.c === '4.3' || e.c === '8') return pg1 ? e.c : '';
    if (e.c === '5.1') return /PERKLORAT|AMMONIUMNITRAT/.test(e.sv) ? '5N' : pg1 && e.st === 'L' ? '5L' : '';
    if (e.c === '6.1') return pg1 ? 'P' : '';
    if (e.c === '6.2') return ['2814', '2900', '3549'].includes(e.un) && !/animalt/i.test(e.sv) ? 'P' : '';
    return '';
  };
  const g = items.map(i => [i, kind(i.e)]).filter(([i, k]) => k && i.qty > 0 && (full || i.e.c === '1'));
  if (!tank) return g.filter(([, k]) => k === 'P').map(([i]) => i);
  const sum = k => clean(g.filter(x => x[1] === k).reduce((a, [i]) => a + i.qty, 0));
  return g.filter(([i, k]) => sum(k) > Math.max(k === 'P' ? 0 : 3000, { 0: 0, 1: 20, 2: 333, 3: 1000 }[catOf(i.e)] ?? 0)).map(([i]) => i);
}
// Övervakning av fordon (ADR-S 8.4.1, 8.5 S1(6), S14–S24). Gäller också vid 1.1.3.6 (1.1.3.6.2) och värdeberäknad mängd (SäkI tabell 2:10).
const S1_0 = ['0104', '0237', '0255', '0267', '0289', '0361', '0365', '0366', '0440', '0441', '0455', '0456', '0500', '0512', '0513'];
const OV = { 16: 500, 17: 1000, 18: 2000, 19: 5000, 20: 10000, 22: 5000, 24: 100 };
function watchReq(items, tank) {
  const out = [], how = 'Övervaka uppställt fordon, eller ställ det på en skyddad depå eller annan plats enligt 8.4.1.';
  const ex = items.filter(i => i.e.c === '1'), nem = clean(ex.reduce((a, i) => a + i.qty, 0));
  if (ex.length) {
    const lim = ex.some(i => /^1\.[125]|^1\.3C/.test(i.e.cl || '') || !i.e.cl || S1_0.includes(i.e.un)) ? 0 : 50;
    if (nem > lim) out.push([`${how} Krävs för klass 1 över ${lim} kg nettovikt i den här lasten.`, 'ADR-S 8.4.1, 8.5 S1(6)', 'W']);
  }
  for (const c of [...new Set(items.map(i => i.e.ov).filter(Boolean))].sort()) {
    const g = items.filter(i => i.e.ov === c), q = clean(g.reduce((a, i) => a + i.qty, 0)), s = `ADR-S 8.4.1, 8.5 S${c}`, u = unqOf(g);
    if (c === 14) out.push([`${how} Krävs för ${u} oavsett mängd.`, s, 'W']);
    else if (c === 15) out.push([`${how} Krävs för ${u}, om lastutrymmet inte är låst och kollina skyddade.`, s, 'W']);
    else if (c === 21) out.push([`${how} Krävs för ${u}, om lastutrymmet inte är låst eller om dosraten på fordonets utsida är över 5 µSv/h.`, s, 'W']);
    else {
      const t = tank && [20, 22, 23].includes(c), lim = t ? 3000 : OV[c]; if (!lim) continue;
      // Gränsen är i kg. En vätska kan väga mer än 1 kg per liter.
      const l = !t && g.some(i => stOf(i) !== 'S' && stOf(i) !== 'A');
      if (q > lim) out.push([`${how} Krävs för ${u} över ${fmt(lim)} ${t ? 'l' : 'kg'}.`, s, 'W']);
      else if (l && q * 3 > lim) out.push([`${how} Krävs för ${u} om totalvikten är över ${fmt(lim)} kg. Kontrollera vikten, för appen har mängden i liter.`, s, 'W']);
    }
  }
  return out;
}
// ---------- Får lasten köras på fordonet? ----------
const unqOf = a => [...new Set(a.map(i => 'UN ' + i.e.un))].join(', ');
// Gods som inte följer de vanliga reglerna. UN 1845 följer bara ADR-S 5.5.3 (5.5.3.1.1), UN 3359 bara 5.5.2 (5.5.2.1.1).
const SPEC55 = { '1845': '5.5.3', '3359': '5.5.2' };
// Fordon och maskiner som last. Bara villkoren i särbestämmelsen gäller (ADR-S 3.3, 363 och 666).
const SP33 = { '3166': '666', '3171': '666', '3556': '666', '3557': '666', '3558': '666', '3528': '363', '3529': '363', '3530': '363' };
const spOf = e => SP33[e.un] || '';
const big363 = i => spOf(i.e) === '363' && i.big === 'ja'; // över 1000 liter bränsle: godsdeklaration (363 l)
const over1000 = g => { const gas = g.some(i => i.e.un === '3529'), v = g.some(i => i.e.un !== '3529'); return [v && 'maskinen har över 1000 liter flytande bränsle', gas && 'gasens bränsletank är över 1000 liter (vattenvolym)'].filter(Boolean).join(' eller '); };
const docd = items => items.filter(i => !notAdr(i.e) || big363(i)); // vanliga rader i godsdeklarationen
// Litium- och natriumjonbatterier: texten på kollin med skadade batterier (särbestämmelse 376).
const BAT = { '3090': 'LITIUMMETALLBATTERIER', '3091': 'LITIUMMETALLBATTERIER', '3480': 'LITIUMJONBATTERIER', '3481': 'LITIUMJONBATTERIER', '3551': 'NATRIUMJONBATTERIER', '3552': 'NATRIUMJONBATTERIER' };
const SP675 = ['2211', '3314'];
// Reducerad mängd: högsta mängd per innerförpackning och per kolli, i g eller ml (ADR-S 3.5.1.2, SäkI 13 tabell 2:8).
const EQL = { E1: [30, 1000], E2: [30, 500], E3: [30, 300], E4: [1, 500], E5: [1, 300] };
const lqKg = items => clean(items.filter(i => i.e.how === 'LQ').reduce((a, i) => a + i.qty, 0));
// Begränsad mängd (3.4), reducerad mängd (3.5) och tömda, ej rengjorda förpackningar (5.1.3, 1.1.3.5).
const STANG = 'stäng förpackningen som tillverkaren anger. Använd bara förpackning som tål godset.', KATA = ['2814', '2900'], DESINF = 'desinficera eller sterilisera förpackningen innan ni skickar den. Ta sedan bort etiketter och märkning, eller gör dem oläsliga.';
function howReq(items, adr, veh, mil, fukt) {
  const out = [], P = (t, s, g) => out.push([t, s, g]), g = k => items.filter(i => i.e.how === k), m = (mom, s) => (mil ? `SäkI 13 kap 2 mom ${mom}, ` : '') + s;
  const lq = g('LQ'), eq = g('EQ'), tom = g('TOM'), vat = [...lq, ...eq].filter(i => stOf(i) === 'L'), lim = (l, f) => [...new Set(l.map(i => `UN ${i.e.un} ${f(i.e)}`))].join(', ');
  const tak = veh.cont ? 'sluten container eller presenning' : 'täckt fordon eller presenning';
  if (lq.length || eq.length) {
    if (!adr.length) P(lq.length ? `Lasta bara hela och täta kollin. Lastsäkra dem, släpa dem inte och stapla bara det som är gjort för det. Kollin som inte tål fukt: ${tak}. Rök inte vid lastning och lossning. Har något läckt ut: rengör ${veh.cont ? 'containern' : 'fordonet'} innan ni lastar igen.` : 'Lastsäkra alla kolli. Rök inte vid lastning och lossning.', lq.length ? 'ADR-S 3.4.1, 1.4.2.2.1 c, 7.2.2, 7.5.7, 7.5.8, 7.5.9' : 'Rekommendation', 'L!');
    if (!adr.length && lq.length) P(RESA, 'ADR-S 3.4.1, 1.4.2.2.4', 'F!');
    P('Alla som hanterar godset ska ha utbildning för det. ADR-intyg krävs inte för LQ och EQ.', (mil && eq.length ? 'SäkI 13 kap 2 mom 66, ' : '') + 'ADR-S 1.3' + (lq.length ? ', 3.4.1, 8.2.3' : '') + (eq.length ? ', 3.5.1.1' : ''), 'F');
  }
  if (lq.length) {
    P(`Begränsad mängd (LQ), högst per innerförpackning: ${lim(lq, e => /SP/.test(e.lq) ? '– gränsen beror på ämnena i satsen' : e.lq)}. Kollit får väga högst 30 kg brutto. Brickor med sträck- eller krympfilm: högst 20 kg, och glas och annat som lätt går sönder ska vara i en mellanförpackning.`, m('67, 68', 'ADR-S tabell A kolumn 7a, 3.4.2, 3.4.3'), 'K');
    const gl = lq.filter(i => i.e.c === '8' && i.e.pg === 'II' && !['S', 'A'].includes(stOf(i)));
    if (gl.length) P(`${unqOf(gl)} som LQ: är innerförpackningen av glas, porslin eller stengods ska den vara i en styv mellanförpackning som tål ämnet.`, 'ADR-S 3.4.4', 'K');
    if (adr.length && !fukt && veh.kind !== 'tank') P(`LQ-kollin som inte tål fukt, till exempel papplådor: ${tak}.`, 'ADR-S 3.4.1, 7.2.2', 'L');
    P('LQ: märk varje kolli med LQ-märket (fyrkant på spetsen, minst 100 × 100 mm, eller minst 50 × 50 mm om kollit är för litet). Vätskor: också riktningspilar. Ställ kollin med pilarna uppåt. Syns märket inte genom ytterhöljet (overpack): märk det med "OVERPACK" (minst 12 mm höga bokstäver) och LQ-märket.', m(69, 'ADR-S 3.4.7, 3.4.11, 5.2.1.10, 7.5.1.5'), 'K');
    P('LQ: avsändaren ska meddela transportören den totala bruttovikten, så att det går att spåra.', 'ADR-S 3.4.12', 'P');
    if (lqKg(items) > 8000) P(`LQ ${fmt(lqKg(items))} kg brutto: har transportenheten totalvikt över 12 ton ska den ha LQ-märket (minst 250 × 250 mm) fram och bak. ${veh.cont ? 'Containern ska ha märket på alla fyra sidor. ' : ''}Orange skyltar räcker om annat gods kräver dem. Tunnlar i kategori E är då förbjudna. Ta bort eller täck märket när ni inte längre kör LQ.`, m(67, 'ADR-S 3.4.13–3.4.15, 8.6.4'), 'U');
  }
  if (eq.length) {
    P(`Reducerad mängd (EQ): ${lim(eq, e => EQL[e.eq] ? `(${e.eq}) högst ${EQL[e.eq][0]} g eller ml per innerförpackning och ${EQL[e.eq][1]} g eller ml per kolli` : '– gränsen beror på ämnena i satsen')}. Olika koder i samma kolli: den strängaste gäller.`, m(66, 'ADR-S 3.5.1.2, 3.5.1.3'), 'K');
    P('EQ: inner-, mellan- och ytterförpackning, som är provade enligt 3.5.3. Vätska: material som suger upp allt. Märk varje kolli med EQ-märket (minst 100 × 100 mm), med etikettens nummer och avsändarens eller mottagarens namn. Syns märket inte genom ytterhöljet (overpack): märk det med "OVERPACK" (minst 12 mm höga bokstäver) och EQ-märket.', m(66, 'ADR-S 3.5.2, 3.5.3, 3.5.4'), 'K');
    P('EQ: högst 1000 kollin i varje fordon eller container. Finns en fraktsedel: skriv "FARLIGT GODS I REDUCERADE MÄNGDER" och antalet kollin.', m(66, 'ADR-S 3.5.5, 3.5.6'), 'L');
  }
  const k364 = lq.filter(i => (i.e.sp || []).includes(364));
  if (k364.length) P(`${unqOf(k364)} som LQ: bara om kollit klarar provning 6(d) enligt behörig myndighet. Fråga avsändaren eller tillverkaren. Klarar det inte provet: välj vanligt kolli.`, 'ADR-S 3.3 (364)', 'K');
  if (lq.length || eq.length) P(`${lq.length && eq.length ? 'LQ och EQ' : lq.length ? 'LQ' : 'EQ'}: ${STANG}${vat.length ? ' Vätska: fyll inte förpackningen helt. Vätskan behöver plats om den blir varm.' : ''}`, 'ADR-S 4.1.1.1, 4.1.1.2' + (vat.length ? ', 4.1.1.4' : '') + (lq.length ? ', 3.4.1 (d)' : '') + (eq.length ? ', 3.5.1.1 (c)' : ''), 'K');
  if (new Set([...lq, ...eq].map(i => i.e.un)).size > 1) P('LQ och EQ: packa aldrig ihop gods som kan reagera farligt med varandra.', 'ADR-S 4.1.1.6' + (lq.length ? ', 3.4.1 (d)' : '') + (eq.length ? ', 3.5.1.1 (c)' : ''), 'K!');
  if (tom.length) {
    const sm = tom.filter(i => KATA.includes(i.e.un)), ej = tom.filter(i => !sm.includes(i));
    if (ej.length) P(`${unqOf(ej)}, tömd men inte rengjord: samma märkning och etiketter som när den var fylld. Stäng den som en fylld.`, veh.kind === 'tank' ? 'ADR-S 5.1.3.1, 4.3.2.4' : m(30, 'ADR-S 5.1.3.1, 4.1.1.11'), 'K');
    if (sm.length) P(`${unqOf(sm)}, tömd: ${DESINF}`, 'ADR-S 4.1.8.4', 'K!');
    const f = tom.filter(i => ['2', '3', '4.1', '5.1', '6.1', '8', '9'].includes(i.e.c));
    if (f.length && veh.kind !== 'tank') P(`${unqOf(f)}, tömd: har ni tagit bort alla faror (till exempel rengjort) gäller inte ADR. Ta då bort raden.`, 'ADR-S 1.1.3.5', 'K');
    const st = tom.filter(i => !['1', '2', '7'].includes(i.e.c) && !(veh.kind === 'ibc' && inTank(i.e, 'fobu')));
    if (st.length && veh.kind !== 'tank') P(`${unqOf(st)}, stort tömt föremål som inte går att förpacka, till exempel flexibel drivmedelstank eller militär utrustning: kör det oförpackat bara med tillstånd från myndigheten. Ta med en kopia av tillståndet tillsammans med godsdeklarationen.`, 'ADR-S 4.1.3.8', 'K!');
  }
  return out;
}
// Handlingar i särskilda fall.
function docReq(items, adr, level, veh, mil, exc) {
  const out = [], P = (t, s, g) => out.push([t, s, g]), a2 = adr.filter(i => ['2910', '2911'].includes(i.e.un)), old = mil ? adr.filter(i => i.old && i.e.c === '1') : [], o96 = adr.filter(i => i.o96 && i.e.c === '1'), avf = adr.filter(i => i.avf);
  if (docd(items).length && !exc) P(`Avsändaren och transportören ska spara en kopia av godsdeklarationen i minst 3 månader.${mil && veh.kind !== 'tank' && docd(items).every(i => i.e.c === '1' || i.e.c === '3' || (i.e.c === '2' && labelsOf(i.e).includes('2.1'))) ? ' SäkI: gäller inte förbandets egna transporter i Sverige av klass 1, brandfarlig gas och brandfarlig vätska.' : ''}`, (mil ? 'SäkI 13 kap 1 mom 50, ' : '') + 'ADR-S 5.4.4.1', 'P');
  if (level === 'VALUE' && a2.length) P(`${unqOf(a2)}: är aktiviteten över A2-värdet gäller reglerna om transportskydd också här. Appen vet inte aktiviteten. Kontrollera.`, 'ADR-S 1.1.3.6.2, 1.10', 'P');
  if (old.length) P(`${unqOf(old)}, förpackat före 1 januari 1990: bara om förpackningen är oskadad. Texten om detta ska stå i godsdeklarationen.`, 'ADR-S 1.6.1.3', 'K');
  if (o96.length) P(`${unqOf(o96)}, förpackat 1990–1996: bara om förpackningen är oskadad och följde reglerna som gällde då. Texten om detta ska stå i godsdeklarationen.`, 'ADR-S 1.6.1.4', 'K');
  const p101 = adr.filter(i => i.p101 && i.e.c === '1'), gk = adr.filter(i => i.gk && isSR(i.e));
  if (p101.length) P(`${unqOf(p101)}, förpackat enligt P101: en kopia av myndighetens godkännande med transportvillkoren ska följa med godsdeklarationen.`, 'ADR-S 5.4.1.2.1 c', 'P');
  if (gk.length) P(`${unqOf(gk)}: en kopia av myndighetens godkännande med transportvillkoren ska följa med godsdeklarationen.`, 'ADR-S 5.4.1.2.3.3', 'P');
  if (avf.length) P(`${unqOf(avf)}, avfall: "AVFALL" ska stå före namnet.${level === 'VALUE' ? ' Mängden måste vara exakt. Den får inte uppskattas vid 1.1.3.6.' : ''}`, 'ADR-S 5.4.1.1.3.1' + (level === 'VALUE' ? ', 5.4.1.1.3.2' : ''), 'P');
  const ju = level === 'VALUE' ? [] : avf.filter(i => !ejUpp(i.e)), nu = level === 'VALUE' ? [] : avf.filter(i => ejUpp(i.e));
  if (nu.length) P(`${unqOf(nu)}, avfall: mängden måste vara exakt. Den får inte uppskattas.`, 'ADR-S 5.4.1.1.3.2 (e), (f)', 'P');
  if (ju.length) P(`${unqOf(ju)}, avfall: mängden får bara uppskattas om den inte går att avgöra vid lastningen. Välj det då i godsdeklarationen. ${veh.kind === 'tank' ? 'Använd en anordning eller rutin som gör att tanken inte fylls för mycket.' : 'Ta med en lista över förpackningarna, med typ och nominell volym.'} Uppskatta inte om avfallet innehåller klass 1, 2, 4.3, 5.2 eller 6.2, pyrofora eller självreaktiva ämnen, okänsliggjorda explosivämnen eller ämnen i klass 6.1 FG I som är giftiga vid inandning.${ju.some(i => ['1950', '2037'].includes(i.e.un)) ? ' UN 1950 och 2037 får uppskattas.' : ''}${ju.some(i => i.e.un === '3291') ? ' UN 3291 får uppskattas i förpackning enligt P621, IBC620 eller LP621.' : ''}`, 'ADR-S 5.4.1.1.3.2, 2.1.3.5.3', 'P');
  return out;
}
// Krav från särbestämmelser i ADR-S 3.3.
// medLq: också varor i begränsad mängd. Särbestämmelserna gäller dem också (3.4.1 c), men inte 625.
function spec33(items, tank, medLq = items) {
  const out = [], P = (l, t, s, g) => { if (l.length) out.push([`${unqOf(l)}: ${t}`, s, g]); }, sp = (...n) => items.filter(i => (i.e.sp || []).some(x => n.includes(x))), spL = n => medLq.filter(i => (i.e.sp || []).includes(n));
  const v = items.filter(i => spOf(i.e) === '666'), m = items.filter(i => spOf(i.e) === '363'), mv = m.filter(i => i.e.un !== '3529'), mg = m.filter(i => i.e.un === '3529');
  P(v, 'fordon som last. Stäng ventilerna mellan motor och bränsletank. Gas: stäng ventilen mellan gastank och motor, och bryt strömmen. Lasta fordonet upprätt och säkra det så att det inte kan välta. Undantag: ventilen eller strömmen måste vara på för att utrustningen ska fungera, eller tanken är tom.', 'ADR-S 3.3 (666 a, b, d)', 'L!');
  P(v.filter(i => i.e.un === '3166'), 'finns det ett metallhydridlagringssystem i fordonet, så ska det vara godkänt av behörig myndighet.', 'ADR-S 3.3 (666 c)', 'L');
  P(v.filter(i => +i.e.un >= 3556), 'är fordonet förpackat ska kollit ha märkning och etiketter.', 'ADR-S 3.3 (666 e), 5.2', 'K');
  P(m, 'motor eller maskin som last. Stäng ventiler och öppningar. Ställ maskinen så att inget kan läcka ut. Säkra den så att den inte kan röra sig.', 'ADR-S 3.3 (363 h, i)', 'L!');
  P(mv, `över 60 liter bränsle och kapacitet över 450 liter: etikett ${[...new Set(mv.flatMap(i => labelsOf(i.e)))].join(', ')} på två motstående sidor av maskinen. Kapacitet över 3000 liter: storetiketter i stället.`, 'ADR-S 3.3 (363 j)', 'K');
  P(mg, 'bränsletank över 450 liter vattenvolym: etikett 2.1 på två motstående sidor av maskinen. Över 1000 liter: storetiketter i stället.', 'ADR-S 3.3 (363 k)', 'K');
  P([...v, ...m], 'är ett litium- eller natriumjonbatteri i fordonet eller maskinen skadat så att säkerheten påverkas? Ta bort batteriet och kör det enligt särbestämmelse 376. Går det inte att ta bort säkert, eller att kontrollera, får fordonet eller maskinen bogseras eller köras enligt villkoren här.', 'ADR-S 3.3 (667 b, c)', 'L!');
  P(m.filter(big363), over1000(m.filter(big363)) + '. Godsdeklaration ska vara med. Den ska ha texten "Transport enligt särbestämmelse 363".', 'ADR-S 3.3 (363 l), 5.4.1', 'P');
  for (const [un, n] of Object.entries(BAT)) {
    const g = items.filter(i => i.e.un === un), mil = S.mode === 'MIL' && !['3551', '3552'].includes(un);
    for (const [k, t] of [['stab', 'skadat eller defekt, men stabilt. Förpackning enligt P908 eller LP904.'], ['farl', 'skadat och farligt (kan falla isär, reagera, brinna eller avge farlig gas). Transportkategori 0. Förpackning enligt P911 eller LP906.']])
      P(g.filter(i => i.bat === k), `${t} Märk kollina "SKADADE/DEFEKTA ${n}". En sakkunnig ska bedöma batteriet.${mil ? ' SäkI: skadade batterier får bara köras enligt villkor från behörig myndighet.' : ''}`, `ADR-S 3.3 (376${k === 'farl' ? ', 677' : ''}), 4.1.4${mil ? ', SäkI 13 bilaga 2 (661)' : ''}`, 'L!');
  }
  P(spL(314), 'ämnet kan sönderfalla och bli varmt, till exempel av värme eller metallpulver. Skydda det mot direkt sol och värmekällor. Lossa det bara där ventilationen är god.', 'ADR-S 3.3 (314)', 'L!');
  P(spL(386), 'ämnet kan reagera med sig självt (polymerisera). Avsändaren ska säkerställa att det är tillräckligt stabiliserat för hela resan. Annars krävs temperaturkontroll.', 'ADR-S 3.3 (386)', 'L!');
  P(spL(300), 'mät temperaturen före lastning. Lasta inte om godset är varmare än 35 °C eller mer än 5 °C varmare än luften. Den högsta av de två gränserna gäller.', 'ADR-S 3.3 (300)', 'L!');
  P(sp(239), 'är batteriet så varmt att natriumet i det kan bli flytande? Då krävs tillstånd från behörig myndighet.', 'ADR-S 3.3 (239)', 'L!');
  P(sp(267), 'innehåller det klorater ska det hållas åtskilt från sprängämnen med ammoniumnitrat eller andra ammoniumsalter.', 'ADR-S 3.3 (267)', 'L!');
  if (!tank) P(items.filter(i => i.e.un === '3373'), 'är kollit förpackat och märkt enligt P650 gäller inga andra regler i ADR. Ta då bort raden. P650: primärkärl, sekundärförpackning och ytterförpackning, som inte läcker. Vätska: material mellan de två innersta som suger upp allt. Märk ytterförpackningen med "UN 3373" i en fyrkant på spetsen (minst 50 × 50 mm), och bredvid "BIOLOGISKT ÄMNE, KATEGORI B" med minst 6 mm höga bokstäver.', 'ADR-S 3.3 (319), 4.1.4.1 P650', 'K');
  if (!tank) P(items.filter(i => i.e.un === '1950'), 'märk kollina "UN 1950 AEROSOLER".', 'ADR-S 3.3 (625)', 'K');
  // Avfall med egna krav på förpackning. Gäller också vid 1.1.3.6.
  const avf = (...un) => tank ? [] : items.filter(i => i.avf && un.includes(i.e.un)), gb = avf('1950', '2037'), aer = gb.filter(i => i.e.un === '1950'), beh = gb.filter(i => i.e.un === '2037');
  P(gb, `förbrukade behållare som avfall. Förpackningen ska vara ventilerad, så att farlig gas och tryck inte byggs upp.${aer.length ? `${beh.length ? ' UN 1950: lägg' : ' Lägg'} i material som suger upp vätska som läcker.` : ''} Läcker en behållare, eller är den kraftigt deformerad: bara i bärgningsförpackning eller bärgningstryckkärl. Farligt tryck får inte byggas upp där.${vehOf(S.veh).cont ? ' Med båt: inte i sluten container.' : ''}`,
    `ADR-S 3.3 (327), 4.1.4.1 ${[aer.length && 'P207 (PP87)', beh.length && 'P003 (PP96)'].filter(Boolean).join(', ')}, 4.1.4.3 LP200 (L2)`, 'K!');
  P(avf('1057'), 'förbrukade tändare som avfall. Använd en styv förpackning på högst 60 liter. Fyll den med vatten eller annat skyddsmaterial, så att tändanordningarna är helt täckta. Förpackningen ska vara ventilerad, så att brandfarlig gas och tryck inte byggs upp. Bara ventilerat eller öppet fordon eller ventilerad eller öppen container. Otäta eller kraftigt deformerade tändare: bara i bärgningsförpackning. Farligt tryck får inte byggas upp där.', 'ADR-S 3.3 (654), 4.1.4.1 P003', 'K!');
  for (const [n, un] of [['LITIUMBATTERIER', ['3090', '3091', '3480', '3481']], ['NATRIUMJONBATTERIER', ['3551', '3552']]])
    P(avf(...un).filter(i => !['stab', 'farl'].includes(i.bat)), `hela batterier till återvinning eller bortskaffande. De får förpackas enligt P909. Skydda dem mot kortslutning. Märk kollina "${n} FÖR ÅTERVINNING" eller "${n} FÖR BORTSKAFFANDE".`, 'ADR-S 3.3 (377), 4.1.4.1 P909', 'K');
  if (!tank) P(items.filter(i => SP675.includes(i.e.un)), 'märk kollina "Förvaras åtskilt från antändningskällor".', 'ADR-S 3.3 (633)', 'K');
  // Tillstånd från behörig myndighet.
  const kop = items.filter(i => i.e.c === '1' && (i.e.un === '0190' || /N\.O\.S\./.test(i.e.sv)));
  P(kop, 'behörig myndighet ska ha godkänt godset. En kopia av godkännandet med transportvillkoren ska följa med godsdeklarationen.', 'ADR-S 5.4.1.2.1 c' + (kop.some(i => (i.e.sp || []).some(n => n === 16 || n === 178)) ? ', 3.3 (16, 178)' : ''), 'P!');
  P(sp(16), 'prov som inte är fuktat eller flegmatiserat: högst 10 kg i små förpackningar. Fuktat eller flegmatiserat: högst 25 kg.', 'ADR-S 3.3 (16)', 'K');
  P(sp(250), 'får köras först när ISP eller OPCW har godkänt det. En kopia av godkännandet ska följa med godsdeklarationen.', 'ADR-S 3.3 (250)', 'P!');
  P(sp(272, 278, 288, 311), 'får bara köras med tillstånd från behörig myndighet. Kontrollera att tillståndet finns och följ villkoren.', 'ADR-S 3.3 (272, 278, 288, 311)', 'P!');
  P(sp(356), 'systemet ska vara godkänt av behörig myndighet i tillverkningslandet. Skriv det i godsdeklarationen, eller ta med en kopia av tillståndet.', 'ADR-S 3.3 (356)', 'P');
  P(sp(266), 'får inte köras om det har mindre alkohol, vatten eller flegmatiseringsmedel än namnet anger. Då krävs särskilt tillstånd från behörig myndighet.', 'ADR-S 3.3 (266)', 'L!');
  P(sp(645), 'myndighetens certifikat om klassificering krävs före transporten. Fyll i fyrverkeribeteckningen (XX/YYZZZZ) i godsdeklarationen. Appen skriver då texten som krävs.', 'ADR-S 3.3 (645), 5.4.1.2.1 g', 'P');
  return out;
}
const notAdr = e => free(e) || !!SPEC55[e.un] || !!spOf(e) || /omfattas inte/i.test(e.pg || '');
// Krav för torris och gasbehandlad lastbärare. Gäller också tillsammans med annat gods (5.5.2.1.2, 5.5.3.2.2).
function spec55(items) {
  const out = [], has = un => items.some(i => i.e.un === un);
  if (has('1845')) out.push(
    ['UN 1845 (torris): kvävningsrisk. Använd ett väl ventilerat fordon (koldioxid under 0,5 %, syre över 19,5 %). Är det inte väl ventilerat: gas får inte kunna gå från lastutrymmet till förarutrymmet, och varningsmärke för kvävning ska sitta vid varje ingång.', 'ADR-S 5.5.3.3.3, 5.5.3.6.1', 'L!'],
    ['Bedöm risken för kvävning: mängd, tid och ventilation. Bara om det inte finns någon faktisk risk får märket och uppgifterna i handlingen vara borta.', 'ADR-S 5.5.3.1.5', 'L'],
    ['Vädra lastutrymmet innan någon går in. Ta bort märket först när fordonet är vädrat och torrisen är lossad.', 'ADR-S 5.5.3.6.1', 'L!'],
    ['Kollin med torris: märk med "KOLDIOXID, FAST" eller "TORRIS" när torrisen är last. Kyler torrisen annat gods i kollit: märk med "KOLDIOXID, FAST, SOM KYLMEDEL". Kollit ska släppa ut gas, annars kan det sprängas.', 'ADR-S 5.5.3.3.2, 5.5.3.4.1', 'K!'],
    ['Oförpackad torris: minst 30 mm isolering mot fordonets metall. Ligger torrisen runt kollin: säkra kollina så att de ligger kvar när torrisen har försvunnit.', 'ADR-S 5.5.3.5.1, 5.5.3.5.2', 'L'],
    ['Är fordonet inte helt ventilerat före transporten: skriv "UN 1845, KOLDIOXID, FAST" i en handling som följer med. Kyler torrisen annat gods: "UN 1845, KOLDIOXID, FAST, SOM KYLMEDEL".', 'ADR-S 5.5.3.7.1', 'P'],
    ['Torris (UN 1845): är fordonet inte väl ventilerat, sätt varningsmärke för kvävning (minst 150 × 250 mm) vid varje ingång.', 'ADR-S 5.5.3.6.1, 5.5.3.6.2', 'U'],
    ['Alla som hanterar eller kör torris ska ha utbildning för det.', 'ADR-S 5.5.3.2.4', 'F']);
  if (has('3359')) out.push(
    ['UN 3359 (gasbehandlad lastbärare): giftig gas kan finnas kvar. Gå inte in. Varningsmärke för gasbehandling (minst 400 × 300 mm) ska sitta vid varje ingång tills lastbäraren är vädrad och lossad.', 'ADR-S 5.5.2.3.1, 5.5.2.3.2', 'L!'],
    ['Lastbäraren ska kunna stängas så att så lite gas som möjligt kommer ut.', 'ADR-S 5.5.2.1.3', 'L'],
    ['Handling: "UN 3359, GASBEHANDLAD LASTBÄRARE, 9", datum och tid för gasbehandlingen, typ och mängd av medlet, och instruktion för att ta bort rester. Behövs inte om lastbäraren är helt vädrad och datumet står på varningsmärket.', 'ADR-S 5.5.2.4.1, 5.5.2.4.3, 5.5.2.4.4', 'P'],
    ['UN 3359: varningsmärke för gasbehandling (minst 400 × 300 mm) vid varje ingång.', 'ADR-S 5.5.2.3.1, 5.5.2.3.2', 'U'],
    ['Alla som hanterar lastbäraren ska ha utbildning för det.', 'ADR-S 5.5.2.2', 'F']);
  return out;
}
const friText = items => [...Object.keys(SPEC55).filter(un => items.some(i => i.e.un === un)).map(un => `UN ${un}${un === '1845' ? ' (torris)' : ''}: bara ADR-S ${SPEC55[un]} gäller.`), ...['363', '666'].map(n => items.filter(i => spOf(i.e) === n)).filter(g => g.length).map(g => `${unqOf(g)}: bara villkoren i ADR-S 3.3 (${spOf(g[0].e)}) gäller.`), ...[['LQ', '3.4'], ['EQ', '3.5']].map(([k, n]) => [k, n, items.filter(i => i.e.how === k)]).filter(x => x[2].length).map(([k, n, g]) => `${unqOf(g)}: ${HOW[k].toLowerCase().replace(/[a-z]q/, x => x.toUpperCase())}. Bara ADR-S ${n} gäller.`)].join(' ') || 'Lasten omfattas inte av ADR.';
// tk i adr.json: A = tankkod (kolumn 12), U = UN-tank (kolumn 10), I = IBC (kolumn 8).
// FoBu har IBC-behållare på 2 m³ (SäkI 13 bilaga 1). BB4 och B7: högst 450 liter. B8: inte i ren form.
const pi = (e, k) => (e.pi || []).includes(k), ibc450 = e => pi(e, 'BB4') || pi(e, 'B7'), renEj = e => pi(e, 'B8') && e.rn !== 'mix';
const inTank = (e, v) => v === 'tank' ? /A/.test(e.tk || '') : v === 'tankc' ? /[AU]/.test(e.tk || '') : v === 'fobu' ? e.c === '3' && /I/.test(e.tk || '') && !ibc450(e) && !renEj(e) : true;
// Varor som gör att fordonsvalet är förbjudet. FoBu: resten av lasten kan vara kollin, därför räcker en vara som får vara i IBC.
const blockPre = b => b.ask ? 'STOPP: ' : 'FÖRBJUDET: '; // ask: användaren måste svara på en fråga först
const tu6 = e => (e.tu || []).includes(6); // giftig gas: inte i tank om LC50 är under 200 ppm
function tankBad(items, v) {
  const k = vehOf(v).kind; if (!DB.tank || !['tank', 'ibc'].includes(k)) return [];
  const g = items.filter(i => (!notAdr(i.e) || spOf(i.e)) && !forbidden(i.e)), bad = g.filter(i => !inTank(i.e, v));
  return k === 'ibc' && bad.length < g.length ? [] : bad;
}
// Organiska peroxider, självreaktiva och polymeriserande ämnen: högst 20 000 kg per transportenhet, också i tank (ADR-S 7.5.5.3, CV15).
const PEROX = 20000;
const perox = items => { const g = items.filter(i => !free(i.e) && (i.e.cv || []).includes(15)); return { g, q: clean(g.reduce((a, i) => a + i.qty, 0)), l: g.some(i => stOf(i) !== 'S') }; };
// Null = tillåtet. Annars { k, t: text, s: källa, stop: text som stoppar godsdeklarationen }.
function vehBlock(items, v, mix) {
  const forb = items.filter(i => forbidden(i.e));
  if (forb.length) return { k: 'forb', t: `${unqOf(forb)} får inte transporteras. Ta bort det från lasten.`, s: 'ADR-S tabell A', stop: 'Lasten har gods som är förbjudet att transportera.' };
  const lq = items.filter(i => free(i.e)), eqN = items.filter(i => i.e.how === 'EQ').reduce((a, i) => a + i.qty, 0);
  if (lq.length && vehOf(v).kind === 'tank') return { k: 'lq', t: `${unqOf(lq)} är kollin i begränsad eller reducerad mängd (LQ, EQ). Appen räknar all last som last i tanken. Välj ett annat fordon.`, s: 'ADR-S 3.4.2, 3.5.2', stop: 'LQ och EQ får inte vara last i tank. Välj ett annat fordon.' };
  if (eqN > (v === 'trailer' ? 2000 : 1000)) return { k: 'eq', t: `${fmt(eqN)} kollin i reducerad mängd (EQ). Högst 1000 kollin får vara i ett fordon eller en container.`, s: (S.mode === 'MIL' ? 'SäkI 13 kap 2 mom 66, ' : '') + 'ADR-S 3.5.5', stop: 'För många kollin i reducerad mängd (EQ). Högst 1000 per fordon.' };
  const tb = tankBad(items, v);
  if (tb.length && v === 'fobu') {
    const s4 = tb.filter(i => ibc450(i.e)), fr = tb.filter(i => i.e.c === '3' && pi(i.e, 'B8') && !i.e.rn), rn = tb.filter(i => i.e.c === '3' && i.e.rn === 'ren'), st = (S.mode === 'MIL' ? 'SäkI 13 bilaga 1, ' : '') + 'ADR-S 4.1.4.2 IBC02';
    if (fr.length) return { k: 'ibc', ask: 'Svara om ren form', t: `${unqOf(fr)} får inte vara i IBC-behållare i ren form, för ångtrycket är för högt. Svara i Räkna om ämnet är i ren form eller i en blandning.`, s: st + ' (B8)', stop: `${unqOf(fr)} i FoBu: svara i Räkna om ämnet är i ren form.` };
    if (rn.length) return { k: 'ibc', t: `${unqOf(rn)} i ren form får inte vara i IBC-behållare (FoBu). Ångtrycket är för högt. Välj ett annat fordon.`, s: st + ' (B8)', stop: `${unqOf(rn)} i ren form får inte lastas i FoBu. Välj ett annat fordon.` };
    if (s4.length) return { k: 'ibc', t: `${unqOf(s4)} får bara vara i IBC-behållare på högst 450 liter. FoBu har behållare på 2000 liter. Välj ett annat fordon.`, s: `${st} (${[s4.some(i => pi(i.e, 'BB4')) && 'BB4', s4.some(i => pi(i.e, 'B7')) && 'B7'].filter(Boolean).join(', ')})`, stop: `${unqOf(s4)} får inte lastas i FoBu. Behållaren får vara högst 450 liter. Välj ett annat fordon.` };
  }
  if (tb.length) return v === 'fobu'
    ? { k: 'tank', t: `${unqOf(tb)} får inte lastas i FoBu. FoBu är IBC-behållare för brandfarlig vätska (klass 3). Välj ett annat fordon.`, s: (S.mode === 'MIL' ? 'SäkI 13 sid 126, ' : '') + 'ADR-S tabell A kolumn 8, 4.1.4.2', stop: `${unqOf(tb)} får inte lastas i FoBu. Välj ett annat fordon.` }
    : { k: 'tank', t: `${unqOf(tb)} får inte lastas i ${v === 'tank' ? 'tankbil' : 'tankcontainer'}. Lasta det som kollin i godkända förpackningar på ett annat fordon. Appen räknar all last som last i tanken.${tb.some(i => ['1001', '1067', '1076', '1081'].includes(i.e.un)) ? ' Undantag: batterifordon och MEG-container (TU17, TU40).' : ''}`, s: v === 'tank' ? 'ADR-S 7.4.1, 4.3.2.1.1, tabell A kolumn 12' : 'ADR-S 7.4.1, 4.2.5.1.1, 4.3.2.1.1, tabell A kolumn 10 och 12', stop: `${unqOf(tb)} får inte lastas i ${v === 'tank' ? 'tankbil' : 'tankcontainer'}. Välj ett annat fordon.` };
  const lc = vehOf(v).kind === 'tank' ? items.filter(i => tu6(i.e) && i.lc !== 'ok') : [], lag = lc.filter(i => i.lc === 'lag');
  if (lag.length) return { k: 'lc', t: `${unqOf(lag)} har LC50 under 200 ppm och får inte lastas i tank. Välj ett annat fordon.`, s: 'ADR-S 4.3.5 TU6', stop: `${unqOf(lag)} får inte lastas i tank när LC50 är under 200 ppm. Välj ett annat fordon.` };
  if (lc.length) return { k: 'lc', ask: 'Svara om LC50', t: `${unqOf(lc)} får bara lastas i tank om LC50 är minst 200 ppm. Svara på frågan om LC50 i Räkna. Värdet står i säkerhetsdatabladet.`, s: 'ADR-S 4.3.5 TU6', stop: `${unqOf(lc)} i tank: svara på frågan om LC50 i Räkna.` };
  const x = exCheck({ items });
  if (x && x.over) return { k: 'ex', t: `${fmt(x.kg)} kg explosivämne (${x.key}) är mer än EX/III får lasta (${fmt(x.iii)} kg). Dela lasten på flera transporter.`, s: 'ADR-S 7.5.5.2.1' + (S.mode === 'MIL' ? ', SäkI 13 kap 2 mom 92' : ''), stop: 'För mycket explosivämne för en transportenhet. Dela lasten.' };
  const px = perox(items);
  if (px.q > PEROX) return { k: 'px', t: `${fmt(px.q)} ${px.l ? 'kg eller liter' : 'kg'} av ${unqOf(px.g)}. Högst 20 000 kg organiska peroxider, självreaktiva och polymeriserande ämnen får vara på transportenheten. Dela lasten på flera transporter.${px.l ? ' Appen räknar 1 liter som 1 kg.' : ''}`, s: 'ADR-S 7.5.5.3, 7.5.11 CV15', stop: 'För mycket organiska peroxider, självreaktiva eller polymeriserande ämnen för en transportenhet. Dela lasten.' };
  if (mix.conf.length) {
    const sp = splitLoad(items, mix.conf);
    if (v !== 'trailer' || !sp.ok) return { k: 'mix', t: `Lasten har gods som inte får lastas ihop. ${sp.ok ? 'Välj Lastbil + släp och dela lasten, eller kör flera transporter.' : 'Det går inte att dela på bil och släp. Kör flera transporter.'}`, s: 'ADR-S 7.5.2.1, 7.5.2.2' + (S.mode === 'MIL' ? ', SäkI 13 kap 2 mom 54, 91' : ''), stop: 'Lasten har gods som inte får lastas ihop. Dela lasten.' };
  }
  return null;
}
// Dela lasten i två grupper (bil, släp) så att inget par i samma grupp är förbjudet. Samlastning gäller per fordon.
const itemKey = i => i.e.id + '|' + (i.e.cl || '') + (i.e.how ? '|' + i.e.how : '');
function splitLoad(items, conf) {
  const col = new Map(), keys = [...new Set(items.map(itemKey))];
  for (const k0 of keys) {
    if (col.has(k0) || !conf.some(c => c.includes(k0))) continue;
    col.set(k0, 0); const todo = [k0];
    while (todo.length) {
      const k = todo.pop();
      for (const c of conf) {
        if (!c.includes(k)) continue;
        const o = c[0] === k ? c[1] : c[0];
        if (!col.has(o)) { col.set(o, 1 - col.get(k)); todo.push(o); } else if (col.get(o) === col.get(k)) return { ok: false };
      }
    }
  }
  return { ok: true, car: items.filter(i => !col.get(itemKey(i))), trl: items.filter(i => col.get(itemKey(i)) === 1) };
}
const splitText = p => `Bil: ${unqOf(p.car)}. Släp: ${unqOf(p.trl)}.`;

// Klass 1, flera underklasser: farligaste gäller. 1.5D + 1.2 = 1.1 (ADR-S 5.3.1.1.2, 7.5.5.2.2).
const DIVORD = ['1.1', '1.5', '1.2', '1.3', '1.6', '1.4'];
function class1Div(items) {
  const ex = act(items).filter(i => i.e.c === '1' && /^1\.[1-6]/.test(i.e.cl || ''));
  if (!ex.length) return null;
  const divs = DIVORD.filter(d => ex.some(i => i.e.cl.startsWith(d)));
  const rule15 = divs.includes('1.2') && ex.some(i => i.e.cl === '1.5D');
  const grps = [...new Set(ex.map(i => i.e.cl.slice(3)))];
  return { div: rule15 ? '1.1' : divs[0], grp: grps.length === 1 ? grps[0] : '', divs, rule15, mixed: divs.length > 1 };
}

// Samlastning (ADR-S 7.5.2.1, 7.5.2.2, 7.5.2.4). Kontrollerat mot ADR-S 2027 sid 1288–1290.
const MIXG = { A: 'A', B: 'BDS', C: 'CDEGNS', D: 'BCDEGNS', E: 'CDEGNS', F: 'FS', G: 'CDEGS', H: 'HS', J: 'JS', L: 'L', N: 'CDENS', S: 'BCDEFGHJNS' };
const NITRATES = ['1942', '2067', '3375', '1451', '2722', '1486', '1477', '1498', '1446', '2464', '1454', '1474', '1507'];
// Klass 1 med ammoniumnitrat eller andra ammoniumsalter (2.2.1.4, särbestämmelse 267).
const AMSALT = ['0004', '0081', '0082', '0222', '0241', '0331', '0332', '0402'];
function mixKind(e) {
  const l = labelsOf(e), p = l[0] || '';
  if (e.c === '1' && ['1', '1.4', '1.5', '1.6'].includes(p)) return { x: true, div: (e.cl || '').slice(0, 3), g: (e.cl || '').slice(3), p };
  if (p === '4.1' && l.includes('1')) return { p: '4.1+1' };
  if (p === '5.2' && l.includes('1')) return { p: '5.2+1' };
  return { p };
}
function mixCheck(items, lq = []) {
  const out = [], seen = new Set(); let A, B, ka, kb;
  out.conf = []; // par som inte får stå på samma fordon
  const add = (bad, t, s) => { if (bad) out.conf.push([itemKey(A), itemKey(B)]); if (!seen.has(t)) { seen.add(t); out.push({ bad, t, s }); } };
  const u = [...new Map(items.map(i => [itemKey(i), i])).values()];
  const nm = i => `UN ${i.e.un} (${i.e.c === '1' ? i.e.cl : 'klass ' + i.e.c})`;
  for (let a = 0; a < u.length; a++) for (let b = a + 1; b < u.length; b++) {
    A = u[a]; B = u[b]; ka = mixKind(A.e); kb = mixKind(B.e);
    if (ka.x && kb.x) {
      const ga = ka.g, gb = kb.g; if (!ga || !gb) continue;
      if (!(MIXG[ga] || '').includes(gb)) { add(true, `${nm(A)} och ${nm(B)}: samhanteringsgrupp ${ga} och ${gb} får inte lastas i samma fordon eller container.`, 'ADR-S 7.5.2.2'); continue; }
      const pr = [ga, gb].sort().join('');
      if (pr === 'BD') add(false, `${nm(A)} och ${nm(B)}: grupp B och D bara om de är effektivt åtskilda (skilda utrymmen eller godkänt skyddssystem). Kopia av myndighetens godkännande med godsdeklarationen.`, 'ADR-S 7.5.2.2 a), 5.4.1.2.1 d)');
      const k83 = A.e.un === '0083' ? B : B.e.un === '0083' ? A : null;
      if (k83 && AMSALT.includes(k83.e.un)) add(false, `UN 0083 och ${nm(k83)}: UN 0083 med klorater ska hållas åtskilt från sprängämnen med ammoniumnitrat eller andra ammoniumsalter. ADR-S säger inte hur. Lasta dem inte ihop innan ni har frågat säkerhetsrådgivaren.`, 'ADR-S 3.3 (267)');
      if (ga === 'N' && gb === 'N' && A.e.un !== B.e.un) add(false, `${nm(A)} och ${nm(B)}: olika föremål 1.6N bara om provning visar att ingen extra risk finns. Annars räknas de som 1.1.`, 'ADR-S 7.5.2.2 b)');
      if ((ga === 'N') !== (gb === 'N') && 'CDE'.includes(ga === 'N' ? gb : ga)) add(false, `Grupp N tillsammans med C, D eller E: föremålen i grupp N räknas som grupp D.`, 'ADR-S 7.5.2.2 c)');
      if (ga === 'L' && A.e.un !== B.e.un) add(true, `${nm(A)} och ${nm(B)}: grupp L får bara lastas med ämnen av samma slag.`, 'ADR-S 7.5.2.2 d)');
      continue;
    }
    if (kb.x) { [A, B] = [B, A]; [ka, kb] = [kb, ka]; }
    // UN 2211 och 3314 har ingen etikett, men särbestämmelse 675 förbjuder klass 1 utom 1.4S.
    if (SP675.includes(A.e.un) || SP675.includes(B.e.un)) {
      if (ka.x && !(ka.div === '1.4' && ka.g === 'S')) add(true, `${nm(A)} och ${nm(B)}: får inte lastas ihop. Bara 1.4S är tillåtet.`, 'ADR-S 3.3 (675)');
      continue;
    }
    // Ingen etikett i tabell A (t.ex. UN 3537–3548): etiketten beror på innehållet. Klass 7 undantagna kollin har ingen etikett.
    if (!kb.p || !ka.p) { const N = kb.p ? A : B, O = kb.p ? B : A; if ((ka.x || kb.x || /\+1/.test(ka.p + kb.p)) && N.e.c !== '7' && !forbidden(N.e)) add(false, `${nm(O)} och ${nm(N)}: etiketten för UN ${N.e.un} beror på innehållet. Kontrollera etiketten före samlastning.`, 'ADR-S 5.2.2.1.12, 7.5.2.1'); continue; }
    // SäkI kap 2 mom 91 nämner bara undantaget för 1.4S, inte de andra undantagen i 7.5.2.1.
    if (S.mode === 'MIL' && ka.x && (['2990', '3072'].includes(B.e.un) || (A.e.un === '0503' && B.e.un === '3268'))) add(false, `${nm(A)} och ${nm(B)}: tillåtet i ADR-S, men SäkI nämner inte undantaget. Fråga säkerhetsrådgivare.`, 'ADR-S 7.5.2.1, SäkI 13 kap 2 mom 91');
    if (ka.x) {
      if (['2990', '3072'].includes(B.e.un)) continue;
      if (ka.div === '1.4') {
        if (['4.1+1', '5.2+1'].includes(kb.p)) { add(true, `${nm(A)} och ${nm(B)}: klass 1.4 får inte lastas med etikett ${kb.p}.`, 'ADR-S 7.5.2.1'); continue; }
        if (ka.g === 'S' || (A.e.un === '0503' && B.e.un === '3268')) continue;
        add(true, `${nm(A)} och ${nm(B)}: klass 1.4 (inte grupp S) får inte lastas med etikett ${kb.p}.`, 'ADR-S 7.5.2.1 a)');
      } else if (ka.p === '1' && kb.p === '5.1' && NITRATES.includes(B.e.un) && /^BLANDSPRÄNGÄMNE/.test(A.e.sv || '') && A.e.un !== '0083') {
        add(false, `${nm(A)} med ${nm(B)}: tillåtet om nitratet räknas som blandsprängämne i klass 1 (storetiketter, separation, stuvning, högsta last).${S.mode === 'MIL' ? ' SäkI nämner inte undantaget. Fråga säkerhetsrådgivare.' : ''}`, S.mode === 'MIL' ? 'ADR-S 7.5.2.1 d), SäkI 13 kap 2 mom 91' : 'ADR-S 7.5.2.1 d)');
      } else add(true, `${nm(A)} och ${nm(B)}: klass 1 (etikett ${ka.p}) får inte lastas med etikett ${kb.p}.`, 'ADR-S 7.5.2.1');
      continue;
    }
    for (const [x, y, ok] of [[ka, kb, ['4.1+1']], [kb, ka, ['4.1+1']], [ka, kb, ['5.2', '5.2+1']], [kb, ka, ['5.2', '5.2+1']]])
      if (x.p === ok[ok.length - 1] && !ok.includes(y.p)) add(true, `${nm(A)} och ${nm(B)}: etikett ${x.p} får inte lastas med etikett ${y.p}.`, 'ADR-S 7.5.2.1');
  }
  const noLq = u.filter(i => mixKind(i.e).x && mixKind(i.e).div !== '1.4' && !['0161', '0499'].includes(i.e.un));
  noLq.forEach(x => lq.forEach(y => { A = x; B = y; add(true, `${nm(x)} och UN ${y.e.un} i begränsad mängd (LQ): får inte lastas ihop. LQ får bara lastas med klass 1.4, UN 0161 och UN 0499.`, 'ADR-S 7.5.2.4' + (S.mode === 'MIL' ? ', SäkI 13 kap 2 mom 67' : '')); }));
  if (noLq.length && !lq.length) add(false, 'Gods i begränsad mängd (LQ) får inte lastas med denna klass 1-last.', 'ADR-S 7.5.2.4');
  return out;
}



// EX/II och EX/III (ADR-S 7.5.5.2.1, 7.5.5.2.2, V2)
const EXL = { II: { '1.1A': 6.25, '1.1': 1000, '1.2': 3000, '1.3': 5000, '1.4': 15000, '1.5': 5000, '1.6': 5000 }, III: { '1.1A': 18.75, '1.1': 16000, '1.2': 16000, '1.3': 16000, '1.4': 16000, '1.5': 16000, '1.6': 16000 } };
function exCheck(r) {
  const ex = act(r.items).filter(i => i.e.c === '1' && /^1\.[1-6]/.test(i.e.cl || ''));
  if (!ex.length) return null;
  const notS = ex.filter(i => !i.e.cl.endsWith('S'));
  const kg = clean(notS.reduce((a, i) => a + i.qty, 0));
  if (!notS.length) return { kg: 0, key: '1.4S', ii: Infinity, iii: Infinity, need: 'Bara 1.4S: ingen gräns för mängden.' };
  const c1 = class1Div(notS.map(i => i));
  const key = c1.div === '1.1' && notS.some(i => i.e.cl === '1.1A') ? '1.1A' : c1.div;
  const ii = EXL.II[key], iii = EXL.III[key];
  const need = kg <= ii ? 'EX/II eller EX/III räcker.' : kg <= iii ? 'EX/III krävs. EX/II räcker inte.' : 'För mycket för en transportenhet. Dela lasten.';
  // Särbestämmelse 651 (UN 0336): inget krav på EX-fordon under gränserna. Bil + släp: högst 3000 kg per fordon.
  const free = notS.every(i => i.e.un === '0336') && kg <= (S.veh === 'trailer' ? 4000 : 3000);
  return { kg, key, ii, iii, free, need: free ? `EX-fordon krävs inte för UN 0336: högst 4000 kg på transportenheten och högst 3000 kg per fordon.` : need, over: kg > iii, iiiOnly: kg > ii };
}
function exCard(r) {
  const x = exCheck(r); if (!x || (r.level !== 'FULL' && !x.over)) return ''; // under 1.1.3.6 krävs inte EX (del 9 och V2 gäller inte)
  const f = v => v === Infinity ? 'obegränsat' : fmt(v) + ' kg';
  return `<div class="card"><b>Klass 1: fordon EX/II eller EX/III</b>
  <div>Nettovikt explosivämne (utan grupp S): <b>${fmt(x.kg)} kg</b>. Räknas som: <b>${esc(x.key)}</b></div>
  <table class="ex"><tr><th></th><th>Högst</th><th></th></tr>
  <tr><td>EX/II</td><td>${f(x.ii)}</td><td class="${x.kg > x.ii ? 'no' : 'ok'}">${x.kg > x.ii ? '✕' : '✓'}</td></tr>
  <tr><td>EX/III</td><td>${f(x.iii)}</td><td class="${x.kg > x.iii ? 'no' : 'ok'}">${x.kg > x.iii ? '✕' : '✓'}</td></tr></table>
  <div class="${x.over ? 'no' : ''}"><b>${esc(x.need)}</b></div>
  <div class="muted">EX/II + EX/III i samma ekipage: gränsen för EX/II gäller för hela ekipaget. Gäller gods med V2 i tabell A kolumn 16. Släp (inte påhängsvagn) som är EX/II eller EX/III får dras av annan bil.</div>
  <details class="sub"><summary>Hela tabellen</summary><table class="ex"><tr><th>Riskgrupp</th><th>EX/II</th><th>EX/III</th></tr>${Object.keys(EXL.II).map(k => `<tr${k === x.key ? ' class="on"' : ''}><td>${k}${k === '1.1' ? ' (ej A)' : k === '1.4' ? ' (ej S)' : ''}</td><td>${fmt(EXL.II[k])}</td><td>${fmt(EXL.III[k])}</td></tr>`).join('')}<tr><td>1.4S</td><td>obegränsat</td><td>obegränsat</td></tr></table></details>
  ${src('ADR-S 7.5.5.2.1, 7.5.5.2.2, 7.2.4 V2' + (x.free ? ', 3.3.1 (651)' : '') + (S.mode === 'MIL' ? ', SäkI 13 kap 2 mom 92' : ''))}</div>`;
}

// ---------- Fordon och märkning (ADR-S 5.3.1, 5.3.2) ----------
// [id, namn, typ, container]. Typ: pkg = kollin, tank = tank, ibc = fordonsburen tankutrustning (IBC).
const VEH = [['van', 'Skåpbil', 'pkg'], ['truck', 'Lastbil', 'pkg'], ['trailer', 'Lastbil + släp', 'pkg'], ['hook', 'Lastväxlare + container', 'pkg', true], ['fobu', 'FoBu (IBC)', 'ibc'], ['tankc', 'Tankcontainer', 'tank', true], ['tank', 'Tankbil', 'tank']];
const vehOf = v => { const x = VEH.find(y => y[0] === v) || VEH[1]; return { v: x[0], t: x[1], kind: x[2], cont: !!x[3] }; };
const isTank = v => vehOf(v).kind !== 'pkg';
// Röd knapp = lasten får inte köras på det fordonet.
const vehButtons = (r, list) => `<div class="seg wrap">${list.map(([v, t]) => { const b = r.items.length && vehBlock(r.items, v, r.mix); return `<button data-act="veh" data-v="${v}" class="${v === S.veh ? 'on' : ''}${b ? ' forb' : ''}">${t}${b ? `<small>⛔ ${b.ask || 'Förbjudet'}</small>` : ''}</button>`; }).join('')}</div>`;
// Storetiketter. all = container eller tank: alla etiketter (5.3.1.2, 5.3.1.4). Annars bara klass 1 och 7 (5.3.1.5), med sekundärfaror.
// 9A blir 9 (5.3.1.1.4). 7A, 7B, 7C blir 7D (5.3.1.1.3). 7E är ingen storetikett.
function placardsOf(items, all) {
  const c1 = class1Div(items), s14 = i => i.e.cl === '1.4S', out = c1 && !(c1.div === '1.4' && c1.grp === 'S') ? [c1.div + c1.grp] : [];
  items.filter(i => all || (i.e.c === '1' && !s14(i)) || i.e.c === '7').forEach(i => labelsOf(i.e).forEach(l => {
    if (i.e.c === '1' && ['1', '1.4', '1.5', '1.6'].includes(l)) return;
    const p = l === '9A' ? '9' : l === '7E' ? '' : l[0] === '7' ? '7D' : /^\d(\.\d)?$/.test(l) ? l : '';
    if (p && !out.includes(p)) out.push(p);
  }));
  return out;
}
// Miljöfarligt (5.2.1.8, 5.3.6). UN 3077 och 3082 är alltid det. Bensin: SäkI 13 kap 2 mom 124. Andra ämnen: användaren väljer efter säkerhetsdatabladet.
const ENV_UN = ['3077', '3082'], ENV_STD = ['1202', '1203', '1223', '1268', '1863'], FUEL = ['1202', '1203', '1223', '1268', '1863', '3475'];
const isEnv = i => { const un = i.e ? i.e.un : (byId(i.id) || {}).un; return ENV_UN.includes(un) || (i.env ?? ENV_STD.includes(un)); };
function envBox(r) {
  const list = act(r.items); if (!list.length || r.block) return '';
  return `<div class="para"><b>Miljöfarligt gods?</b><div class="chips env">${list.map(i => `<button data-act="env" data-i="${i.idx}" class="${isEnv(i) ? 'on' : ''}" ${ENV_UN.includes(i.e.un) ? 'disabled' : ''}>${isEnv(i) ? '☑' : '☐'} UN ${esc(i.e.un)}</button>`).join('')}</div>
  <div class="muted">Se säkerhetsdatabladet eller märket med fisk och träd på kollit. Appen vet inte detta för alla ämnen. Bensin, diesel, fotogen och flygbränsle är förvalda, för de är normalt miljöfarliga. Ändra om säkerhetsdatabladet säger annat.</div>${src('ADR-S 5.2.1.8.1, 5.3.6.1, 5.4.1.1.18' + (S.mode === 'MIL' ? ', SäkI 13 kap 2 mom 48, 124' : ''))}</div>`;
}
// Flera drivmedel i samma tankekipage: skylt fram och bak för ämnet med lägst flampunkt räcker (5.3.2.1.3). UN 3475 går alltid först.
const fuelRank = e => e.un === '3475' ? 0 : e.un === '1203' ? 2 : e.un === '1202' ? 5 : e.pg === 'I' ? 1 : e.pg === 'II' ? 3 : 4;
function marking(r) {
  const m = markBase(r);
  if (!r.block) {
    if (lqKg(r.items) > 8000) m.txt.push(['Begränsad mängd (LQ) över 8 ton brutto: transportenhet med totalvikt över 12 ton ska ha LQ-märket (minst 250 × 250 mm) fram och bak. Orange skyltar räcker om de krävs för annat gods.', 'ADR-S 3.4.13–3.4.15']);
    if (r.items.some(i => i.e.un === '1845')) m.txt.push(['Torris: varningsmärke för kvävning (minst 150 × 250 mm) vid varje ingång om fordonet inte är väl ventilerat.', 'ADR-S 5.5.3.6.1, 5.5.3.6.2']);
    if (r.items.some(i => i.e.un === '3359')) m.txt.push(['Gasbehandlad lastbärare: varningsmärke för gasbehandling (minst 400 × 300 mm) vid varje ingång. Ingen storetikett 9 för UN 3359.', 'ADR-S 5.5.2.3.1, 5.5.2.3.2, 5.5.2.3.5']);
  }
  return m;
}
// Hett ämne i tank (5.3.3). 2 = alltid märke, 1 = märke om ämnet är minst 100 °C (smälta ämnen).
const hotOf = e => e.un === '3257' || (e.un === '3256' && !/under 100 °C/.test(e.sv)) ? 2 : /(^|[ ,])SMÄLT($|[ ,])/.test(e.sv) ? 1 : 0;
function markBase(r) {
  const V = vehOf(S.veh), v = V.v, full = r.level === 'FULL', tankV = V.kind === 'tank', cont = V.cont, mil = S.mode === 'MIL';
  const sk = (a, m) => mil && m ? `${a}, SäkI 13 kap 2 mom ${m}` : a;
  const m = { v, full, block: null, txt: [], front: null, rear: null, side: [], plc: [], parts: [], ibc: [] };
  const T = (t, s, no) => m.txt.push([t, s, no]);
  if (!r.items.length) return m;
  if (!act(r.items).length) { m.full = false; const m3 = r.items.some(i => spOf(i.e) === '363'); T(friText(r.items) + (m3 ? ` Inga orange skyltar på fordonet, utom när ${over1000(r.items.filter(i => spOf(i.e) === '363'))} och färden går genom en tunnel med restriktion. Stora maskiner kan behöva etiketter eller storetiketter på maskinen. Se "${GRP.K}" längre ned.` : ' Inga orange skyltar och inga storetiketter.'), m3 ? 'ADR-S 3.3 (363 j–l)' : r.items.some(i => spOf(i.e)) ? 'ADR-S 3.3 (666)' : r.items.some(i => i.e.how) ? 'ADR-S 3.4.1, 3.5.1.1' : r.items.some(i => i.e.un === '1845') ? 'ADR-S 5.5.3.1.1' : r.items.some(i => i.e.un === '3359') ? 'ADR-S 5.5.2.1.1' : 'ADR-S tabell A'); return m; }
  if (r.block) { m.block = r.block; m.full = false; T(blockPre(r.block) + r.block.t, r.block.s, true); return m; }
  if (!full) {
    if (r.lvlOver) T(`${r.name} gäller inte för den här lasten. Välj ADR fullt. Då visar appen rätt skyltar och storetiketter.`, r.src, true);
    else T('Inga orange skyltar och inga storetiketter. Bara etiketter på kolli.', 'ADR-S 1.1.3.6.2 (kap 5.3 gäller inte)' + (mil ? ', SäkI 13 kap 1 mom 44' : ''));
    return m;
  }
  if (act(r.items).every(i => EXC7.includes(i.e.un))) { m.full = false; T('Undantagna kollin i klass 7: inga orange skyltar och inga storetiketter på fordonet.', 'ADR-S 1.7.1.5.1'); return m; }
  // Delar: bil och släp var för sig när lasten är delad.
  const sp = r.split && r.split.ok ? r.split : null, all = tankV || cont;
  m.parts = (sp ? [sp.car, sp.trl] : v === 'trailer' ? [r.items, r.items] : [r.items]).map(it => { const p = placardsOf(act(it), all); return [...p, ...(p.length && act(it).some(isEnv) ? ['M'] : []), ...(tankV && act(it).some(i => hotOf(i.e) === 2) ? ['H'] : [])]; });
  m.plc = [...new Set(m.parts.flat())];
  const plc = m.plc.filter(l => l !== 'M' && l !== 'H'), env = m.plc.includes('M');
  // Orange skyltar
  const subst = [...new Map(r.items.filter(i => !notAdr(i.e)).map(i => [i.e.un + '|' + (i.e.hn || ''), i.e])).values()];
  m.front = m.rear = [];
  if (tankV) {
    const low = [...subst].sort((a, b) => fuelRank(a) - fuelRank(b))[0];
    if (subst.length === 1) { m.only = true; m.front = m.rear = [low.hn, low.un]; T(`Ett ämne: orange skylt fram och bak med ${low.hn} / ${low.un}. Då behövs inga skyltar på tankens sidor. Gäller bara om inget annat gods finns på transportenheten.`, sk('ADR-S 5.3.2.1.6', v === 'tankc' ? '119' : '')); }
    else if (subst.length && subst.every(e => FUEL.includes(e.un))) {
      m.front = m.rear = [low.hn, low.un];
      T(`Flera drivmedel: orange skylt fram och bak för ämnet med lägst flampunkt räcker. Förslag: ${low.hn} / ${low.un}. Kontrollera flampunkten i säkerhetsdatabladen.${subst.some(e => e.un === '3475') ? ' UN 3475 ska alltid visas om det finns i lasten.' : ''}`, sk('ADR-S 5.3.2.1.3', v === 'tankc' ? '119' : '118'));
      if (subst.some(e => ['1268', '1863'].includes(e.un))) T('Regeln gäller UN 1268 och UN 1863 bara när de är flygbränsle.', 'ADR-S 5.3.2.1.3');
      T(`Du kan också välja: skylt utan siffror fram och bak, och sifferskylt på båda sidor av varje tankfack (${subst.map(e => e.hn + ' / ' + e.un).join(', ')}).`, 'ADR-S 5.3.2.1.1, 5.3.2.1.2');
    } else if (subst.length) { m.side = subst.map(e => [e.hn, e.un]); T(`Orange skylt utan siffror fram och bak. Sifferskylt på båda sidor av varje tank eller tankfack: ${m.side.map(x => x.join(' / ')).join(', ')}.`, sk('ADR-S 5.3.2.1.1, 5.3.2.1.2', v === 'tankc' ? '119' : '')); }
  } else if (subst.length === 1 && subst[0].hn && isR7(subst[0]) && r.items.every(i => i.kl === 'ja')) {
    const e = subst[0]; m.only = true; m.front = m.rear = [e.hn, e.un];
    T(`Klass 7 som komplett last med ett UN-nummer: orange skylt fram och bak med ${e.hn} / ${e.un}. Finns det också gods som inte är farligt på transportenheten: skylt utan siffror fram och bak, och skylt med ${e.hn} / ${e.un} på båda sidor av ${cont ? 'containern' : 'fordonet'}.`, sk('ADR-S 5.3.2.1.1, 5.3.2.1.4, 5.3.2.1.6', '43'));
  } else T(`Orange skylt utan siffror fram och bak på ${v === 'trailer' ? 'ekipaget: fram på bilen, bak på släpet' : 'fordonet'}.`, sk('ADR-S 5.3.2.1.1', V.kind === 'ibc' ? '43, 120' : '43'));
  if (V.kind === 'ibc') {
    m.ibc = [...new Map(r.items.filter(i => inTank(i.e, 'fobu')).map(i => [i.e.un, i])).values()].map(i => ({ un: i.e.un, l: [...labelsOf(i.e), ...(isEnv(i) ? ['M'] : [])] }));
    m.ibc.forEach(b => T(`Varje IBC med UN ${b.un}: "UN ${b.un}" och etikett ${b.l.filter(l => l !== 'M').join(', ')} (minst 10 × 10 cm)${b.l.includes('M') ? ' och miljömärket' : ''} på två motstående sidor. Inga storetiketter för detta på fordonet.`, sk('ADR-S 5.2.1.4, 5.2.2.1.7' + (b.l.includes('M') ? ', 5.2.1.8.1, 5.2.1.8.2' : ''), '26, 123' + (b.l.includes('M') ? ', 124' : ''))));
    const rest = r.items.filter(i => !inTank(i.e, 'fobu'));
    if (rest.length) T(`${unqOf(rest)} får inte vara i FoBu. Appen räknar det som kollin på samma fordon.`, 'ADR-S tabell A kolumn 8, 4.1.4.2' + (mil ? ', SäkI 13 sid 126' : ''));
  }
  if (tankV) {
    const at = cont ? 'på tankcontainerns alla fyra sidor' : 'på båda långsidor och bak', how = `märke för förhöjd temperatur (röd triangel med termometer, sida minst 25 cm) ${at}`, h2 = r.items.filter(i => hotOf(i.e) === 2), h1 = r.items.filter(i => hotOf(i.e) === 1);
    if (h2.length) T(`${unqOf(h2)}: ${how}.`, 'ADR-S 5.3.3');
    m.hot1 = h1.map(i => i.e.un);
    if (h1.length) T(`${unqOf(h1)}: ${how}, om ämnet är minst 100 °C.`, 'ADR-S 5.3.3');
  }
  if (v === 'trailer' || v === 'hook') T(`Uppställt ${v === 'hook' ? 'växelflak' : 'släp'} med farligt gods i Sverige: orange skyltar, storetiketter och märken som krävs ska sitta kvar.`, sk('ADR-S bilaga S 10.2', '49'));
  if (v === 'trailer') {
    if (sp) T(`Dela lasten. Förslag: ${splitText(sp)} Bil och släp är två fordon.`, sk('ADR-S 7.5.2.1, 7.5.2.2', '54, 91'));
    T(`Om släpet kopplas loss under transport: släpet ska ha orange skylt bak.${mil ? ' Uppställt släp med farligt gods i Sverige: skylt även fram.' : ''}`, sk('ADR-S 5.3.2.1.1', '43, 49'));
  }
  if (plc.length) {
    const L = plc.join(', ');
    if (cont) T(`Storetiketter (${L}) på ${v === 'tankc' ? 'tankcontainerns' : 'containerns'} båda långsidor och båda gavlar. Syns de inte utanför fordonet: samma storetiketter på fordonets långsidor och bak.`, sk('ADR-S 5.3.1.2, 5.3.1.3', v === 'tankc' ? '46, 47, 122' : '46, 47'));
    else if (tankV) T(`Storetiketter (${L}) på båda långsidor och bak på tankfordonet. Olika ämnen i facken: storetikett vid varje fack.`, sk('ADR-S 5.3.1.4.1', '121'));
    else if (sp) [['bilen', m.parts[0]], ['släpet', m.parts[1]]].forEach(([n, p]) => { const q = p.filter(l => l !== 'M'); if (q.length) T(`Storetiketter på ${n} (${q.join(', ')}): båda långsidor och bak.`, sk('ADR-S 5.3.1.5', '45, 89')); });
    else T(`Storetiketter (${L}) på båda långsidor och bak på ${v === 'trailer' ? 'varje fordon som har sådan last (bil och/eller släp)' : 'fordonet'}.`, sk('ADR-S 5.3.1.5', plc.includes('7D') ? '45, 141' : '45, 89'));
    if (env) T('Miljömärke (fisk och träd, minst 25 × 25 cm) på samma platser som storetiketterna.', sk('ADR-S 5.3.6.1, 5.3.6.2', '48, 124'));
    if (r.c1 && r.c1.mixed && !sp) T(`Klass 1 med flera underklasser: bara storetikett ${plc[0]} för klass 1.`, sk('ADR-S 5.3.1.1.2', '89'));
  } else if (!cont && !tankV) T('Inga storetiketter krävs på fordon med bara kollin, utom klass 1 (inte 1.4S) och klass 7. Då krävs inte heller miljömärke på fordonet.', sk('ADR-S 5.3.1.5, 5.3.6.1', '45, 48'));
  if (r.items.some(i => /5\.2\.2\.1\.12/.test(i.e.lab || ''))) T('Föremål med farligt gods (UN 3537–3548): etikett och storetikett beror på innehållet. Kontrollera.', 'ADR-S 5.2.2.1.12');
  if (v === 'tankc' && m.side.length) T('Syns tankcontainerns sidoskyltar inte utanför fordonet: samma skyltar på fordonets långsidor (behövs inte om tanken är högst 3000 liter).', 'ADR-S 5.3.2.1.5');
  if (tankV && mil && subst.some(e => e.un === '1203') && subst.some(e => ['1202', '1223', '1268', '1863'].includes(e.un))) T('Bensin (UN 1203) får inte vara i facket bredvid UN 1202, 1223, 1268 eller 1863. Undantag: väggen mellan facken är minst lika tjock som tankskalet, eller det finns ett tomt fack eller tomt utrymme mellan dem.', 'SäkI 13 kap 2 mom 126');
  if (tankV && mil && subst.length > 1 && subst.some(e => e.un === '1863')) T('Flygdrivmedel (t.ex. UN 1863): bara utan samlastning och med särskilda fordon.', 'SäkI 13 kap 2 mom 126');
  if (v === 'hook') T('Är flaket ett växelflak (inte container)? Märk då som fordon med kollin.', 'ADR-S 5.3.1.2 Anm, 5.3.1.5');
  T('Orange skylt: 40 × 30 cm, reflekterande, svart kant 15 mm. Storetikett: minst 25 × 25 cm.', 'ADR-S 5.3.2.2.1, 5.3.1.7');
  return m;
}
const hexOf = l => l[0] === '9' ? '#fff' : (labColor(l)[0].match(/#[0-9a-f]{3,6}/i) || ['#fff'])[0];
function svgPlate(x, y, t) { const n = t && t.length; return `<g><rect x="${x}" y="${y}" width="34" height="${n ? 26 : 20}" fill="#f97316" stroke="#000" stroke-width="2"/>${n ? `<line x1="${x}" y1="${y + 13}" x2="${x + 34}" y2="${y + 13}" stroke="#000" stroke-width="1.5"/><text x="${x + 17}" y="${y + 10}" font-size="9" font-weight="700" text-anchor="middle">${esc(t[0])}</text><text x="${x + 17}" y="${y + 23}" font-size="9" font-weight="700" text-anchor="middle">${esc(t[1])}</text>` : ''}</g>`; }
function svgPlc(x, y, l, s = 13) { return `<g><rect x="${x - s}" y="${y - s}" width="${2 * s}" height="${2 * s}" transform="rotate(45 ${x} ${y})" fill="${hexOf(l)}" stroke="#000" stroke-width="1.5"/><text x="${x}" y="${y + 3}" font-size="8" font-weight="800" text-anchor="middle" fill="${hexOf(l) === '#2563eb' ? '#fff' : '#000'}">${esc(l)}</text></g>`; }
// Miljömärke: vit romb med träd och fisk (5.2.1.8.3), förenklat.
const svgEnv = (x, y, s = 13) => `<g><rect x="${x - s}" y="${y - s}" width="${2 * s}" height="${2 * s}" transform="rotate(45 ${x} ${y})" fill="#fff" stroke="#000" stroke-width="1.5"/><path d="M${x - 5} ${y + 3}v-11m0 5l-4-4m4 1l4-4" stroke="#000" stroke-width="1.6" fill="none"/><path d="M${x - 12} ${y + 3}h13" stroke="#000" stroke-width="1.4"/><ellipse cx="${x + 5}" cy="${y + 7}" rx="5" ry="2.4"/><path d="M${x + 9} ${y + 7}l4-3v6z"/></g>`;
// Märke för förhöjd temperatur: röd triangel med termometer (figur 5.3.3), förenklat.
const svgHot = (x, y, s = 13) => `<g><path d="M${x} ${y - s}L${x + s * 1.15} ${y + s}H${x - s * 1.15}z" fill="#fff" stroke="#dc2626" stroke-width="2.5" stroke-linejoin="round"/><path d="M${x} ${y - 4}v9" stroke="#dc2626" stroke-width="2"/><circle cx="${x}" cy="${y + 7}" r="2.6" fill="#dc2626"/></g>`;
const svgMark = (x, y, l, s) => l === 'H' ? svgHot(x, y, s) : l === 'M' ? svgEnv(x, y, s) : svgPlc(x, y, l, s);
// Rad(er) med storetiketter och sifferskyltar, centrerade och nedskalade så att alla syns.
function svgRow(cx, cy, w, h, marks, plates = []) {
  const all = [...marks.map(l => [l]), ...plates.map(p => [null, p])]; if (!all.length) return '';
  const per = all.length > 5 ? Math.ceil(all.length / 2) : all.length, rows = Math.ceil(all.length / per), k = Math.min(1, w / (per * 40), h / (rows * 38));
  return `<g transform="translate(${cx} ${cy}) scale(${Math.round(k * 1000) / 1000})">${all.map(([l, p], n) => { const r = Math.floor(n / per), nr = Math.min(per, all.length - r * per), x = (n % per - (nr - 1) / 2) * 40, y = (r - (rows - 1) / 2) * 38; return p ? svgPlate(x - 17, y - 13, p) : svgMark(x, y, l); }).join('')}</g>`;
}
function vehSvg(m) {
  const v = m.v, W = v === 'trailer' ? 420 : 360, G = 128, bad = !!m.block, RED = '#b91c1c';
  const wheel = x => `<circle cx="${x}" cy="${G}" r="11" fill="#222" stroke="#888" stroke-width="2"/>`;
  const cab = (x, w = 60) => `<path d="M${x} ${G - 6}V${G - 70}h${w - 20}l20 28V${G - 6}z" fill="#556" stroke="#aaa"/><rect x="${x + w - 26}" y="${G - 64}" width="14" height="18" fill="#9ab"/>`;
  const box = (x, w, h, f = '#445') => `<rect x="${x}" y="${G - 8 - h}" width="${w}" height="${h}" fill="${bad ? RED : f}" stroke="#aaa"/>`;
  const tankF = bad ? RED : '#ccc', bed = `<rect x="8" y="${G - 10}" width="262" height="6" fill="#333"/>`, stop = (x, y, s = 20) => `<text x="${x}" y="${y}" font-size="${s}" font-weight="800" text-anchor="middle" fill="#fff">${m.block && m.block.ask ? 'STOPP' : 'FÖRBJUDET'}</text>`;
  let g = '', front = 330; const rear = 6;
  // Ytor för märkning: [mitt x, mitt y, bredd, höjd]
  let area = [[135, G - 46, 235, 64]];
  if (v === 'van') { g = `<path d="M10 ${G - 6}V${G - 78}h250l40 40h36V${G - 6}z" fill="${bad ? RED : '#556'}" stroke="#aaa"/>` + wheel(60) + wheel(270); front = 336; }
  else if (v === 'trailer') { g = box(170, 170, 70) + cab(340) + wheel(200) + wheel(370) + box(6, 140, 70) + `<line x1="146" y1="${G - 14}" x2="170" y2="${G - 14}" stroke="#aaa" stroke-width="3"/>` + wheel(40) + wheel(115); area = [[255, G - 46, 155, 60], [80, G - 50, 110, 56]]; front = 400; }
  else if (v === 'tankc') { g = bed + `<rect x="12" y="${G - 84}" width="244" height="74" fill="none" stroke="#aaa" stroke-width="3"/><rect x="18" y="${G - 78}" width="232" height="62" rx="30" fill="${tankF}" stroke="#888"/>` + cab(270) + wheel(50) + wheel(90) + wheel(300); area = [[134, G - 47, 200, 56]]; }
  else if (v === 'tank') { g = `<rect x="10" y="${G - 80}" width="252" height="70" rx="34" fill="${tankF}" stroke="#888"/>` + bed + cab(270) + wheel(50) + wheel(90) + wheel(300); area = [[136, G - 45, 205, 60]]; }
  else if (v === 'fobu') { g = [0, 1, 2].map(k => `<rect x="${16 + k * 84}" y="${G - 74}" width="76" height="60" rx="4" fill="${tankF}" stroke="#888"/>`).join('') + bed + cab(270) + wheel(50) + wheel(90) + wheel(300); area = []; }
  else g = box(10, 250, v === 'hook' ? 78 : 70, v === 'hook' ? '#5a4a3a' : '#445') + bed + cab(270) + wheel(50) + wheel(90) + wheel(300);
  let mk = '', back = '';
  if (bad) mk = v === 'trailer' ? stop(255, G - 38) + stop(76, G - 38) : stop(136, G - 38, 28);
  else {
    // FoBu: UN-nummer och etiketter på varje behållare
    if (m.ibc.length) mk += [0, 1, 2].map(k => { const b = m.ibc[k % m.ibc.length], x = 54 + k * 84; return svgRow(x, G - 52, 70, 34, b.l) + `<text x="${x}" y="${G - 21}" font-size="12" font-weight="700" text-anchor="middle">UN ${esc(b.un)}</text>`; }).join('');
    area.forEach(([x, y, w, h], k) => { mk += svgRow(x, y, w, h, m.parts[k] || [], m.side); });
    if (v === 'fobu' && m.plc.length) mk += svgRow(140, G + 2, 120, 26, m.plc);
    if (m.full && m.front) mk += svgPlate(front - 30, G - 30, m.front.length ? m.front : null) + svgPlate(rear, v === 'fobu' ? G - 14 : G - 32, m.rear.length ? m.rear : null);
  }
  const view = `<svg viewBox="0 0 ${W} 150" width="100%" style="max-width:${W * 1.6}px" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="150" fill="#1a1a1a"/><line x1="0" y1="${G + 11}" x2="${W}" y2="${G + 11}" stroke="#555"/>${g}${mk}<text x="${W - 6}" y="14" font-size="10" fill="#aaa" text-anchor="end">Fram →</text></svg>`;
  // Bakifrån
  const bx = 30, bw = 160, last = m.parts[m.parts.length - 1] || [];
  back = `<svg viewBox="0 0 220 150" width="100%" style="max-width:300px" xmlns="http://www.w3.org/2000/svg"><rect width="220" height="150" fill="#1a1a1a"/><text x="6" y="14" fill="#aaa" font-size="10">Bakifrån</text>`;
  back += vehOf(v).kind === 'tank' ? `<ellipse cx="110" cy="70" rx="70" ry="44" fill="${tankF}" stroke="#888"/>` : `<rect x="${bx}" y="24" width="${bw}" height="100" fill="${bad ? RED : v === 'hook' ? '#5a4a3a' : '#445'}" stroke="#aaa"/>`;
  back += `<circle cx="50" cy="${G + 2}" r="10" fill="#222"/><circle cx="170" cy="${G + 2}" r="10" fill="#222"/>`;
  if (m.full && m.rear) back += svgPlate(93, 108, m.rear.length ? m.rear : null);
  if (bad) back += stop(110, 80, 22);
  else back += svgRow(110, 62, 130, 64, last);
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
  return `<button class="hit" data-act="${act}" data-id="${esc(e.id)}"><b>UN ${esc(e.un)} · ${esc(nameOf(e))}</b><br><span class="muted">${nameOf(e) !== e.sv ? esc(e.sv) + '<br>' : ''}${esc(variant(e))} · Kat ${catOf(e) >= 0 ? catOf(e) : '–'}${e.tun && e.tun !== '-' ? ' · Tunnel ' + esc(e.tun) : ''} · Etikett ${esc(e.lab || '–')}</span></button>`;
}
function ownHit(a, i) {
  return `<button class="hit" data-act="addown" data-i="${i}"><b>${esc(a.fben)}</b><br><span class="muted">${esc(a.fbet)} · UN ${esc(a.un)} · ${esc(a.cl)}${a.kg ? ' · ' + fmt(a.kg) + ' kg/st' : ''}</span></button>`;
}

// Nödläge: korta åtgärder med källa.
const NOD = [
  ['🆘', 'Larma 112', [
    ['Ring 112', 'Säg: var du är, vad som har hänt, UN-nummer och farlighetsnummer (orange skylt eller etikett), antal skadade.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Ha papper klara', 'Ha transportdokument och godsdeklaration klara för räddningstjänsten.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Militär last', 'Larma också egen chef enligt order. Ammunition: begär ammunitionsröjning.', 'IFTEX del 1, kap 2 punkt 17 och 22']]],
  ['💥', 'Olycka', [
    ['Gör så här', '1. Bromsa, stäng av motorn, bryt batteriet. 2. Ingen rökning, inga gnistor, ingen el-utrustning. 3. Larma 112. 4. Ta på varselväst, sätt ut varningsanordningar. 5. Gå bort från platsen. Be andra gå bort. Följ räddningstjänsten.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Rapport efteråt', 'Allvarlig olycka eller allvarligt tillbud: rapport till behörig myndighet inom en månad. Gäller till exempel vid dödsfall, intensivvård, minst ett dygn på sjukhus eller minst tre dagars arbetsoförmåga, eller vid utsläpp av minst 50 kg eller liter (kategori 0 och 1), 333 (kategori 2) eller 1000 (kategori 3 och 4). Klass 6.2: alla mängder.', 'ADR-S 1.8.5.1, 1.8.5.3'],
    ['Ammunition', 'Rör inte skadad ammunition. Spärra av. Kontakta ammunitionsröjning.', 'IFTEX del 1, kap 2 punkt 17 och 22'],
    ['Klickad eller skadad ammunition', KLICK, 'SäkI 13 kap 1 mom 35']]],
  ['💧', 'Läckage', [
    ['Skydda dig', 'Gå inte i spill. Rör det inte. Andas inte in ånga, rök eller damm. Stå med vinden i ryggen (uppvind).', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Hindra spridning', 'Om det är säkert: använd utrustning på fordonet. Stoppa spill från brunnar, diken och vatten.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Efter läckage', 'Rengör fordonet innan det lastas igen. Kontrollera om annat gods har blivit förorenat. Giftigt gods: sanera fordonet före ny användning.', 'ADR-S 7.5.8.1, 7.5.11 CV13'],
    ['Klass 7', 'Skadat eller läckande kolli: håll alla borta. En sakkunnig ska mäta strålningen. Kör inte vidare innan kollit är reparerat och sanerat.', 'ADR-S 7.5.11 CV33 (5.1), (5.2)'],
    ['Smutsiga kläder', 'Ta av förorenade kläder och skyddsutrustning. Lägg dem åt sidan säkert.', 'ADR-S 5.4.3 (skriftliga instruktioner)']]],
  ['🔥', 'Brand', [
    ['Liten brand', 'Om det är säkert: släck liten brand i däck, bromsar eller motorrum med brandsläckaren.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Brand i lasten', 'Släck inte brand i lastutrymmet. Gå bort från platsen. Larma 112.', 'ADR-S 5.4.3 (skriftliga instruktioner)'],
    ['Klass 1', 'Brand nära explosiva varor: risk för explosion. Utrym långt bort. Ta skydd.', 'ADR-S 5.4.3 (skriftliga instruktioner)']]],
  ['🌊', 'Vattenskydd', [
    ['Vad är det?', 'Område som skyddar dricksvatten. Kommun eller länsstyrelse kan ha egna regler för farligt gods där, t.ex. förbud eller anmälan.', 'Miljöbalken 7 kap 21–22 §'],
    ['Före resan', 'Kontrollera vägen. Kontrollera lokala föreskrifter hos kommunen eller länsstyrelsen.', 'Miljöbalken 7 kap 22 §'],
    ['Vid läckage', 'Larma 112 direkt. Säg att det är ett vattenskyddsområde. Stoppa spill från brunnar och diken om det är säkert.', 'ADR-S 5.4.3 (skriftliga instruktioner)']]],
  ['🚇', 'Tunnel, skyltar', [
    ['C9 + T23', 'Förbud för fordon med farligt gods (orange skylt). Tavla T23 visar tunnelkategori B, C, D eller E.', 'Vägmärkesförordningen (2007:90)'],
    ['Tunnelkod', 'Tabell A kolumn 15 visar tunnelkod för ämnet, t.ex. (D/E). Lasten får inte köra i tunnel med förbjuden kategori.', 'ADR-S 8.6, tabell A'],
    ['D12 och F32', 'D12: påbjuden körriktning för fordon med farligt gods. F32: rekommenderad väg för farligt gods.', 'Vägmärkesförordningen (2007:90)']]],
];

// Versionshistorik: visas när man trycker på versionen på Start. REGEL: varje ny version ska ha en rad överst här, med samma nummer som VERSION.
// v = version, d = datum (svensk tid), ny = nytt eller ändrat, fix = rättade fel. tools/filer.mjs och testen stoppar en version utan rad.
const HISTORIK = [
  { v: '0.27.0', d: '2026-12-29', ny: ['Dator: menyn står till vänster. Räkna och Sammanfattning har två spalter. Telefonen ser ut som förut.', 'Dator: Esc stänger en öppen ruta. Tabb-tangenten går till nästa fält när du har skrivit en mängd.'], fix: ['Dator: mushjulet kan inte längre ändra en mängd av misstag.'] },
  { v: '0.26.4', d: '2026-12-29', fix: ['Start: rätt stavning av ett namn under "Credits".'] },
  { v: '0.26.3', d: '2026-12-29', fix: ['Start: rätt roller under "Credits".'] },
  { v: '0.26.2', d: '2026-12-29', ny: ['Start: "Credits" längst ned visar vem som har gjort vad.'] },
  { v: '0.26.1', d: '2026-12-29', ny: ['Start: Daniel Karlsson Linberg står nu också under "Skapad av", längst ned.'] },
  { v: '0.26.0', d: '2026-12-29', ny: ['Telefonens bakåtknapp stänger rutan som är öppen, till exempel godsdeklarationen. Förut lämnade du sidan.'] },
  { v: '0.25.0', d: '2026-12-29', ny: ['Räkna: under sökrutan visas dina favoriter och de fem senast använda varorna. Tryck på ☆ vid en vara för att spara den som favorit.'] },
  { v: '0.24.0', d: '2026-12-29', ny: ['Räkna: tar du bort en vara med ✕, visas "Ångra" i 8 sekunder. Tryck på den för att få tillbaka varan med samma mängd.'] },
  { v: '0.23.0', d: '2026-12-29', ny: ['Sammanfattning: en ruta överst visar vilka checklistor som är kvar. Tryck på en rad för att gå till listan. Har lasten ett fel, står det först.'] },
  { v: '0.22.1', d: '2026-12-29', fix: ['Sök: ämnet som heter som ditt sökord visas först. Förut gav "gasol" diesel överst, och "klor" gav saltsyra.', 'Små knappar är större, så att du kan trycka med handskar. Till exempel kg eller liter, frågan om batteriet är skadat, och valen i godsdeklarationen.', 'Korta meddelanden längst ned visas längre.', 'Stor text i telefonen: knapparna längst ned och rubrikerna ryms på skärmen.'] },
  { v: '0.22.0', d: '2026-12-27', ny: ['Räkna: "Töm lasten" är nu en röd knapp med soptunna, överst på sidan. Appen frågar "Är du säker?" innan lasten tas bort.'] },
  { v: '0.21.0', d: '2026-12-27', ny: ['Räkna: när en vara ger 0 poäng står orsaken och källan under varan. Till exempel ger 1.4S inga poäng, oavsett mängd.'] },
  { v: '0.20.0', d: '2026-12-27', ny: ['Ny knapp på Start: "Mål, syfte och krav". Den säger kort vad appen är till för, och vad som krävs av dig.'], fix: ['En ruta börjar alltid överst. Förut kunde till exempel "Läckage" öppnas långt ned, så att det första rådet inte syntes.'] },
  { v: '0.19.0', d: '2026-12-27', ny: ['"Viktigt för lasten" är nu också en checklista med rutor, till exempel för lastsäkring. Ändrar du lasten ska du bocka den igen.'] },
  { v: '0.18.1', d: '2026-12-27', fix: ['Långa namn på ämnen, till exempel UN 0113, ryms nu på skärmen i telefonen.'] },
  { v: '0.18.0', d: '2026-12-27', ny: ['"Papper", "Lastning och lossning" och "Kollin och märkning" är nu också checklistor med rutor. Varje rubrik är röd tills allt i den är bockat, sedan grön.', 'Ändrar du lasten ska du kontrollera kollina, lastningen och godsdeklarationen igen.', 'Knappen "Återställ" tar bort bockarna i alla checklistor.'] },
  { v: '0.17.2', d: '2026-12-27', fix: ['Checklistan för fordonet har fler rader: skyltar utanpå fordonet när containerns inte syns, varningstext på lastdörrar för gas, märke för torris och gasbehandling, och skyltar på släp som kopplas loss eller ställs upp.', 'Ändrar du mängden ska du kontrollera fordonet före lastning igen.', 'Gamla bockar försvinner efter 12 timmar också när sidan är öppen.', 'Skylt med siffror fram och bak: listan säger när det inte räcker.'] },
  { v: '0.17.1', d: '2026-12-27', fix: ['Checklistan för fordonet: knappen "Återställ" är mindre och ligger ovanför listan. Appen frågar "Är du säker?" innan bockarna tas bort.'] },
  { v: '0.17.0', d: '2026-12-27', ny: ['"Åtgärder på fordonet" är en checklista. Bocka varje åtgärd när den är klar. Rubriken pulserar rött tills allt är klart, sedan grönt.', 'Ändrar du lasten så att något nytt ska göras på fordonet, blir rubriken röd igen. Det nya är inte bockat.', 'Bockarna tas bort efter 12 timmar, eller när du trycker på "Börja om".', 'Ny rad i listan: siffror på orange skyltar, miljömärke, märke för förhöjd temperatur och märkning av IBC-behållare på fordonet, när lasten kräver dem.'] },
  { v: '0.16.2', d: '2026-12-27', fix: ['"Viktigt för lasten" är nu också en rullgardin. Alla rullgardiner är stängda från början. Knappen "Öppna alla" är borttagen.'] },
  { v: '0.16.1', d: '2026-12-27', fix: ['Motor eller maskin som last: texten visar nu rätt rubrik för etiketter på maskinen.'] },
  { v: '0.16.0', d: '2026-12-27', ny: ['Listan med krav är delad i rullgardiner. "Åtgärder på fordonet" är överst och öppen. Tryck på de andra för att öppna dem, till exempel "Övervakningsregler".', 'Det som är viktigast för lasten syns alltid.', 'Samma delar finns i PDF.'] },
  { v: '0.15.8', d: '2026-12-27', fix: ['Brandsläckare: appen visar nu alla viktgränser, också över 7,5 ton. Vikten gäller bil och släp tillsammans.'] },
  { v: '0.15.7', d: '2026-12-27', fix: ['Begränsad och reducerad mängd (LQ och EQ): glas med frätande vätska, overpack, hur mycket ni får fylla, och säker lastning.', 'Kollin som inte tål fukt: täckt fordon eller presenning.', 'Kontrollera också före lossning, och rengör fordonet om något har läckt ut.'] },
  { v: '0.15.6', d: '2026-12-27', fix: ['Märkning av kollin: storlek, overpack, miljömärke, IBC-behållare, ammunition, gasflaskor, radioaktivt gods och bärgning.', 'Tank: ämnen som kan reagera farligt med varandra får inte vara i fack bredvid varandra.', 'Ta bort eller täck skyltar som inte gäller.', 'Fel under resan: när ni ska stanna.', 'Lasta varsamt, och skydda känsliga ämnen mot sol och värme.'] },
  { v: '0.15.5', d: '2026-12-27', fix: ['Radioaktivt gods (klass 7): högsta strålning på varje kolli, och högsta förorening på utsidan.', 'Förpackning: slaget ska vara tillåtet för godset. Fasta ämnen som kan smälta på vägen har egna krav.'] },
  { v: '0.15.4', d: '2026-12-26', fix: ['Tank och IBC: hur länge en fylld tank eller behållare får köras när datumet för kontroll har gått ut, och texten i godsdeklarationen.', 'Varning när sprängämne UN 0083 lastas med sprängämnen med ammoniumsalter.', 'Ämnen som inte tål sol och värme, ämnen som måste vara stabiliserade, och fiskmjöl som är för varmt.', 'Ammunition UN 0012, 0014 och 0055 som LQ: kollit ska klara ett prov.', 'Förpackning: stäng den rätt, rätt material, engångsflaskor med gas, smittförande ämnen och märkning av aerosoler.', 'Långa knappar i godsdeklarationen får plats på en liten telefon.'] },
  { v: '0.15.3', d: '2026-12-26', fix: ['Avfall: hur förbrukade aerosoler, gasbehållare, tändare och batterier ska vara förpackade och märkta.', 'Säckar med UN 1361, 2213 och 3077: täckt fordon också när lasten är under 1000 poäng.', 'Säckar med UN 1309 och 1362, och celluloid (UN 2000) på pall: regler för förpackningen.'] },
  { v: '0.15.2', d: '2026-12-26', fix: ['Tydligare text: det du skriver sparas bara i din egen telefon eller dator, inte på webbplatsen. Texten finns nu vid last, mallar, egen lista, godsdeklaration och underskrift.', 'PDF: den skickas inte till webbplatsen. Du väljer själv var den sparas.'] },
  { v: '0.15.1', d: '2026-12-26', fix: ['Tömd tank där kontrollen har gått ut: rätt text i godsdeklarationen.', 'Avfall: när ni får uppskatta mängden, och texten i godsdeklarationen.', 'Militär: var ni inte får ställa upp fordon med ammunition över natten.', 'Torris runt kollin: kollina ska ligga kvar när torrisen har försvunnit.'] },
  { v: '0.15.0', d: '2026-12-26', ny: ['Start: läs hur dina uppgifter sparas.', 'Start: knapp som raderar alla dina uppgifter på enheten.'] },
  { v: '0.14.9', d: '2026-12-26', fix: ['Militär: värm fordonet på rätt sätt, och lasta inte heta tältspisar med ammunition.', 'Militär: gasbehållare för kök (UN 2037), plats för uppställning, och kontroll vid fyllning och tömning av tank.', 'Sprängämne, t.ex. UN 0081: handelsnamnet på kollit och i den militära godsdeklarationen.', 'Gods med hög riskpotential: stöldskydd för fordon och last.', 'Hur länge ADR-intyg (5 år) och FM FG 1000 (10 år) gäller.'] },
  { v: '0.14.8', d: '2026-12-26', fix: ['Högst ett släp vid ADR fullt, och ansluten ABS-kabel till tungt släp.', 'Brandsläckare: hel plomb, datum för kontroll, lätt att nå och skydd mot väder.', 'Före lastning: fordonet får inte bli överlastat.', 'Container och tankcontainer: kontrollera att den är godkänd.', 'Godsdeklarationen ska vara i förarhytten. Digital form går bra.'] },
  { v: '0.14.7', d: '2026-12-26', fix: ['Övningskör inte med fordon som kräver ADR-intyg.', 'Godsdeklaration: vilka språk ni behöver utomlands, och stuvningsintyg när lasten ska vidare med båt.', 'Skriftliga instruktioner: på ett språk som alla i besättningen förstår.', 'Bensin i tank från depå: gasåterföring, jordning och skydd mot överfyllning.'] },
  { v: '0.14.6', d: '2026-12-26', fix: ['Olika farligt gods i samma kolli: råd om vad ni får packa ihop. Egen rad för klass 1.', 'Fem ämnen som bara får vara i tryckkärl, t.ex. UN 1051: inga råd om dunkar och fat.', 'Stora tömda föremål utan förpackning: tillstånd från myndigheten.'] },
  { v: '0.14.5', d: '2026-12-26', fix: ['Gasflaskor: stängd och skyddad ventil, och datum för kontroll.', 'Kollin med riktningspilar: pilarna uppåt.', 'Dunkar, fat och IBC-behållare: hur mycket ni får fylla.', 'Klass 1, organiska peroxider och självreaktiva ämnen: förpackning märkt X eller Y.', 'Militär: håll farligt gods åtskilt från andra kollin och lätt att nå.', 'Skadade kollin: bärgningsförpackning, med text i godsdeklarationen.', 'IBC-behållare: gräns för ångtryck gäller fler vätskor.', 'Engelsk godsdeklaration: fordonet står på engelska.'] },
  { v: '0.14.4', d: '2026-12-26', fix: ['FoBu: stopp för ämnen som bara får vara i IBC-behållare på högst 450 liter.', 'FoBu: ämnen med högt ångtryck får inte vara i IBC-behållare i ren form. Appen frågar.', 'Bensin i IBC-behållare: kontrollera ångtrycket.', 'Kollin: rätt märkt förpackning (X, Y, Z), stapling, säckar i täckt fordon och 2 år för plast med starka syror.', 'Förpackning som myndigheten måste godkänna: krav och text i godsdeklarationen.', 'Klass 1, grupp J: fordonets certifikat ska tillåta gruppen.', 'Våta batterier: appen visar när ADR inte gäller.'] },
  { v: '0.14.3', d: '2026-12-26', fix: ['Tank: 14 slags giftiga gaser stoppas om LC50 är under 200 ppm. Appen frågar.', 'Tank: fler krav för varje ämne, t.ex. låst lock, inert gas, ren tank och högsta fyllning.', 'Tank och IBC-behållare: rätt tank för ämnet och datum för nästa kontroll.', 'Kontrollera fordon, handlingar och kollin före lastning. Dunkar och fat av plast: högst 5 år.', 'Militär: regler för klickad eller skadad ammunition.', 'Rätt källa för råd om ammunition, och rättade engelska texter i godsdeklarationen.'] },
  { v: '0.14.2', d: '2026-12-26', fix: ['Godsdeklaration, klass 7: fyll i radionuklid, aktivitet, kategori, transportindex och de andra uppgifterna som krävs.', 'Godsdeklaration, klass 6.2: ansvarig person och telefon.', 'Godsdeklaration: texter för självreaktiva ämnen, organiska peroxider, förpackning P101, gas i tank och UN 3509.', 'UN 1012: namnet på gasen ska stå i godsdeklarationen.', 'Klass 7 som komplett last: orange skylt med siffror.'] },
  { v: '0.14.1', d: '2026-12-26', fix: ['Stopp över 20 000 kg organiska peroxider, självreaktiva ämnen och polymeriserande ämnen.', 'Fler krav för lastning, t.ex. rengör lastytan, skydda mot vatten och håll kollina upprätt.', 'Klass 7: transportindex, dosrat och avstånd till människor.', 'Fler krav för fordon, t.ex. för IBC-behållare.', 'Sök på ett helt UN-nummer visar ämnet först.', 'Knappar ryms på smala telefoner.', 'Appen säger att den inte stöder bulk (löst gods).'] },
  { v: '0.14.0', d: '2026-12-26', ny: ['Versionshistorik: tryck på versionen på Start för att se vad som är uppdaterat.'] },
  { v: '0.13.0', d: '2026-12-26', ny: ['Begränsad mängd (LQ) och reducerad mängd (EQ).', 'Tömda, ej rengjorda förpackningar.', 'Krav för passagerare, gas i täckt fordon och livsmedel.', 'Certifikat för EX-, FL- och AT-fordon.', 'Parkeringsbroms, öppna inte kollin, lampa utan gnistor.', 'Klass 1: allmän plats och 50 meter.', 'Täckt fordon och lastning av gasflaskor.', 'Fyllnadsgrad i tank.', 'Fler uppgifter i handlingar, t.ex. fyrverkerier, avfall och overpack.'] },
  { v: '0.12.3', d: '2026-12-26', fix: ['UN 2211 och 3314 får inte lastas med klass 1, utom 1.4S.', 'Litium- och natriumjonbatterier: appen frågar om batteriet är skadat.', 'Fordon och maskiner som last följer sina egna regler (särbestämmelse 363 och 666).', 'Godsdeklaration för tank visar särbestämmelse 640.', 'Påminnelse när ämnet kräver tillstånd från myndighet.', 'UN 3316: du väljer förpackningsgrupp.', 'UN 2211 och 3314: rätt märkning av kollin.'] },
  { v: '0.12.2', d: '2026-12-26', fix: ['Torris (UN 1845): kraven visas alltid.', 'Godsdeklaration i PDF: text hamnar inte utanför sidan, och tecken skrivs rätt.', 'Minst 2 brandsläckare vid ADR fullt.', 'Märke för förhöjd temperatur på tank.', 'UN 3359: bara reglerna för gasbehandlade enheter gäller när inget annat farligt gods finns.', 'Uppställt släp och växelflak behåller skyltar och märken.', 'Kontroll- och nödlägestemperatur i godsdeklarationen.', 'UN 0190 utan klass visas som saknad uppgift.', 'Civil, högst 1000 poäng: rätt text om utbildning.'] },
  { v: '0.12.1', d: '2026-12-25', ny: ['Ny Android-app (v0.6.1) med samma innehåll som webben.'], fix: ['Rätt text om hur Android-appen uppdateras.'] },
  { v: '0.12.0', d: '2026-12-25', ny: ['Förbjudet fordon och förbjuden tank visas i rött och stoppar godsdeklarationen.', 'Krav vid ADR fullt: övervakning, tunnelkod för hela lasten, utrustning och förarbehörighet.', 'Godsdeklaration: välj officiellt namn, tekniskt namn och tankfack. Saknade uppgifter visas i en lista.', 'Sök på fler handelsnamn och på klass, t.ex. "klass 3".'], fix: ['Poäng räknas i liter eller kg enligt ADR-S 1.1.3.6.3.', 'FoBu räknas som IBC, inte som tank.', 'Skyltar, märken och storetiketter på fordonet.', 'Val av fordon sparas.', 'Import av egen lista: tusental, citattecken och å, ä, ö läses rätt. Tvetydig vikt räknas som okänd.', 'Uppdatera byter alla filer samtidigt. Gamla och nya regler blandas inte.'] },
  { v: '0.11.0', d: '2026-12-25', ny: ['Regler och tabell A enligt ADR-S 2027.', 'Nya UN 3561–3564. UN 2941 är borttaget.', 'Civil: faktor 20 får användas till och med 2030-12-31. Sedan räknar appen med faktor 50.', 'Nya krav för skriftliga instruktioner och för skyltar på batterier.'], fix: ['10 farlighetsnummer, tunnelkoden för UN 2900 och namnet på UN 3477.'] },
  { v: '0.10.0', d: '2026-12-25', ny: ['Ladda ner Android-appen (APK) från Start.'] },
  { v: '0.9.3', d: '2026-12-25', ny: ['Appen visar regelversion och slutdatum.'], fix: ['Små vikter visas inte längre som 0 kg.', 'Artikel utan vikt får tom mängd, inte 1 kg.', 'Klass som inte finns i tabell A: du väljer rad.', 'UN 2810 och 2927 stoppas som värdeberäknad mängd i Militär.', 'Förbjudet gods stoppas på alla nivåer.', 'Underskriften tas bort när last eller uppgifter ändras.', 'Krav vid värdeberäknad mängd enligt SäkI 13.', 'Civil: faktor 20, 1.4S, UN 0190 och IBC.', '5 orimliga vikter i AMKAT är borttagna.', 'Större knappar.'] },
  { v: '0.9.2', d: '2026-12-08', ny: ['Vid nödläge på Start.', 'Tips om att använda appen utan internet.'] },
  { v: '0.9.1', d: '2026-12-08', ny: ['Räkna: tydligare val för Militär, Civil, nivå och fordon.'] },
  { v: '0.9.0', d: '2026-12-08', ny: ['Räkna: mindre knappar för val.'], fix: ['Uppdatera hämtar alltid de senaste filerna.'] },
  { v: '0.8.0', d: '2026-12-08', ny: ['Start: sök och ADR-info i samma flik.', 'Meny med Bakåt och Nästa.', 'Ny ordning i Räkna och Sammanfattning.'] },
  { v: '0.7.0', d: '2026-12-08', ny: ['Skriv under godsdeklarationen med fingret.', 'Se formuläret innan du sparar.', 'Officiella engelska namn i engelsk godsdeklaration.'] },
  { v: '0.6.5', d: '2026-12-08', ny: ['Knappen Uppdatera.'], fix: ['Appen fungerar utan internet och hittar nya versioner.'] },
  { v: '0.6.3', d: '2026-12-08', ny: ['Samlastning enligt ADR-S 7.5.2.', 'Välj fordon och se var skyltar och storetiketter sitter.', 'Gränser för EX/II och EX/III.', 'Godsdeklaration på svenska och engelska, som PDF.', 'Mallar: varning vid byte, och + för att lägga till.'], fix: ['Klass 1: den farligaste underklassen gäller för hela lasten.'] },
  { v: '0.5.1', d: '2026-12-08', ny: ['AMKAT-listan finns i appen.', 'Tips på Start.'], fix: ['Svenska namn i tabell A i stället för finska.'] },
  { v: '0.5.0', d: '2026-12-06', ny: ['Första versionen på webben. Fungerar utan internet.'] },
];
function histSheet() {
  const list = (t, l) => l ? `<div class="para"><b>${t}</b><ul class="hist">${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
  sheet(`<h2>Versionshistorik</h2><p class="muted">Du har v${VERSION}. Tryck på en version för att se vad som är uppdaterat.</p>`
    + HISTORIK.map((h, i) => `<details class="sub"${i ? '' : ' open'}><summary>v${esc(h.v)} <span class="muted">${esc(h.d)}</span></summary><div>${list('Nytt', h.ny)}${list('Rättat', h.fix)}</div></details>`).join(''));
}

// Knappen "Mål, syfte och krav" på Start. Användaren har godkänt texten (2026-12-27), ändra den inte utan att fråga.
const MSK = [
  ['Mål', ['Föraren ska kunna lasta, märka och köra farligt gods rätt och säkert.']],
  ['Syfte', ['Göra reglerna i ADR-S och SäkI 13 enkla att följa.', 'Räkna poäng och visa vad som ska göras på fordonet, med källa.', 'Minska risken för fel och olyckor.']],
  ['Krav på dig som använder appen', ['Ha den utbildning som transporten kräver.', 'Skriv in rätt UN-nummer och mängd. Fel uppgifter ger fel svar.', 'Gå igenom alla checklistor innan du kör.', 'Appen är ett hjälpmedel. SäkI Tp farligt gods och beslut av chef eller säkerhetsrådgivare gäller alltid först.']],
];
function mskSheet() {
  sheet('<h2>Mål, syfte och krav</h2>' + MSK.map(([t, l]) => `<div class="para"><b>${t}</b><ul class="hist">${l.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>`).join(''));
}

function viewSearch() {
  const q = S.q;
  let h = `<h1>FM-ADR<span class="sp"></span><button class="tb" data-act="hist" aria-label="Versionshistorik, v${VERSION} Testbuild">v${VERSION} · Testbuild ▾</button><button class="small" data-act="upd">Uppdatera</button></h1><p class="muted">Sök på UN-nummer, namn, M-nr eller fråga (t.ex. "brandsläckare", "diesel", "orange skylt").</p>
  <input type="search" id="q" aria-label="Sök" placeholder="Sök…" value="${esc(q)}" autocomplete="off">`;
  if (!q.trim()) {
    h += `<div class="card"><b>Vid nödläge</b><div class="nod">${NOD.map((n, i) => `<button data-act="nod" data-i="${i}">${n[0]} ${n[1]}</button>`).join('')}</div></div>
    <button class="big" data-act="msk">Mål, syfte och krav</button>
    <details><summary>💡 Tips</summary><div>
    <div class="para"><b>Du kan använda FM-ADR utan internet.</b>Gör så här en gång, med internet:</div>
    <div class="para"><b>iPhone (Safari)</b>1. Öppna sidan i Safari.<br>2. Tryck på Dela (fyrkant med pil upp).<br>3. Tryck på "Lägg till på hemskärmen".<br>4. Tryck på "Lägg till".</div>
    <div class="para"><b>Android (Chrome)</b>1. Öppna sidan i Chrome.<br>2. Tryck på menyn (tre punkter).<br>3. Tryck på "Installera app" eller "Lägg till på startskärmen".</div>
    <div class="para"><b>Starta sedan från ikonen</b>Appen fungerar nu utan internet. Data finns i telefonen.</div>
    <div class="para"><b>Dator (Chrome eller Edge)</b>1. Öppna sidan.<br>2. Klicka på installera-ikonen till höger i adressfältet.<br>3. Klicka på "Installera".</div>
    <div class="para"><b>OBS</b>• Öppna appen en gång med internet först. Annars finns inga data i telefonen.<br>• Nya versioner kommer bara när du har internet. Öppna appen med internet ibland.<br>• Om du tömmer webbläsarens data, tas appens data bort. Din last och egna lista tas också bort.<br>• Länkar under Böcker kräver internet.</div>
    </div></details>` + apkBox() + infoBody();
  } else {
    const info = searchInfo(q), ow = searchOwn(q, 10), adr = searchAdr(q, 15), hint = hintFor(q);
    if (hint) h += `<div class="card"><b>${esc(hint[1])}</b>${src(hint[3])}</div>`;
    if (info.length) h += `<h2>Svar från inbyggd text</h2>` + info.map(({ s, p }) => `<div class="card"><b>${esc(p.t)}</b><div>${esc(p.x)}</div>${src(p.s)}<div class="src">${esc(s.title)}</div></div>`).join('');
    const eget = ow.length ? `<h2>Egen lista</h2>` + ow.map(a => ownHit(a, a.i)).join('') : '', tabA = adr.length ? `<h2>Tabell A</h2>` + adr.map(e => adrHit(e, 'add')).join('') + src(DB.edition) : '';
    h += isUn(q) ? tabA + eget : eget + tabA;
    if (!ow.length && !adr.length && !hint) h += `<div class="card"><b>Ingen träff i tabell A.</b> Det betyder inte att ämnet är ofarligt. Appen känner inte till alla handelsnamn. Se UN-nummer på kollit eller i säkerhetsdatabladet avsnitt 14, och sök på numret.</div>`;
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
    <div class="para"><b>OBS</b>• Bara för Android 8 eller senare. iPhone: använd webbappen, se Tips.<br>• Testversion. Appen har samma innehåll som webben.<br>• Om installationen stoppas: ta bort en äldre FM-ADR-app först. Då försvinner mallar och listor i den.<br>• Tryck på Uppdatera i appen för att få webbens senaste version. Ibland behövs en ny fil härifrån.</div></div></details>`;
}

// Visas överallt där användaren skriver något som sparas.
const lokal = (t, d) => `<div class="muted lokal">🔒 ${t} bara i din egen telefon eller dator. Ingen annan på nätet kan se ${d}.</div>`;
// PDF: på telefon öppnas dela-menyn. Där kan man välja t.ex. en molntjänst, så lova inte "bara i telefonen".
const PDFTXT = '<div class="muted lokal">🔒 PDF:en skickas inte till webbplatsen. Du väljer själv var den sparas och vem som får den.</div>';

// Så sparas uppgifterna. Ändra texten om appen börjar spara eller skicka något nytt.
function privBox() {
  return `<details class="grp"><summary>🔒 Så sparas dina uppgifter</summary><div>
    <div class="para"><b>Bara du har dem</b>Det du skriver sparas bara i din egen telefon eller dator. Det sparas inte på webbplatsen. Ingen annan på nätet kan se det.<br>• Andra som öppnar webbplatsen ser inte det du har skrivit.<br>• Skriver du i telefonen, syns det inte i datorn.<br>• Andra får uppgifterna bara om du själv skickar dem, t.ex. som PDF.</div>
    <div class="para"><b>Det här sparas</b>• Last, mallar och egen lista<br>• Favoriter och senast använda varor<br>• Godsdeklaration med namn, adresser och underskrift<br>• Bockar i checklistorna<br>• Dina val, t.ex. militär eller civil, fordon och ljust läge</div>
    <div class="para"><b>Så länge finns uppgifterna kvar</b>Tills du ändrar eller raderar dem, tömmer webbläsarens data eller tar bort appen. Safari kan radera dem om du inte öppnar sidan på en vecka. Lägg därför till appen på hemskärmen, se Tips.</div>
    <div class="para"><b>Andra kan se dem på din telefon eller dator</b>Den som lånar din telefon eller dator kan öppna appen och se uppgifterna. Radera dem först, med knappen längst ner.</div>
    <div class="para"><b>PDF</b>PDF:en görs i din telefon eller dator. Den skickas inte till webbplatsen. Du väljer själv var den sparas och vem som får den. Väljer du iCloud eller Google Drive, finns den också där. PDF:en är en egen fil. Knappen här raderar den inte, så ta bort den själv.</div>${window.FmAndroid ? `
    <div class="para"><b>Kopior i Android-appen</b>Appen behåller en kopia av varje PDF som du har gjort. Den kan också ha kvar mallar och egen lista från en version före 0.6.0. Knappen här raderar inte kopiorna. Ta bort appen från telefonen för att radera dem.</div>` : ''}
    <div class="para"><b>Cookies och statistik</b>FM-ADR har inga cookies, ingen statistik och ingen reklam.</div>
    <div class="para"><b>GitHub</b>Sidan och nya versioner hämtas från GitHub. GitHub sparar besökarens IP-adress av säkerhetsskäl.${src('GitHub Docs, What is GitHub Pages?')}</div>
    <button class="big" data-act="wipe">Radera alla mina uppgifter</button></div></details>`;
}

function infoBody() {
  return `<details class="grp"><summary>📘 ADR-info</summary><div>` + INFO.map(s => `<details><summary>${esc(s.title)}</summary><div>${s.paras.map(p => `<div class="para"><b>${esc(p.t)}</b>${esc(p.x)}${src(p.s)}</div>`).join('')}</div></details>`).join('') + `</div></details>`
    + `<details class="grp"><summary>📚 Böcker</summary><div><p class="muted">Officiella källor. Öppnas på internet.</p>` + BOOKS.map(b => `<a class="hit btn" href="${b[2]}" target="_blank" rel="noopener" style="text-decoration:none"><b>${esc(b[0])}</b><br><span class="muted">${esc(b[1])}</span></a>`).join('') + `</div></details>`
    + privBox() + `<h2>Om</h2><div class="card muted">FM-ADR webb v${VERSION}. ${esc(DB.edition)}<br><b class="${expired() ? 'no' : ''}">${esc(expired() ? `${DB.rules} gäller inte längre. Använd inte poäng och data i appen.` : `${DB.rules}${DB.validTo ? ` får användas till och med ${DB.validTo}` : ''}. ${DB.validNote || ''}`)}</b><br><br>Appen är ett hjälpmedel. SäkI Tp farligt gods och beslut av chef/säkerhetsrådgivare gäller alltid först.<br><br><button class="small" data-act="light">Ljust / mörkt läge</button> <button class="small" data-act="upd">Uppdatera appen</button></div><p class="src" style="text-align:center;margin:16px 0"><b>Credits:</b><br>Johan Rosenhed - Design<br>Daniel Karlsson Linberg - Testare</p>`;
}

function seg(name, opts, cur) { return `<div class="seg">${opts.map(([v, t]) => `<button data-act="${name}" data-v="${v}" class="${v === cur ? 'on' : ''}">${t}</button>`).join('')}</div>`; }

const stepNav = (back, next) => `<div class="stepnav">${back ? `<button data-act="${back[0]}" ${back[2] || ''}>‹ Bakåt<small>${back[1]}</small></button>` : '<span></span>'}${next ? `<button data-act="${next[0]}" ${next[2] || ''}>Nästa ›<small>${next[1]}</small></button>` : '<span></span>'}</div>`;
// Varningar. Många förbjudna par visas hopfällda.
function warnCard(r) {
  if (!r.warn.length) return '';
  const li = w => `<div>• ${esc(w.t)}</div>${src(w.s)}`, pair = w => /^(FÖRBJUDET|Inte på samma fordon): UN \d{4} \(.*\) och UN /.test(w.t), p = r.warn.filter(pair), many = p.length > 3;
  return `<div class="card"><b class="no">Varningar</b>${r.warn.filter(w => !many || !pair(w)).map(li).join('')}${many ? `<details class="sub"><summary class="no">${p.length} par får inte stå på samma fordon</summary>${p.map(li).join('')}</details>` : ''}</div>`;
}
// Raden om poäng under varan. Blir det 0 poäng står orsaken och källan, så att det inte ser ut som ett fel.
// UN-nummer i kategori 0 och 4 som finns i ADR-S 1.1.3.6.3 men inte i SäkI 13 tabell 2:9.
const EJ29 = ['3132', '3549', '3508', '3509', '3559', ...Array.from({ length: 12 }, (_, n) => String(3537 + n))];
function ptsTxt(i, r) {
  const e = i.e, c = catOf(e), tom = e.how === 'TOM', full = r.level === 'FULL', no = t => `<b class="no">${t}</b>`, k = (t, s) => `${t}${src(s)}`;
  // Kategori 0 som inte står i 1.1.3.6.3: farliga skadade batterier (särbestämmelse 677) och UN 2870 i apparater (utan FG).
  const kat = a => c === 0 && BAT[e.un] ? 'ADR-S 3.3 (677)' : c === 0 && e.un === '2870' && !e.pg ? 'ADR-S 1.1.3.6.1, tabell A kolumn 15' : S.mode !== 'MIL' || EJ29.includes(e.un) ? a : MIL0.includes(e.un) && c === 0 ? 'SäkI 13 kap 2 mom 71 (tabell 2:9)' : `SäkI 13 kap 2 mom 71 (tabell 2:9), ${a}`;
  if (SPEC55[e.un]) return `Räknas inte i värdet. ADR-S ${SPEC55[e.un]} gäller.`;
  if (spOf(e)) return k(`Räknas inte i värdet. Bara villkoren i ADR-S 3.3 (${spOf(e)}) gäller.`, 'ADR-S 1.1.3.4.1, 1.1.3.6.5');
  if (free(e)) return e.how === 'LQ' ? k('Räknas inte i värdet. Bara ADR-S 3.4 gäller.', 'ADR-S 1.1.3.4.2, 1.1.3.6.5') : k('Räknas inte i värdet. Bara ADR-S 3.5 gäller.', 'ADR-S 1.1.3.4.3, 1.1.3.6.5');
  if (notAdr(e)) return k('Omfattas inte av ADR. Räknas inte.', 'ADR-S tabell A');
  if (forbidden(e)) return k(no('Transport förbjuden. Räknas inte.'), 'ADR-S tabell A');
  if (c < 0) return e.un === '3316' ? k(no('Välj förpackningsgrupp. Den bestämmer poängen.'), 'ADR-S 3.3 (671)') : k(no('Transportkategori saknas i tabell A. Poäng går inte att räkna.'), 'ADR-S tabell A kolumn 15');
  if (tom) return c === 0 ? k(no('Tömd, men transportkategori 0 gäller fortfarande.'), kat('ADR-S 1.1.3.6.1')) : k('Tömd förpackning: transportkategori 4. Värde 0.', kat('ADR-S 1.1.3.6.1'));
  if (!(i.qty > 0)) return e.un === '3509' ? k('Mängden behövs inte för UN 3509. Värde 0.', 'ADR-S 1.1.3.6.3, 5.4.1.1.19') : no('Mängd saknas. Skriv mängden.');
  if (c === 0) return k(full ? 'Transportkategori 0 räknas inte i poäng. Den får bara köras som ADR fullt ut.' : no('Transportkategori 0 räknas inte i poäng. ' + (r.level === 'SPECIAL' ? 'Se den röda texten överst.' : `Den får inte köras som ${r.name}, oavsett mängd.`)), kat('ADR-S 1.1.3.6.3'));
  const p = `Poäng: ${fmt(i.qty)} × ${facOf(e)} = <b>${fmt(ptsOf(i))}</b>`;
  return c === 4 ? k(`${p}<br>0 poäng är rätt: ${e.cl === '1.4S' ? '1.4S' : 'UN ' + esc(e.un)} är transportkategori 4 och ger inga poäng, oavsett mängd. Kraven i sammanfattningen gäller ändå.`, kat('ADR-S 1.1.3.6.3, 1.1.3.6.4')) : p;
}
const BIN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>';
function viewRakna() {
  const r = calc();
  const pct = Math.min(100, r.points / 10);
  let h = `<div class="duo rakna"><div><h1 class="wrap">Räkna<span class="sp"></span>${S.items.length ? `<button class="small tom" data-act="clear">${BIN}Töm lasten</button>` : ''}<button class="small" data-act="tpl">Mallar</button></h1>`;
  const LV = { SPECIAL: 'Speciell', VALUE: S.mode === 'MIL' ? 'Värdeberäknad' : '1.1.3.6', FULL: 'ADR fullt' };
  h += `<div class="ctl"><div class="seg sm"><button data-act="mode" data-v="MIL" class="${S.mode === 'MIL' ? 'on' : ''}">Militär</button><button data-act="mode" data-v="CIV" class="${S.mode === 'CIV' ? 'on' : ''}">Civil</button></div>
  <button class="dd" data-act="lvlsheet"><span class="muted">Nivå:</span> <b>${LV[r.level]}</b><span class="sp"></span>▾</button>
  <div class="row2"><button data-act="tgltank" class="${isTank(S.veh) ? 'on' : ''}${isTank(S.veh) && r.block ? ' forb' : ''}">${isTank(S.veh) ? '☑ ' + vehOf(S.veh).t : '☐ Tank'}</button><button data-act="tglheavy" class="${S.heavy ? 'on' : ''}">${S.heavy ? '☑' : '☐'} Totalvikt &gt;7,5&nbsp;t inkl.&nbsp;släp</button></div></div>`;
  h += `<div class="card res"><div class="row"><b class="grow">${esc(r.name)}</b><b class="${r.over ? 'no' : 'ok'}">${r.level === 'FULL' ? fmt(r.points) : fmt(r.points) + ' / 1000'}</b></div>
  ${r.level !== 'FULL' ? `<div class="bar"><div style="width:${pct}%;background:${r.over ? 'var(--no)' : 'var(--ok)'}"></div></div>` : ''}
  <div class="src${r.over ? ' no' : ''}">${esc(r.reason)} · Källa: ${esc(r.src)}</div></div>`;
  h += `</div><div><h2>Last${S.tpl ? ' – mall: ' + esc(S.tpl) : ''}</h2>${lokal('Lasten sparas', 'den')}`;
  if (!S.items.length) h += `<div class="card muted">Ingen last. Sök under "Lägg till artikel".</div>`;
  h += r.gone.map(i => `<div class="card item bad"><div class="row"><div class="grow"><b class="no">${esc(i.name || 'Okänd artikel')}: finns inte längre i tabell A</b><div class="muted">Räknas inte. Ta bort den och lägg till rätt UN-nummer.</div></div><button class="small" data-act="del" data-i="${i.idx}" aria-label="Ta bort">✕</button></div></div>`).join('');
  h += r.items.map(i => {
    const idx = i.idx, e = i.e;
    const pc = i.kgpc > 0 && !e.how;
    return `<div class="card item"><div class="row"><div class="grow"><b>${esc(i.name || nameOf(e))}</b><div class="muted">UN ${esc(e.un)} · ${esc(variant(e))} · Kat ${catOf(e) >= 0 ? catOf(e) : '–'} × ${facOf(e)}</div></div><button class="small" data-act="del" data-i="${idx}" aria-label="Ta bort">✕</button></div>
    ${pc ? `<div class="qty"><button data-act="pcs" data-i="${idx}" data-d="-1">−</button><input type="number" inputmode="decimal" step="any" aria-label="Antal stycken" data-act="setpcs" data-i="${idx}" value="${i.pcs > 0 ? dec(i.pcs) : ''}"><button data-act="pcs" data-i="${idx}" data-d="1">+</button><span class="muted">st × ${fmt(i.kgpc)} ${/[LG]/.test(stOf(i)) ? 'l' : 'kg'}</span></div>` : ''}
    ${e.how === 'TOM' ? '' : `<div class="qty"><button data-act="qty" data-i="${idx}" data-d="-1">−</button><input type="number" inputmode="decimal" step="any" placeholder="Skriv" aria-label="Mängd" data-act="setqty" data-i="${idx}" value="${i.qty > 0 ? dec(i.qty) : ''}"><button data-act="qty" data-i="${idx}" data-d="1">+</button><span class="muted" style="min-width:90px">${esc(unitFor(i))}</span></div>`}${e.st || e.c === '1' || e.how ? '' : `<div class="chips" style="margin:6px 0 0;align-items:center"><span class="${i.st ? 'muted' : 'no'}">Mängden är i</span>${[['S', 'kg'], ['L', 'liter']].map(([k, n]) => `<button class="${i.st === k ? 'on' : ''}" data-act="unit" data-i="${idx}" data-v="${k}">${n}</button>`).join('')}</div>`}${e.how ? '' : optChips(i)}${howChips(i)}
    <div class="src">${ptsTxt(i, r)}</div></div>`;
  }).join('');
  h += `</div><div><h2>Lägg till artikel</h2><input type="search" id="addq" aria-label="Sök artikel" placeholder="UN-nr, namn eller M-nr…" value="${esc(S.addQ)}" autocomplete="off"><div id="addres">${addResults()}</div>`;
  h += `<h2>Egen lista (materiel)</h2><div class="card"><div>${AMKAT.length ? `<b>${AMKAT.length} artiklar</b> från AMKAT (FMV) finns inbyggda. ` : ''}${store.get('own', []).length ? `<b>${store.get('own', []).length} egna artiklar</b> i telefonen.` : 'Ingen egen lista.'}</div>
  <div class="muted">Importera CSV (fbet;fben;un;klassificering;kg_per_st).</div>${lokal('Listan sparas', 'den')}
  <div class="row" style="margin-top:8px"><label class="btn grow" style="display:flex;align-items:center;justify-content:center">Importera fil<input type="file" id="csv" accept=".csv,.txt,text/csv,text/plain" hidden></label>${store.get('own', []).length ? '<button data-act="clearown">Ta bort</button>' : ''}</div></div>`;
  h += '</div><div>' + exCard(r) + warnCard(r) + '</div></div>';
  return h;
}
// Frågor som bestämmer reglerna för varan: [fält, fråga, svar].
const optOf = e => BAT[e.un] ? ['bat', 'Batteriet är', [['hel', 'Helt'], ['stab', 'Skadat, stabilt'], ['farl', 'Skadat, farligt']]]
  : spOf(e) === '363' ? ['big', e.un === '3529' ? 'Bränsletankens volym (vatten)' : 'Bränsle i maskinen', [['nej', 'Högst 1000 liter'], ['ja', 'Över 1000 liter']]]
  : e.un === '3316' ? ['fg', 'Förpackningsgrupp', [['I', 'I'], ['II', 'II'], ['III', 'III'], ['-', 'Ingen']]]
  : isR7(e) ? ['kl', 'Körs som komplett last', [['nej', 'Nej'], ['ja', 'Ja']]]
  : pi(e, 'B8') && e.c === '3' ? ['rn', 'Ämnet är (bara för FoBu och IBC)', [['ren', 'I ren form'], ['mix', 'I en blandning']], 1]
  : tu6(e) ? ['lc', 'LC50 (bara för tank)', [['lag', 'Under 200 ppm'], ['ok', 'Minst 200 ppm']], 1] : null;
function optChips(i) {
  const o = optOf(i.e); if (!o) return '';
  return `<div class="chips" style="margin:6px 0 0;align-items:center"><span class="${i[o[0]] || o[3] ? 'muted' : 'no'}">${o[1]}</span>${o[2].map(([k, n]) => `<button class="${i[o[0]] === k ? 'on' : ''}" data-act="opt" data-i="${i.idx}" data-v="${k}">${n}</button>`).join('')}</div>`;
}
function howChips(i) {
  const ok = howOk(baseOf(i)); if (!ok.length) return '';
  const t = { LQ: 'LQ', EQ: 'EQ', TOM: 'Tömd, ej rengjord' };
  return `<details class="sub"${i.e.how ? ' open' : ''}><summary>LQ, EQ eller tömd förpackning</summary><div class="chips" style="margin:6px 0 0">${[['', 'Vanligt'], ...ok.map(k => [k, t[k]])].map(([k, n]) => `<button class="${(i.e.how || '') === k ? 'on' : ''}" data-act="how" data-i="${i.idx}" data-v="${k}">${n}</button>`).join('')}</div><div class="muted">Välj LQ eller EQ bara om kollina har det märket.</div></details>`;
}
// Favoriter och senast använda. Bara en nyckel sparas. Varan hämtas ur tabell A eller listan varje gång, så att vikt och klass aldrig är gamla.
const ownKey = a => 'o|' + JSON.stringify([a.fbet, a.fben, a.un, a.cl, a.kg || 0]);
const keyList = k => { const l = store.get(k, []); return Array.isArray(l) ? l : []; };
function keyHits(keys) {
  const o = keys.some(k => k[0] === 'o') ? new Map(own().map((a, i) => [ownKey(a), [a, i]])) : null;
  return keys.map(k => { const e = k[0] === 'a' && byId(k.slice(2)), x = k[0] === 'o' && o.get(k); return e ? [k, adrHit(e, 'add')] : x ? [k, ownHit(...x)] : null; }).filter(Boolean);
}
const recent = k => store.set('sen', [k, ...keyList('sen').filter(x => x !== k)].slice(0, 20));
function starRow([k, html]) {
  const on = keyList('fav').includes(k);
  return `<div class="row">${html.replace('class="hit"', 'class="hit grow"')}<button class="small star${on ? ' on' : ''}" data-act="fav" data-k="${esc(k)}" aria-pressed="${on}" aria-label="Favorit">${on ? '★' : '☆'}</button></div>`;
}
function quickList() {
  const f = keyList('fav'), fav = keyHits(f), sen = keyHits(keyList('sen').filter(k => !f.includes(k))).slice(0, 5);
  return (fav.length ? `<h3>Favoriter</h3>${fav.map(starRow).join('')}` : '') + (sen.length ? `<h3>Senast använda</h3>${sen.map(starRow).join('')}` : '')
    + (sen.length && !fav.length ? '<div class="muted">Tryck på ☆ för att spara en vara som favorit.</div>' : '');
}
function addResults() {
  const q = S.addQ;
  if (!q.trim()) return quickList();
  const ow = searchOwn(q, 15), hint = hintFor(q);
  const eget = ow.map(a => starRow([ownKey(a), ownHit(a, a.i)])).join(''), tabA = searchAdr(q, 15).map(e => starRow(['a|' + e.id, adrHit(e, 'add')])).join('');
  return (hint ? `<div class="card">${esc(hint[1])}${src(hint[3])}</div>` : '') + (isUn(q) ? tabA + eget : eget + tabA);
}

// ---------- Checklistor ----------
const CHK = ['U', '!', 'P', 'L', 'K']; // grupper i GRP med rutor (användaren 2026-12-27)
// Rad för det som bara stod i "Fordonet och märkning": siffror på skyltarna, miljömärke, märke för förhöjd temperatur och märkning av FoBu (IBC).
// q.k = det som en bock också beror på, utöver texten. Ändras det, ska raden kontrolleras igen.
function signReq(r) {
  const m = marking(r), p = [], x = l => l.map(a => a.join(' / ')).join(', ');
  if (m.front && m.front.length) p.push(`orange skylt fram och bak med ${x([m.front])}${m.only ? ' (räcker bara om inget annat gods finns på transportenheten, inte heller gods som inte är farligt)' : ''}`);
  if (m.side.length) p.push(`sifferskylt på båda sidor av varje tank eller tankfack (${x(m.side)})`);
  if (m.plc.includes('M')) p.push('miljömärke på samma platser som storetiketterna');
  if (m.plc.includes('H')) p.push('märke för förhöjd temperatur'); else if (m.hot1 && m.hot1.length) p.push(`märke för förhöjd temperatur om UN ${[...new Set(m.hot1)].join(', ')} är minst 100 °C`);
  m.ibc.forEach(b => p.push(`varje IBC med UN ${b.un}: "UN ${b.un}" och etikett ${b.l.filter(l => l !== 'M').join(', ')}${b.l.includes('M') ? ' och miljömärke' : ''} på två motstående sidor`));
  if (p.length) r.req.push({ t: `Skyltar och märken för den här lasten: ${p.join('; ')}. Läs mer i "Fordonet och märkning".`, s: 'ADR-S ' + [m.ibc.length && '5.2.1.4, 5.2.2.1.7', m.ibc.some(b => b.l.includes('M')) && '5.2.1.8.1, 5.2.1.8.2', ((m.front && m.front.length) || m.side.length) && '5.3.2.1', (m.plc.includes('H') || (m.hot1 && m.hot1.length)) && '5.3.3', m.plc.includes('M') && '5.3.6'].filter(Boolean).join(', '), g: 'U' });
  const V = vehOf(S.veh), mil = S.mode === 'MIL', U = (t, a, k) => r.req.push({ t, s: a + (mil && k ? `, SäkI 13 kap 2 mom ${k}` : ''), g: 'U' });
  if (m.full && V.cont && m.plc.some(l => l !== 'M' && l !== 'H')) { const e = m.plc.includes('M'); U(`Syns containerns storetiketter${e ? ' och miljömärken' : ''} inte utanför fordonet: sätt samma på fordonets båda långsidor och bak.`, 'ADR-S 5.3.1.3' + (e ? ', 5.3.6.1' : ''), e ? '47, 48' : '47'); }
  if (V.v === 'tankc' && m.side.length) U('Syns sifferskyltarna på tankcontainerns sidor inte utanför fordonet: sätt samma orange skyltar på fordonets långsidor. Behövs inte om tanken är högst 3000 liter.', 'ADR-S 5.3.2.1.5');
  if (m.full && V.v === 'trailer') U(`Kopplas släpet loss under transporten: släpet ska ha orange skylt bak.${mil ? ' Uppställt släp med farligt gods i Sverige: skylt även fram.' : ''}`, 'ADR-S 5.3.2.1.1', '43, 49');
  if (m.full && (V.v === 'trailer' || V.v === 'hook')) U(`Ställer ni upp ${V.v === 'hook' ? 'växelflaket' : 'släpet'} med farligt gods i Sverige: låt orange skyltar, storetiketter och märken som krävs sitta kvar.`, 'ADR-S bilaga S 10.2', '49');
  const sign = JSON.stringify([m.front, m.side, m.parts, m.ibc, m.hot1]), load = r.items.map(i => [i.e.id, i.e.how || '', i.qty, i.pk || '', i.pkd || ''].join(' ')).sort().join();
  // Regler för hur man beter sig är samma för varje last. Allt annat i "Viktigt för lasten" ska göras igen vid ny last.
  const bete = /^(Rök inte|Använd bara lampor|Täckt fordon: gå bara|Ser ni ett fel|Värm fordonet|Förbränningsvärmare|Ta inte med passagerare)/;
  r.req.forEach(q => { if (grpOf(q) === '!') q.k = bete.test(q.t) ? '' : load; else if (q.g === 'U') q.k = /orange skylt|storetikett|^Skyltar och märken/i.test(q.t) ? sign : /^Före lastning/.test(q.t) ? load : ''; else if (q.g === 'K' || q.g === 'L' || (q.g === 'P' && !/^(Skriftliga instruktioner|Certifikat om godkännande)/.test(q.t))) q.k = load; }); // ny last: nya kollin och nya papper
}
// Bockarna: { nyckel: tid }. Nyckeln har fordonet (för kollin bara slaget: kollin, IBC eller tank) och hela texten, så att en ändrad åtgärd inte är bockad.
const CHK_H = 12; // timmar som en bock gäller. En gammal bock får inte visa grönt vid nästa körning.
const chkKey = q => [q.g === 'K' ? vehOf(S.veh).kind : S.veh, q.t, q.k].join('|'); // kollin är samma på ett annat fordon, men inte i FoBu eller tank
const chkRows = (r, g) => r.items.length ? r.req.filter(q => g ? grpOf(q) === g : CHK.includes(grpOf(q))) : [];
function chkGet() { const n = Date.now(); return Object.fromEntries(Object.entries(store.get('chk', {})).filter(([, t]) => t <= n && n - t < CHK_H * 36e5)); }
// Åtgärder som inte längre finns i listan tappar bocken. Kommer de tillbaka ska de göras igen.
function chkPrune() { const c = chkGet(), k = new Set(chkRows(calc()).map(chkKey)); store.set('chk', Object.fromEntries(Object.entries(c).filter(([x]) => k.has(x)))); }
// Grönt bara när allt är bockat och lasten är tillåten (r.over: fel i lasten, eller mängd saknas).
function chkState(r, g) {
  const c = chkGet(), rows = chkRows(r, g), n = rows.filter(q => c[chkKey(q)]).length, all = n === rows.length;
  return { n, done: all && !r.over, txt: !all ? `${n} av ${rows.length} klara` : r.over ? 'Fel i lasten' : `✓ Alla ${n} klara` };
}

// Kraven i rullgardiner. Alla är stängda från början (användaren 2026-12-27). S.grp är de som är öppna. "Övrigt" syns alltid.
function reqList(r) {
  const G = reqGroups(r.req), row = q => `<div class="card row"><b style="min-width:26px">${q.n}</b><div class="grow">${esc(q.t)}${src(q.s)}</div></div>`;
  const c = chkGet(), chk = x => CHK.includes(x.k) && r.items.length > 0;
  const box = q => `<label class="card row"><input type="checkbox" data-act="chk" data-k="${esc(chkKey(q))}"${c[chkKey(q)] ? ' checked' : ''}><b style="min-width:26px">${q.n}</b><div class="grow">${esc(q.t)}${src(q.s)}</div></label>`;
  const chkBody = x => `<p class="muted">Bocka när punkten är klar. Gäller den senare (till exempel parkering), eller gäller den inte er: bocka när du har läst den. Ny transport eller nytt fordon? Tryck på Återställ. Bockarna tas bort efter ${CHK_H} timmar.</p>${r.over ? '<p class="no">Lasten har ett fel eller saknar mängd. Listan blir inte grön förrän det är rättat.</p>' : ''}${x.rows.map(box).join('')}${lokal('Bockarna sparas', 'dem')}`;
  return `<h2>Krav och åtgärder</h2><p class="muted">Tryck på en rubrik för att öppna den. Läs alla innan ni kör.</p>`
    + (G.some(chk) ? '<div class="chkreset"><button class="small" data-act="chkask">↺ Återställ</button></div>' : '')
    + G.map(x => { const st = chk(x) && chkState(r, x.k); return x.show ? `<h3>${x.t}</h3>${x.rows.map(row).join('')}` : `<details class="req${chk(x) ? ` chklist ${st.done ? 'done' : 'todo'}` : ''}" data-g="${x.k}"${S.grp.has(x.k) ? ' open' : ''}><summary>${x.t} <span class="muted">${chk(x) ? st.txt : x.rows.length + ' st'}</span></summary><div>${chk(x) ? chkBody(x) : x.rows.map(row).join('')}</div></details>`; }).join('');
}
// Rutan överst i Sammanfattning (användaren 2026-12-29). Säger aldrig att det är klart att köra, bara vad som är bockat.
// Alla rader är alltid kvar, så att sidan inte hoppar när man bockar.
function leftBox(r) {
  const G = reqGroups(r.req), L = G.filter(x => CHK.includes(x.k)).map(x => ({ ...x, st: chkState(r, x.k) }));
  const left = L.filter(x => x.st.n < x.rows.length).length, read = [...G.filter(x => !CHK.includes(x.k)).map(x => x.t), ...(r.warn.length ? ['Varningar'] : [])];
  const head = r.over ? `<b class="no">Rätta lasten först</b><div>${esc(r.reason)}</div><button class="big" data-tab="1">Gå till Räkna</button>` : left ? `<b>Kvar innan ni kör: ${left} av ${L.length} listor</b>` : `<b class="ok">✓ Alla ${L.length} listor är bockade</b>`;
  return `${head}${L.map(x => { const ok = x.st.n === x.rows.length; return `<button class="goto" data-act="goto" data-g="${x.k}"><span class="${ok ? 'ok' : 'no'}">${ok ? '✓' : '○'}</span><span class="grow">${x.t}</span><span class="muted">${x.st.n} av ${x.rows.length} ›</span></button>`; }).join('')}${read.length ? `<div class="muted">Läs också: ${read.join(', ')}.</div>` : ''}`;
}
function viewSummary() {
  const r = calc();
  let h = `<h1>Sammanfattning<span class="sp"></span><button class="small" data-act="tpl">Mallar</button></h1>`;
  h += `<div class="card"><div class="row"><div class="grow">${r.items.length} ${r.items.length === 1 ? "artikel" : "artiklar"} · ${esc(r.name)}<br><span class="muted">Regler: ${S.mode === 'MIL' ? 'Militär (SäkI 13)' : 'Civil (ADR-S)'}</span></div><b class="${r.over ? 'no' : 'ok'}" style="font-size:20px">${r.level === 'FULL' ? fmt(r.points) : fmt(r.points) + ' / 1000'}</b><button class="info-btn" data-act="explain" aria-label="Förklara lasten">i</button></div></div>`;
  if (r.items.length) h += `<div class="card" id="left">${leftBox(r)}</div>`;
  h += `<button class="big" data-act="dg" ${r.items.length ? '' : 'disabled'}>📄 Godsdeklaration (svenska / English) – PDF</button>`;
  if (!r.items.length) h += `<div class="card muted">Ingen last än. Gå till Räkna och lägg till artiklar, eller ladda en mall.</div>`;
  const mk = marking(r);
  h += `<div class="duo"><div><h2>Fordonet och märkning</h2>${vehButtons(r, VEH)}`;
  if (r.items.length) h += `<div class="card">${vehSvg(mk)}${mk.txt.map(([t, s, no]) => `<div class="para${no ? ' no' : ''}">${esc(t)}${src(s)}</div>`).join('')}${envBox(r)}
  <div style="margin-top:6px">${vehOf(S.veh).kind === 'tank' ? 'Lastens faror:' : 'Etiketter på kolli:'}</div>${r.labels.map(l => `<div class="row">${labHtml(l)}<span>${esc(l)} – ${esc(labelMeaning(l))}</span></div>`).join('') || '<div class="muted">–</div>'}${src(vehOf(S.veh).kind === 'tank' ? 'ADR-S tabell A kolumn 5' : 'ADR-S 5.2.2')}</div>`;
  h += exCard(r);
  h += warnCard(r);
  h += `<h2>Lastlista</h2><div class="card">${r.items.map(i => `<div class="para">UN ${esc(i.e.un)} ${esc(i.name || nameOf(i.e))}<br><span class="muted">${esc(i.e.lab ? 'Etikett ' + i.e.lab : '')} · ${esc(variant(i.e))} · ${i.pcs ? fmt(i.pcs) + ' st · ' : ''}${esc(qtyTxt(i))} · ${fmt(ptsOf(i))} p</span></div>`).join('') || '<span class="muted">–</span>'}
  <div style="margin-top:8px"><b>Totalt: ${fmt(r.points)}</b></div></div>`;
  h += '</div><div>' + reqList(r) + '</div></div>';
  h += `<button class="big" data-act="print" ${r.items.length ? '' : 'disabled'}>Spara sammanfattning som PDF</button>${PDFTXT}`;
  if (inApp()) h += `<div class="card no">Du har öppnat sidan i en app (t.ex. Instagram). Där fungerar inte alltid PDF och offline. Tryck på ⋮ och välj "Öppna i Chrome" / "Öppna i webbläsare".</div>`;
  h += `<p class="muted">Appen är ett hjälpmedel. SäkI Tp farligt gods och beslut av chef/säkerhetsrådgivare gäller alltid först.</p>`;
  return h;
}


// ---------- Godsdeklaration (ADR-S 5.4.1) + PDF ----------
// Flera namn med "eller" i tabell A: bara det mest relevanta ska stå i godsdeklarationen (ADR-S 3.1.2.2). Användaren väljer.
const sfx = (a, b, c = '') => b.map(x => a + x + c);
const NAMES = {
  '0150': { sv: sfx('PENTAERYTRITTETRANITRAT (PENTAERYTRITOLTETRANITRAT, PETN), ', ['FUKTAD', 'OKÄNSLIGGJORD']), en: sfx('PENTAERYTHRITE TETRANITRATE (PENTAERYTHRITOL TETRANITRATE; PETN), ', ['WETTED', 'DESENSITIZED']) },
  '1373': { sv: sfx('FIBRER, ', ['ANIMALISKA, N.O.S.', 'VEGETABILISKA, N.O.S.', 'SYNTETISKA, N.O.S.']).concat(sfx('VÄV, ', ['ANIMALISK, N.O.S.', 'VEGETABILISK, N.O.S.', 'SYNTETISK, N.O.S.'])), en: sfx('FIBRES, ', ['ANIMAL, N.O.S.', 'VEGETABLE, N.O.S.', 'SYNTHETIC, N.O.S.']).concat(sfx('FABRICS, ', ['ANIMAL, N.O.S.', 'VEGETABLE, N.O.S.', 'SYNTHETIC, N.O.S.'])) },
  '1656': { sv: sfx('NIKOTINHYDROKLORID, ', ['FLYTANDE', 'LÖSNING']), en: sfx('NICOTINE HYDROCHLORIDE, ', ['LIQUID', 'SOLUTION']) },
  '2557': { sv: ['MED', 'UTAN'].flatMap(a => sfx(`NITROCELLULOSA, BLANDNING ${a} MJUKNINGSMEDEL, `, ['MED PIGMENT', 'UTAN PIGMENT'])), en: ['WITH', 'WITHOUT'].flatMap(a => sfx(`NITROCELLULOSE, MIXTURE ${a} PLASTICIZER, `, ['WITH PIGMENT', 'WITHOUT PIGMENT'])) },
  '2793': { sv: sfx('METALLISKT JÄRN, ', ['BORRSPÅN', 'FRÄSSPÅN', 'SVARVSPÅN', 'BEARBETNINGSSPÅN']), en: sfx('FERROUS METAL ', ['BORINGS', 'SHAVINGS', 'TURNINGS', 'CUTTINGS']) },
  '2909': { sv: sfx('RADIOAKTIVT ÄMNE, UNDANTAGET KOLLI - FÖREMÅL TILLVERKADE AV ', ['NATURLIGT URAN', 'UTARMAT URAN', 'NATURLIGT TORIUM']), en: sfx('RADIOACTIVE MATERIAL, EXCEPTED PACKAGE - ARTICLES MANUFACTURED FROM ', ['NATURAL URANIUM', 'DEPLETED URANIUM', 'NATURAL THORIUM']) },
  '2911': { sv: sfx('RADIOAKTIVT ÄMNE, UNDANTAGET KOLLI - ', ['INSTRUMENT', 'FÖREMÅL']), en: sfx('RADIOACTIVE MATERIAL, EXCEPTED PACKAGE - ', ['INSTRUMENTS', 'ARTICLES']) },
  '3375': { sv: sfx('AMMONIUMNITRAT, ', ['EMULSION', 'SUSPENSION', 'GEL']), en: sfx('AMMONIUM NITRATE ', ['EMULSION', 'SUSPENSION', 'GEL']) },
};
const NAMES_EN = { '1353': ['FIBRES IMPREGNATED WITH WEAKLY NITRATED NITROCELLULOSE, N.O.S.', 'FABRICS IMPREGNATED WITH WEAKLY NITRATED NITROCELLULOSE, N.O.S.'], '1712': ['ZINC ARSENATE', 'ZINC ARSENITE', 'ZINC ARSENATE AND ZINC ARSENITE MIXTURE'], '3164': ['ARTICLES, PRESSURIZED, PNEUMATIC', 'ARTICLES, PRESSURIZED, HYDRAULIC'] };
const fullName = (e, lang) => (lang === 'en' && DB.en && DB.en[e.id]) || e.sv;
function nameOpts(e, lang) {
  const en = lang === 'en' && DB.en && DB.en[e.id];
  if (NAMES[e.un]) return NAMES[e.un][en ? 'en' : 'sv'];
  if (en && NAMES_EN[e.un]) return NAMES_EN[e.un];
  if (e.un === '1381') { const t = e.cl === 'ST4'; return en ? ['WHITE', 'YELLOW'].flatMap(c => sfx(`PHOSPHORUS, ${c}, `, t ? ['DRY'] : ['UNDER WATER', 'IN SOLUTION'])) : ['VIT', 'GUL'].flatMap(c => sfx(`FOSFOR, ${c}, `, t ? ['TORR'] : ['I VATTEN', 'I LÖSNING'])); }
  if (e.un === '0391') return null; // samma ämne, fuktat eller desensibiliserat: hela namnet står kvar
  const s = fullName(e, lang), w = en ? ' or ' : ' eller ', out = []; let dep = 0, st = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') dep++; else if (s[i] === ')') dep--;
    if (!dep && s.startsWith(w, i) && /^[\d,.'()[\]-]*[A-ZÅÄÖ]{2}/.test(s.slice(i + w.length))) { out.push(s.slice(st, i)); st = i + w.length; }
  }
  return out.length ? [...out, s.slice(st)].map(x => x.replace(/,$/, '').trim()) : null;
}
const pickName = (i, lang) => { const o = nameOpts(i.e, lang), v = i.nm && i.nm[lang]; return o && o.includes(v) ? v : ''; };
// Klass eller etikett i godsdeklarationen (ADR-S 5.4.1.1.1 c): 9A skrivs 9, klass 7 skrivs 7. Sekundärfara inom parentes.
function docLab(e) {
  const l = labelsOf(e), sub = x => (x.length ? ` (${x.join(', ')})` : '');
  if (e.c === '1') return (e.cl || '……') + sub(l.filter(x => !['1', '1.4', '1.5', '1.6'].includes(x)));
  if (e.c === '7') return '7' + sub(l.filter(x => !/^7[A-Z]?$/.test(x)));
  const m = l.map(x => x === '9A' ? '9' : x);
  return m.length ? m[0] + sub(m.slice(1)) : e.c;
}
const LVL_EN = { 'Speciell tillämpning': 'Special application (SäkI Tp FG 13)', 'Värdeberäknad mängd': 'Calculated quantity, max 1000 (SäkI Tp FG 13 / ADR 1.1.3.6)', 'Undantag 1.1.3.6': 'Exemption ADR 1.1.3.6', 'ADR fullt ut': 'Full ADR' };
const PDFENC = s => String(s).replace(/[₀-₉]/g, c => c.charCodeAt(0) - 0x2080).replace(/[‐‑−]/g, '-').replace(/[“”„]/g, '"').replace(/[‘‚]/g, "'").replace(/[^\x20-\xff]/g, c => ({ '•': '\x95', '–': '\x96', '—': '\x97', '…': '\x85', '’': '\x92', '·': '\xb7', '×': '\xd7', '≤': '<=', '≥': '>=', '€': '\x80' }[c] || '?')).replace(/([\\()])/g, '\\$1');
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
// Teckenbredder för Helvetica och Helvetica-Bold (tecken 32–126), i tusendelar av storleken. Versaler är bredare än gemener.
const HW = ['278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584',
  '278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584'].map(x => x.split(' ').map(Number));
const tw = (s, size, bold) => [...String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')].reduce((a, c) => a + (HW[bold ? 1 : 0][c.charCodeAt(0) - 32] || (c === '…' ? 1000 : 600)), 0) * size / 1000;
function wrapW(s, size, w, bold) { const out = []; let cur = ''; for (const word of String(s).split(' ')) { const t = cur ? cur + ' ' + word : word; if (tw(t, size, bold) > w && cur) { out.push(cur); cur = word; } else cur = t; while (cur.length > 1 && tw(cur, size, bold) > w) { let n = cur.length - 1; while (n > 1 && tw(cur.slice(0, n), size, bold) > w) n--; out.push(cur.slice(0, n)); cur = cur.slice(n); } } if (cur) out.push(cur); return out.length ? out : ['']; }
// Enkel textlista -> PDF (sammanfattning)
function pdfBytes(lines) {
  const H = 842, M = 50, pages = [[]]; let y = H - M;
  for (const l of lines) { const size = l.size || 11; for (const part of wrapW(l.t || ' ', size, 495, l.bold)) { if (y < M + size) { pages.push([]); y = H - M; } pages[pages.length - 1].push({ x: M, y, size, bold: l.bold, t: part }); y -= size * 1.45; } }
  return pdfWrite(pages);
}
const today = () => { const d = new Date(), z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
// Underskriften gäller bara den last och de uppgifter som fanns när den skrevs.
const sigKey = () => JSON.stringify([S.items.map(i => [i.id, i.cl, i.qty, i.name, i.pk, i.pkd, i.st, i.fack, i.nm, i.tech, i.tc, i.te, i.cool, isEnv(i), ...(i.bat || i.big || i.fg ? [i.bat, i.big, i.fg] : []), ...['how', 'fw', 'avf', 'old', 'o96', 'lc', 'rn', ...DGX].filter(k => i[k]).map(k => k + i[k])]), S.mode, S.level, S.veh, Object.entries(store.get('dg', {})).filter(x => x[1]).sort()]);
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
// Delad last (bil + släp) ger en godsdeklaration för varje fordon (ADR-S 5.4.1.4.2).
const VEH_EN = { van: 'Van', truck: 'Truck', trailer: 'Truck + trailer', hook: 'Hook-lift truck + container', fobu: 'FoBu (IBC)', tankc: 'Tank-container', tank: 'Tank-vehicle' };
function dgForm(lang) {
  const r = calc(); if (!r.split || !r.split.ok) return dgPages(lang, r, lang === 'en' ? VEH_EN[vehOf(S.veh).v] : vehOf(S.veh).t);
  const en = lang === 'en';
  return [[r.split.car, en ? 'Truck' : 'Bil'], [r.split.trl, en ? 'Trailer' : 'Släp']].flatMap(([items, n]) => dgPages(lang, { ...r, items, points: clean(items.reduce((a, i) => a + ptsOf(i), 0)), unit: r.points }, n));
}
// Kontroll- och nödlägestemperatur ska stå i godsdeklarationen (5.4.1.1.15).
const tempC = e => /TEMPERATURKONTROLL/i.test(e.sv);
// Tömda, ej rengjorda förpackningar (ADR-S 5.4.1.1.6.2.1, SäkI 13 kap 2 mom 37).
function tomName(i, en) {
  const p = String(i.pkd || ''), k = i.e.c === '2' ? 1 : /ibc/i.test(p) || (vehOf(S.veh).kind === 'ibc' && inTank(i.e, 'fobu')) ? 2 : /storförp|large/i.test(p) ? 3 : 0;
  return `${i.pk ? fmt(i.pk) + ' × ' : ''}${(en ? ['EMPTY PACKAGING', 'EMPTY RECEPTACLE', 'EMPTY IBC', 'EMPTY LARGE PACKAGING'] : ['TÖMD FÖRPACKNING', 'TÖMT KÄRL', 'TÖMD IBC-BEHÅLLARE', 'TÖMD STORFÖRPACKNING'])[k]}, ${docLab(i.e)}`;
}
// Fler uppgifter i godsdeklarationen (5.4.1.1.19, 5.4.1.2). Fälten sparas på varan.
const DGX = ['kl', 'nuk', 'frm', 'akt', 'kat7', 'ti', 'fis', 'crt', 'a2', 'atg', 'ans', 'gas', 'hall', 'rest', 'p101', 'p101l', 'el1', 'gk', 'prv', 'k41', 'p99', 'brg', 'hn', 'k43', 'upp', 'k42', 'k67', 'kib'];
const isR7 = e => e.c === '7' && !EXC7.includes(e.un);
const FISS = e => isR7(e) && /FISSILT/.test(e.sv); // versaler: fissilt. "ej fissilt eller undantaget fissilt" är gemener
const CERT7 = ['2916', '2917', '2919', '2977', '2978', '3323', '3324', '3325', '3326', '3327', '3328', '3329', '3330', '3331', '3332', '3333'];
const LSA_SCO = ['2913', '3321', '3322', '3324', '3325', '3326']; // LSA-II, LSA-III och SCO (5.4.1.2.5.1 j)
const is62 = e => e.c === '6.2' && e.un !== '3373'; // UN 3373 följer bara P650 (särbestämmelse 319)
const POLYM = ['3531', '3532', '3533', '3534']; // polymeriserande ämnen
const isSR = e => /^(31[01]\d|3120|32[23]\d|3240)$/.test(e.un) && (e.cv || []).includes(15); // självreaktiva ämnen och organiska peroxider
const isKarl = e => e.c === '2' && isFlaska(e) && vehOf(S.veh).kind !== 'tank'; // gasflaskor och andra tryckkärl (5.4.1.2.2 b)
const techOf = e => e.tn || e.un === '1012'; // UN 1012: namnet på gasen (5.4.1.2.2 e)
const tankGas = i => vehOf(S.veh).kind === 'tank' && i.e.c === '2' && i.e.how !== 'TOM';
// Tillåtna namn för blandningar (särbestämmelse 581, 582, 583). I tank räcker inte "butan" eller "propan" (583, fotnot a).
const MIXN = { 1060: 'P1|P2', 1078: 'F1|F2|F3', 1965: 'A01|A02|A0|A1|A|B1|B2|B|C' };
const mixNamn = i => !!MIXN[i.e.un] && new RegExp(`(^|[^\\p{L}])(blandning|mixture) (${MIXN[i.e.un]})(?![\\p{L}\\d])`, 'iu').test(`${i.tech || ''} | ${pickName(i, 'sv')}`);
const isMix = i => tankGas(i) && /BLANDNING|N\.O\.S/.test(i.e.sv) && !mixNamn(i);
const isKyld = i => tankGas(i) && vehOf(S.veh).cont && /^3/.test(i.e.cl || '');
const restKl = s => [...new Set(String(s || '').match(/\d(\.\d)?/g) || [])].sort().join(', ');
const KAT7 = { 'I-VIT': 'I-WHITE', 'II-GUL': 'II-YELLOW', 'III-GUL': 'III-YELLOW' };
// Uppgifter i klass 7, i den ordning som 5.4.1.2.5.1 anger. Direkt efter tunnelkoden.
function doc7(i, en) {
  if (EXC7.includes(i.e.un)) return i.crt ? `, ${i.crt}` : '';
  if (!isR7(i.e)) return '';
  const D = '……';
  return ', ' + [i.nuk || D, i.frm || D, i.akt || D, i.kat7 ? (en ? KAT7[i.kat7] : i.kat7) : D, i.kat7 === 'I-VIT' ? '' : `TI ${String(i.ti || D).replace(/^TI\s*/i, '')}`, i.fis || (FISS(i.e) ? `CSI ${D}` : ''), i.crt || (CERT7.includes(i.e.un) ? D : ''), i.kl === 'ja' ? (en ? 'EXCLUSIVE USE SHIPMENT' : 'KOMPLETT LAST') : '', LSA_SCO.includes(i.e.un) ? `${String(i.a2 || D).replace(/\s*A2$/i, '')} A2` : ''].filter(Boolean).join(', ');
}
// Texter som krävs i vissa fall (5.4.1.2.1 e, 5.4.1.2.2, 5.4.1.2.3, 5.4.1.2.4, 5.4.1.2.5.2).
const isP99 = e => (pi(e, 'P099') || pi(e, 'IBC99')) && vehOf(S.veh).kind !== 'tank';
const kanBrg = i => isBrg(i.e) && i.e.how !== 'TOM' && vehOf(S.veh).kind !== 'tank';
const tomTank = i => vehOf(S.veh).kind === 'tank' && i.e.how === 'TOM'; // kontrollen har gått ut: 5.4.1.1.6.4
// Avfall i tank eller IBC-behållare där datumet för kontroll har gått ut (5.4.1.1.11): [fält, hänvisning, text på knappen].
function utgK(i) {
  const v = vehOf(S.veh), un = i.e.c !== '2' ? '6.7.2.19.6.1' : isKryo(i.e) ? '6.7.4.14.6.1' : '6.7.3.15.6.1';
  if (!i.avf || i.e.how) return [];
  if (v.kind === 'tank') return [['k42', '4.3.2.3.7', 'Tankens kontroll har gått ut (4.3.2.3.7 b)'], ...(v.cont ? [['k67', un, `UN-tank: kontrollen har gått ut (${un} b)`]] : [])];
  return /I/.test(i.e.tk || '') ? [['kib', '4.1.2.2', 'IBC: kontrollen har gått ut (4.1.2.2 b)']] : [];
}
// Avfall: får mängden uppskattas (5.4.1.1.3.2)? Nej för 1.1.3.6, klass 4.3 och ämnena i 2.1.3.5.3. Klass 6.1 FG I giftigt vid inandning: särbestämmelse 354 eller namnet. För andra 6.1 FG I en text i kravet.
const ejUpp = e => ['1', '4.3', '5.2', '7'].includes(e.c) || (e.c === '2' && !['1950', '2037'].includes(e.un)) || (e.c === '6.2' && e.un !== '3291') || (e.c === '3' && e.cl === 'D') || (e.c === '4.1' && /^(D|SR)/.test(e.cl || '')) || (e.c === '4.2' && (e.pg === 'I' || e.un === '2870')) || (e.c === '6.1' && e.pg === 'I' && ((e.sp || []).includes(354) || /VID INANDNING|inandningsbara/.test(e.sv)));
const kanUpp = i => !!i.avf && !i.e.how && S.level === 'FULL' && !ejUpp(i.e);
function docX(i, en) {
  const D = '……………', o = [], p52 = i.e.c === '5.2';
  if (S.mode === 'MIL' && isHn(i.e)) o.push(`${en ? 'TRADE NAME' : 'HANDELSNAMN'}: ${i.hn || D}`);
  if (i.e.c === '1' && i.p101) o.push(`${en ? 'PACKAGING APPROVED BY THE COMPETENT AUTHORITY OF' : 'FÖRPACKNINGEN ÄR GODKÄND AV BEHÖRIG MYNDIGHET I'} ${i.p101l || D}`);
  if (i.p99 && isP99(i.e)) o.push(en ? 'PACKAGING APPROVED BY THE COMPETENT AUTHORITY' : 'FÖRPACKNINGEN ÄR GODKÄND AV BEHÖRIG MYNDIGHET');
  if (i.brg && kanBrg(i)) o.push(isFlaska(i.e) ? (en ? 'SALVAGE PRESSURE RECEPTACLE' : 'BÄRGNINGSTRYCKKÄRL') : en ? 'SALVAGE PACKAGING' : 'BÄRGNINGSFÖRPACKNING');
  if (isMix(i)) o.push(`${en ? 'COMPOSITION' : 'SAMMANSÄTTNING'}: ${i.gas || D}`);
  if (isKyld(i) && i.hall !== '-') o.push(`${en ? 'End of holding time' : 'Hålltiden upphör'}: ${i.hall || D}`);
  if (i.upp && kanUpp(i)) o.push(en ? 'QUANTITY ESTIMATED IN ACCORDANCE WITH 5.4.1.1.3.2' : 'MÄNGDEN UPPSKATTAD I ENLIGHET MED 5.4.1.1.3.2');
  if (i.k43 && tomTank(i)) o.push(en ? 'CARRIAGE IN ACCORDANCE WITH 4.3.2.4.4' : 'TRANSPORT ENLIGT 4.3.2.4.4');
  utgK(i).filter(([k]) => i[k]).forEach(([, r]) => o.push(`${en ? 'CARRIAGE IN ACCORDANCE WITH' : 'TRANSPORT ENLIGT'} ${r} (b)`));
  if (i.k41 && isKarl(i.e)) o.push(en ? 'CARRIAGE IN ACCORDANCE WITH 4.1.6.10' : 'TRANSPORT ENLIGT 4.1.6.10');
  if (isSR(i.e)) {
    const enl = n => `${en ? 'CARRIAGE IN ACCORDANCE WITH' : 'TRANSPORT ENLIGT'} ${n}`;
    if (i.el1 && labelsOf(i.e).includes('1')) o.push(en ? 'THE LABEL CONFORMING TO MODEL NO. 1 IS NOT REQUIRED' : 'ETIKETT ENLIGT FÖRLAGA NR 1 KRÄVS EJ');
    if (i.gk) o.push(enl(p52 ? '2.2.52.1.8' : '2.2.41.1.13'));
    if (i.prv) o.push(enl(p52 ? '2.2.52.1.9' : '2.2.41.1.15'));
  }
  if (is62(i.e)) o.push(`${en ? 'RESPONSIBLE PERSON' : 'ANSVARIG PERSON'}: ${i.ans || D}`);
  if (isR7(i.e)) o.push(`${en ? 'ACTIONS BY THE CARRIER' : 'ÅTGÄRDER FÖR TRANSPORTÖREN'}: ${i.atg || D}`);
  return o.length ? ', ' + o.join(', ') : '';
}
// Fält i formuläret för varorna ovan.
function dgFields(i) {
  const f = (k, ph, max = 200) => (([l, x]) => `<div class="muted" style="margin-top:6px">${l}</div><input type="text" data-act="dgx" data-k="${k}" data-i="${i.idx}" maxlength="${max}" placeholder="${x ? 'T.ex. ' + x : ''}" aria-label="${l}" value="${esc(i[k] || '')}">`)(ph.split(', t.ex. ')), e = i.e;
  if (EXC7.includes(e.un)) return f('crt', 'Certifikat: igenkänningsmärke (om det finns)');
  return (isR7(e) ? f('nuk', 'Radionuklid, t.ex. Ir-192') + f('frm', 'Fysikalisk och kemisk form, eller speciell beskaffenhet') + f('akt', 'Högsta aktivitet, t.ex. 500 GBq', 60)
    + `<div class="muted" style="margin-top:6px">Kategori</div><select data-act="dgx" data-k="kat7" data-i="${i.idx}" aria-label="Kategori"><option value="">Välj kategori…</option>${Object.keys(KAT7).map(k => `<option${i.kat7 === k ? ' selected' : ''}>${k}</option>`).join('')}</select>`
    + (i.kat7 === 'I-VIT' ? '' : f('ti', 'Transportindex (TI), t.ex. 1,2', 12)) + f('fis', FISS(e) ? 'Fissilt: CSI, t.ex. CSI 5' : 'Undantaget fissilt: hänvisning och massa (om det gäller)') + f('crt', `Certifikat: igenkänningsmärke${CERT7.includes(e.un) ? '' : ' (om det finns)'}`) + (LSA_SCO.includes(e.un) ? f('a2', 'Aktivitet som multipel av A2, t.ex. 0,5', 12) : '') + f('atg', 'Åtgärder för transportören (lastning, färdväg, nödåtgärder), t.ex. inga särskilda åtgärder', 400)
    + `<div class="muted">Flera kollin: ta med en lista med uppgifterna för varje kolli. Komplett last väljer du i Räkna.</div>${src('ADR-S 5.4.1.2.5.1, 5.4.1.2.5.2')}` : '')
    + (is62(e) ? f('ans', 'Ansvarig person: namn och telefonnummer') : '') + (isMix(i) ? f('gas', 'Blandningens sammansättning i volym- eller viktprocent', 300) : '')
    + (isKyld(i) ? (i.hall === '-' ? '' : f('hall', 'Hålltiden upphör (DD/MM/ÅÅÅÅ), t.ex. 24/01/2027', 10)) + `<div class="chips" style="margin-top:6px"><button class="${i.hall === '-' ? 'on' : ''}" data-act="dghall" data-i="${i.idx}">${i.hall === '-' ? '☑' : '☐'} Hålltiden är inte beräknad enligt 4.2.3.7.1 eller 4.3.3.5</button></div>` : '')
    + (e.un === '3509' ? f('rest', 'Rester av klass, t.ex. 3, 4.1, 6.1', 60) : '') + (e.c === '1' && i.p101 ? f('p101l', 'P101: landet som har godkänt, t.ex. S', 40) : '') + (S.mode === 'MIL' && isHn(e) ? f('hn', 'Handelsnamn på sprängämnet') : '');
}
// Uppgifter som saknas i fälten ovan.
function missX(it) {
  const m = [], M = (g, t, s) => { if (g.length) m.push([`${unqOf(g)}: ${t}`, s]); };
  it.filter(i => isR7(i.e)).forEach(i => {
    const e = i.e, l = [!i.nuk && 'radionuklid', !i.frm && 'fysikalisk och kemisk form (eller speciell beskaffenhet)', !i.akt && 'högsta aktivitet i Bq', !i.kat7 && 'kategori (I-VIT, II-GUL eller III-GUL)', i.kat7 !== 'I-VIT' && !i.ti && 'transportindex (TI)', FISS(e) && !i.fis && 'kriticitetssäkerhetsindex (CSI) eller undantag för fissilt ämne', CERT7.includes(e.un) && !i.crt && 'igenkänningsmärke för certifikat', LSA_SCO.includes(e.un) && !i.a2 && 'aktivitet som multipel av A2', !i.kl && 'svara i Räkna om det är komplett last'].filter(Boolean);
    if (l.length) M([i], l.join(', ') + '.', 'ADR-S 5.4.1.2.5.1');
    if (!i.atg) M([i], 'åtgärder för transportören vid lastning, transport och lossning, färdväg och nödåtgärder. Behövs inga: skriv det.', 'ADR-S 5.4.1.2.5.2');
  });
  M(it.filter(i => is62(i.e) && !i.ans), 'namn och telefonnummer till en ansvarig person.', 'ADR-S 5.4.1.2.4');
  M(it.filter(i => isMix(i) && !i.gas), 'är gasen en blandning ska sammansättningen stå i volym- eller viktprocent. Ämnen under 1 % behövs inte.', 'ADR-S 5.4.1.2.2 a');
  it.filter(i => isMix(i) && !i.gas && MIXN[i.e.un]).forEach(i => M([i], `sammansättningen behövs inte om det tekniska namnet är ${MIXN[i.e.un].split('|').map(x => `Blandning ${x}`).join(', ')}.${i.e.un === '1965' ? ' Bara "propan" eller "butan" räcker inte i tank.' : ''}`, 'ADR-S 3.3 (581, 582, 583)'));
  M(it.filter(i => isKyld(i) && i.hall !== '-' && !/^\d\d\/\d\d\/\d{4}$/.test(i.hall || '')), 'datum när hålltiden upphör (DD/MM/ÅÅÅÅ).', 'ADR-S 5.4.1.2.2 d');
  M(it.filter(i => i.e.un === '3509' && !restKl(i.rest)), 'klasserna för resterna, till exempel 3, 4.1, 6.1.', 'ADR-S 5.4.1.1.19');
  if (S.mode === 'MIL') M(it.filter(i => isHn(i.e) && !i.hn), 'handelsnamnet på sprängämnet.', 'SäkI 13 kap 2 mom 84');
  M(it.filter(i => i.e.c === '1' && i.p101 && !i.p101l), 'landet vars myndighet har godkänt förpackningen (P101).', 'ADR-S 5.4.1.2.1 e, 4.1.4.1 P101');
  return m;
}
const isFw = e => (e.sp || []).includes(645);
// Texter som särbestämmelser kräver i godsdeklarationen (ADR-S 3.3: 363 l, 376, 640, 677). 640X gäller bara tank.
function docSp(i, en) {
  const T = n => en ? `, Transport in accordance with special provision ${n}` : `, Transport enligt särbestämmelse ${n}`;
  return (vehOf(S.veh).kind === 'tank' && i.e.x ? (en ? `, Special provision 640${i.e.x}` : `, Särbestämmelse 640${i.e.x}`) : '') + (big363(i) ? T(363) : '')
    + (BAT[i.e.un] && ['stab', 'farl'].includes(i.bat) ? T(376) + (i.bat === 'farl' ? (en ? ', Transport category 0' : ', Transportkategori 0') : '') : '')
    + (isFw(i.e) ? (([a, b]) => en ? `, Classification of fireworks by the competent authority of ${a} with the firework reference ${b}` : `, Klassificeringen av fyrverkeri genom behörig myndighet i ${a} med fyrverkeribeteckningen ${b}`)(i.fw ? [i.fw.split('/')[0], i.fw] : ['……', '……']) : '')
    + (S.mode === 'MIL' && i.old && i.e.c === '1' ? (en ? ', MILITARY GOODS PACKAGED PRIOR TO 1 JANUARY 1990' : ', MILITÄRT GODS, FÖRPACKAT FÖRE DEN 1 JANUARI 1990') : '')
    + (i.o96 && i.e.c === '1' ? (en ? ', GOODS OF CLASS 1 PACKAGED BETWEEN 1 JANUARY 1990 AND 31 DECEMBER 1996' : ', GODS I KLASS 1, FÖRPACKAT MELLAN DEN 1 JANUARI 1990 OCH DEN 31 DECEMBER 1996') : '');
}
function dgPages(lang, r, vehName) {
  const t = MF[lang], d = store.get('dg', {}), pages = [], sig = sigs();
  const drawSig = (st, x, y, w, h) => (st || []).forEach(line => { for (let k = 1; k < line.length; k++) P.push({ l: [x + line[k - 1][0] * w, y + (1 - line[k - 1][1]) * h, x + line[k][0] * w, y + (1 - line[k][1]) * h], w: 1.1 }); });
  const X = 30, W = 535, TOP = 812, BOT = 30;
  let P;
  const txt = (x, y, s, size = 8, bold = false) => P.push({ t: s, x, y, size, bold });
  const box = (x, y, w, h, fill) => P.push({ r: [x, y, w, h], fill });
  const para = (x, y, w, s, size, bold, max = 99) => { const ls = wrapW(s, size, w, bold).slice(0, max); ls.forEach((l, k) => txt(x, y - k * size * 1.2, l, size, bold)); return ls.length * size * 1.2; };
  const cell = (x, yT, w, h, lab, val, o = {}) => { box(x, yT - h, w, h); let used = para(x + 3, yT - 7, w - 6, lab, 5.8, false, 3); if (!val) return; let z = o.size || 8.5; const b = o.bold !== false, room = () => Math.max(1, Math.floor((h - used - 6) / (z * 1.2))); while (z > 4.5 && wrapW(val, z, w - 8, b).length > room()) z -= 0.5; para(x + 4, yT - 9 - used, w - 8, val, z, b, room()); };
  // Varulista
  const rows = r.items.filter(i => !notAdr(i.e) || SPEC55[i.e.un] || big363(i)).map(i => {
    if (SPEC55[i.e.un]) return { mark: '', desc: i.e.un === '1845' ? `UN 1845, ${lang === 'en' ? 'CARBON DIOXIDE, SOLID' : 'KOLDIOXID, FAST'}${i.cool === 'kyl' ? (lang === 'en' ? ', AS COOLANT' : ', SOM KYLMEDEL') : ''}` : `UN 3359, ${lang === 'en' ? 'FUMIGATED CARGO TRANSPORT UNIT' : 'GASBEHANDLAD LASTBÄRARE'}, 9, ${i.tech || '……………'}`, net: i.e.un === '1845' && i.qty > 0 ? `${fmt(i.qty)} kg` : '', gross: '' };
    const tv = vehOf(S.veh), tomT = i.e.how === 'TOM';
    if (tomT && tv.kind !== 'tank') return { mark: '', desc: tomName(i, lang === 'en'), net: '', gross: '' };
    const e = i.e, name = (i.avf && !/AVFALL/i.test(e.sv) ? (lang === 'en' ? 'WASTE ' : 'AVFALL ') : '') + (pickName(i, lang) || fullName(e, lang)) + (techOf(e) || (MIXN[e.un] && i.tech) ? ` (${i.tech || '……………'})` : '') + (e.un === '3509' ? ` (${lang === 'en' ? 'WITH RESIDUES OF' : 'MED RESTER AV'} ${restKl(i.rest) || '……'})` : '');
    const pg = /^I{1,3}$/.test(e.pg) ? ', ' + (lang === 'en' ? 'PG ' : 'FG ') + e.pg : '';
    const desc = `${tomT ? (lang === 'en' ? `EMPTY ${tv.cont ? 'TANK-CONTAINER' : 'TANK-VEHICLE'}, LAST LOAD: ` : `${tv.cont ? 'TÖMD TANKCONTAINER' : 'TÖMT TANKFORDON'}, SENASTE LAST: `) : i.pk ? fmt(i.pk) + ' ' + (i.pkd || (+i.pk === 1 ? (lang === 'en' ? 'package' : 'kolli') : lang === 'en' ? 'packages' : 'kollin')) + ', ' : ''}UN ${e.un} ${name}, ${docLab(e)}${pg}, ${e.tun && e.tun !== '-' ? '(' + e.tun + ')' : '(-)'}${doc7(i, lang === 'en')}${isEnv(i) && !ENV_UN.includes(e.un) ? (lang === 'en' ? ', ENVIRONMENTALLY HAZARDOUS' : ', MILJÖFARLIGT') : ''}${isTank(S.veh) && i.fack ? `, ${lang === 'en' ? 'tank/compartment' : 'tank/tankfack'}: ${i.fack}` : ''}${tempC(e) ? (lang === 'en' ? `, CONTROL TEMPERATURE: ${i.tc || '……'} °C, EMERGENCY TEMPERATURE: ${i.te || '……'} °C` : `, KONTROLLTEMPERATUR ${i.tc || '……'} °C, NÖDLÄGESTEMPERATUR ${i.te || '……'} °C`) : ''}${docSp(i, lang === 'en')}${docX(i, lang === 'en')}`;
    const net = tomT ? '' : !(i.qty > 0) ? (e.un === '3509' ? '' : '…') : e.c === '1' ? `${fmt(i.qty)} kg ${t.nex}` : `${fmt(i.qty)} ${unitShort(i, lang === 'en')}`;
    return { mark: i.name && i.name !== nameOf(e) && i.name !== e.sv ? i.name : '', desc, net, gross: i.gw ? fmt(i.gw) : '' };
  });
  const ex = r.items.filter(i => i.e.c === '1' && !i.e.how), sums = [];
  if (ex.length) { [...new Set(ex.map(i => i.e.un))].forEach(un => sums.push(`UN ${un}: ${fmt(ex.filter(i => i.e.un === un).reduce((a, i) => clean(a + i.qty), 0))} kg ${t.nex}`)); sums.push(`${t.tot1}: ${fmt(ex.reduce((a, i) => clean(a + i.qty), 0))} kg`); }
  if (r.level !== 'FULL') { catSums(r.items).forEach(([c, f, q]) => sums.push(`${t.cat} ${c}: ${fmt(q)} × ${f} = ${fmt(clean(q * f))}`)); sums.push(`${t.val}: ${fmt(r.points)}`); if (r.unit !== undefined) sums.push(`${lang === 'en' ? 'Whole transport unit' : 'Hela transportenheten'}: ${fmt(r.unit)}`); }
  const C = [[t.f14, 95], [t.f14b, 270], [t.gross, 55], [t.net, 80], [t.cube, 35]];
  const rowH = rw => Math.max(16, Math.max(...[rw.mark, rw.desc, rw.gross, rw.net].map((v, k) => wrapW(v, k === 1 ? 8 : 7.5, C[k][1] - 7, k === 1).length)) * 9.6 + 6);
  // Dela rader och summor på sidor. Plats under tabellhuvudet ned till sidfoten. Sista sidan behöver också plats för ruta 15–22 (LAST).
  const AV = n => n ? 692 : 558, LAST = 184, flow = [...rows.map(rw => ({ rw, h: rowH(rw) })), ...sums.map(sum => ({ sum, h: 10 }))];
  const hOf = l => l.reduce((a, x) => a + x.h, 0) + (l.some(x => x.sum) ? 8 : 0), chunks = [[]];
  flow.forEach(x => { const c = chunks[chunks.length - 1]; if (c.length && hOf([...c, x]) > AV(chunks.length - 1)) chunks.push([x]); else c.push(x); });
  if (hOf(chunks[chunks.length - 1]) > AV(chunks.length - 1) - LAST) {
    // Flytta slutet till en ny sida: summorna och minst en vara, om de får plats.
    const c = chunks[chunks.length - 1], tail = [];
    while (c.length > 1 && !(tail[0] && tail[0].rw) && hOf([c[c.length - 1], ...tail]) <= AV(1) - LAST) tail.unshift(c.pop());
    chunks.push(tail);
  }
  const N = chunks.length;
  const head = (n) => {
    P = []; pages.push(P);
    txt(X, TOP + 6, t.h + (n > 1 ? ' – ' + t.cont : ''), 11, true);
    let y = TOP;
    cell(X, y, W / 2, 50, t.f1, d.from);
    cell(X + W / 2, y, W / 2, 17, t.f2, d.docnr, { size: 8 }); cell(X + W / 2, y - 17, W / 4, 17, t.f3(n, N), ''); cell(X + 3 * W / 4, y - 17, W / 4, 17, t.f4, d.ref, { size: 7.5 }); cell(X + W / 2, y - 34, W / 2, 16, t.f5, '');
    y -= 50; return y;
  };
  const table = (y, flowed) => {
    const list = flowed.filter(x => x.rw).map(x => x.rw), sl = flowed.filter(x => x.sum).map(x => x.sum);
    let cx = X; C.forEach(([n, w]) => { box(cx, y - 20, w, 20, '0.92 0.92 0.92'); para(cx + 3, y - 7, w - 6, n, 5.8, true, 2); cx += w; }); y -= 20;
    const y0 = y;
    list.forEach(rw => { const h = rowH(rw); let cx = X; [rw.mark, rw.desc, rw.gross, rw.net, ''].forEach((v, k) => { box(cx, y - h, C[k][1], h); para(cx + 3, y - 10, C[k][1] - 7, v, k === 1 ? 8 : 7.5, k === 1); cx += C[k][1]; }); y -= h; });
    if (sl.length) { const h = sl.length * 10 + 8; box(X, y - h, W, h); sl.forEach((s2, k) => txt(X + 98, y - 10 - k * 10, s2, 8, s2 === sums[sums.length - 1])); y -= h; }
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
    y = table(y, list);
    para(X, y - 7, W, t.star, 5.6, false, 2); y -= 16;
    if (n === N - 1) {
      const w5 = [140, 60, 120, 75, 140];
      let cx = X; [[t.f15, d.veh], [t.f16, ''], [t.f17, vehName], [t.f18, ''], [t.f19, '']].forEach(([a, b], k) => { cell(cx, y, w5[k], 28, a, b, { size: 7.5 }); cx += w5[k]; }); y -= 28;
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
  r.items.forEach(i => A(`UN ${i.e.un} ${i.name || nameOf(i.e)} · ${variant(i.e)} · ${qtyTxt(i)} · ${fmt(ptsOf(i))} p`));
  if (r.warn.length) { A(''); A('Varningar', { size: 13, bold: true }); r.warn.forEach(w => A(`• ${w.t} (${w.s})`)); }
  A(''); A(`Fordon: ${vehOf(S.veh).t}`, { size: 13, bold: true }); mk.txt.forEach(([t, s]) => A(`• ${t} (${s})`));
  A(''); A('Krav och åtgärder', { size: 13, bold: true }); reqGroups(r.req).forEach(x => { A(x.t, { size: 11, bold: true }); x.rows.forEach(q => A(`${q.n}. ${q.t} (${q.s})`)); });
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
// Uppgifter som saknas i godsdeklarationen. Visas i rött, men PDF kan sparas och fyllas i för hand.
const tankMix = r => isTank(S.veh) && new Set(r.items.map(i => i.e.un)).size > 1;
function dgMiss(r, lang = 'sv') {
  const m = [], d = store.get('dg', {}), it = docd(r.items).filter(i => i.e.how !== 'TOM' || vehOf(S.veh).kind === 'tank');
  if (!d.from) m.push(['Avsändarens namn och adress.', 'ADR-S 5.4.1.1.1 g']);
  if (!d.to) m.push(['Mottagarens namn och adress.', 'ADR-S 5.4.1.1.1 h']);
  const no = it.filter(i => nameOpts(i.e, lang) && !pickName(i, lang)), te = it.filter(i => i.e.tn && !i.tech), bu = it.filter(i => i.e.un === '1012' && !i.tech), pk = vehOf(S.veh).kind === 'tank' ? [] : it.filter(i => !i.pk || !i.pkd);
  if (no.length) m.push([`${unqOf(no)}: välj ett namn. Tabell A har flera, men bara det som passar bäst ska stå.`, 'ADR-S 3.1.2.2']);
  if (it.some(i => i.e.c === '1' && !i.e.cl)) m.push(['UN 0190: klassen (riskgrupp och samhanteringsgrupp). Skriv den för hand. Den står i den behöriga myndighetens godkännande.', 'ADR-S 5.4.1.1.1 c']);
  const tk = it.filter(i => tempC(i.e) && !(i.tc && i.te));
  if (tk.length) m.push([`${unqOf(tk)}: kontrolltemperatur och nödlägestemperatur.`, 'ADR-S 5.4.1.1.15, 7.1.7']);
  if (r.items.some(i => i.e.un === '1845' && !i.cool)) m.push(['UN 1845 (torris): välj om den är last eller kylmedel. Kylmedel ska ha texten "SOM KYLMEDEL".', 'ADR-S 5.5.3.7.1']);
  if (r.items.some(i => i.e.un === '3359' && !i.tech)) m.push(['UN 3359: datum och tid för gasbehandlingen, typ och mängd av medlet.', 'ADR-S 5.5.2.4.1']);
  const ba = it.filter(i => BAT[i.e.un] && !i.bat);
  if (ba.length) m.push([`${unqOf(ba)}: svara i Räkna om batteriet är skadat eller defekt.`, 'ADR-S 3.3 (376)']);
  if (it.some(i => i.e.un === '3316' && !i.fg)) m.push(['UN 3316: välj förpackningsgrupp i Räkna. Den strängaste i satsen gäller.', 'ADR-S 3.3 (251, 671)']);
  if (it.some(i => big363(i) && !(i.qty > 0))) m.push(['UN 3528–3530: mängden bränsle.', 'ADR-S 5.4.1.1.1 f']);
  if (it.some(i => isFw(i.e) && !/^[A-Z]{1,3}\/\S+/.test(i.fw || ''))) m.push(['Fyrverkerier: fyrverkeribeteckningen (XX/YYZZZZ), till exempel D/BAM1234.', 'ADR-S 5.4.1.2.1 g']);
  if (te.length) m.push([`${unqOf(te)}: skriv det tekniska namnet (ämnet som ger faran). Inte handelsnamn.`, 'ADR-S 3.1.2.8.1, särbestämmelse 274 och 318']);
  if (bu.length) m.push(['UN 1012: namnet på gasen, till exempel 1-buten eller blandning av butener.', 'ADR-S 5.4.1.2.2 e, 3.3 (398)']);
  m.push(...missX(it));
  if (pk.length) m.push([`${unqOf(pk)}: antal och typ av kollin.`, 'ADR-S 5.4.1.1.1 e']);
  it.forEach(i => { if (!stOf(i) && i.e.how !== 'TOM') m.push([`UN ${i.e.un}: välj kg eller liter i Räkna.`, 'ADR-S 1.1.3.6.3, 5.4.1.1.1 f']); });
  if (tankMix(r) && r.items.some(i => !i.fack)) m.push(['Skriv vilken tank eller vilket tankfack varje ämne är i. Krävs när skylten bara visar ett av ämnena.', 'ADR-S 5.4.1.1.13']);
  return m;
}
// Avfall (5.4.1.1.3.1), militärt gods förpackat före 1990 (1.6.1.3) och klass 1 förpackat 1990–1996 (1.6.1.4).
const dgTgl = i => (l => l.length ? `<div class="chips" style="margin-top:6px">${l.map(([k, n]) => `<button class="${i[k] ? 'on' : ''}" data-act="dgt" data-i="${i.idx}" data-k="${k}">${i[k] ? '☑' : '☐'} ${n}</button>`).join('')}</div>` : '')(i.e.how ? (tomTank(i) ? [['k43', 'Tankens kontroll har gått ut (4.3.2.4.4)']] : []) : [...(i.e.c !== '7' ? [['avf', 'Avfall']] : []), ...(kanUpp(i) ? [['upp', 'Mängden är uppskattad']] : []), ...utgK(i).map(([k, , t]) => [k, t]), ...(S.mode === 'MIL' && i.e.c === '1' ? [['old', 'Förpackat före 1990']] : []), ...(i.e.c === '1' ? [['o96', 'Förpackat 1990–1996'], ['p101', 'Förpackat enligt P101']] : []), ...(isP99(i.e) ? [['p99', 'Förpackningen är godkänd av myndigheten']] : []), ...(kanBrg(i) ? [['brg', isFlaska(i.e) ? 'I bärgningstryckkärl' : 'I bärgningsförpackning']] : []), ...(isKarl(i.e) ? [['k41', 'Kärlets kontroll har gått ut (4.1.6.10)']] : []), ...(isSR(i.e) ? [...(labelsOf(i.e).includes('1') ? [['el1', 'Myndigheten kräver inte etikett 1']] : []), ['gk', 'Kräver myndighetens godkännande'], ['prv', 'Prov']] : [])]);
// Språk utomlands och stuvningsintyg vid sjötransport (inte tank).
function dgNote() {
  const tank = vehOf(S.veh).kind === 'tank', mil = S.mode === 'MIL';
  return `<div class="muted" style="margin:6px 0">Utomlands: ta med både den svenska och den engelska.${tank ? '' : ' Ska lasten vidare med båt: fyll i stuvningsintyget (ruta 20) på utskriften och skriv under.'}</div>${src((mil ? `SäkI 13 kap 2 mom 37${tank ? '' : ', 38'}, ` : '') + 'ADR-S 5.4.1.4.1' + (tank ? '' : ', 5.4.2'))}`;
}
function dgSheet(lang = S.dgLang || 'sv') {
  S.dgLang = lang;
  const d = store.get('dg', {}), r = calc();
  const inp = (k, ph) => `<input type="text" data-act="dgf" data-k="${k}" placeholder="${ph}" value="${esc(d[k] || '')}">`;
  sheet(`<h2>Godsdeklaration</h2>${lokal('Uppgifterna sparas', 'dem')}${r.stop ? `<div class="card"><b class="no">${esc(r.stop)}</b><div>PDF kan inte sparas än.</div></div>` : ''}${seg('dglang', [['sv', 'Svenska'], ['en', 'English']], lang)}
  ${dgNote()}
  <div class="col">${inp('from', 'Avsändare: namn och adress')}${inp('to', 'Mottagare: namn och adress')}${inp('carrier', 'Transportör / förband (frivilligt)')}${inp('veh', 'Fordon / reg.nr (frivilligt)')}${inp('docnr', '2. Godsdeklarationsnummer (frivilligt)')}${inp('ref', '4. Referensnummer (frivilligt)')}${inp('load', '11. Lastningsplats')}${inp('dest', '12–13. Lossningsplats / bestämmelseort')}${inp('note', '9. Övrig hanteringsinformation (frivilligt)')}</div>
  <h2>Kollin</h2>${docd(r.items).map(i => `<div class="card"><b>UN ${esc(i.e.un)}</b> <span class="muted">${esc(i.name || nameOf(i.e))}</span><div class="row" style="margin-top:6px"><input type="number" inputmode="numeric" style="width:90px" data-act="dgpk" data-i="${i.idx}" placeholder="Antal" value="${i.pk || ''}"><input type="text" class="grow" data-act="dgpkd" data-i="${i.idx}" placeholder="Typ, t.ex. lådor (4G)" value="${esc(i.pkd || '')}"></div>${(o => o ? `<select data-act="dgnm" data-i="${i.idx}" aria-label="Officiellt namn"><option value="">Välj namn…</option>${o.map(n => `<option${n === pickName(i, lang) ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select>` : '')(nameOpts(i.e, lang))}${techOf(i.e) || MIXN[i.e.un] ? `<input type="text" data-act="dgtech" data-i="${i.idx}" maxlength="300" placeholder="${MIXN[i.e.un] ? `Tekniskt namn, t.ex. Blandning ${MIXN[i.e.un].split('|').pop()}` : i.e.tn ? 'Tekniskt namn, t.ex. innehåller xylen' : 'Namnet på gasen, t.ex. 1-buten'}" value="${esc(i.tech || '')}">` : ''}${isFw(i.e) ? `<input type="text" data-act="dgfw" data-i="${i.idx}" maxlength="40" placeholder="Fyrverkeribeteckning, t.ex. D/BAM1234" value="${esc(i.fw || '')}">` : ''}${dgFields(i)}${dgTgl(i)}${tempC(i.e) ? `<div class="row"><input type="text" class="grow" data-act="dgtc" data-i="${i.idx}" maxlength="8" placeholder="Kontrolltemp. °C" aria-label="Kontrolltemperatur °C" value="${esc(i.tc || '')}"><input type="text" class="grow" data-act="dgte" data-i="${i.idx}" maxlength="8" placeholder="Nödlägestemp. °C" aria-label="Nödlägestemperatur °C" value="${esc(i.te || '')}"></div>` : ''}${tankMix(r) ? `<input type="text" data-act="dgfack" data-i="${i.idx}" placeholder="Tank eller tankfack, t.ex. fack 1" value="${esc(i.fack || '')}">` : ''}</div>`).join('')}${r.items.filter(i => i.e.un === '1845').map(i => `<div class="card"><b>UN 1845</b> <span class="muted">torris</span><select data-act="dgcool" data-i="${i.idx}" aria-label="Torris: last eller kylmedel">${[['', 'Välj: last eller kylmedel…'], ['last', 'Torrisen är last'], ['kyl', 'Torrisen kyler annat gods (kylmedel)']].map(([v, n]) => `<option value="${v}"${(i.cool || '') === v ? ' selected' : ''}>${n}</option>`).join('')}</select></div>`).join('')}${r.items.filter(i => i.e.un === '3359').map(i => `<div class="card"><b>UN 3359</b><input type="text" data-act="dgtech" data-i="${i.idx}" maxlength="300" placeholder="Datum och tid för gasbehandling, medel och mängd" value="${esc(i.tech || '')}"></div>`).join('')}
  <h2>Underskrift</h2><div class="muted">Skriv under sist. Om du ändrar lasten eller uppgifterna tas underskriften bort. Avsändare (ruta 22) och förare (ruta 21).</div>${lokal('Underskriften sparas', 'den')}
  ${inp('signer', 'Den intygandes namn och funktion (ruta 22)')}
  ${['s22', 's21'].map(k => `<div class="row" style="margin-top:8px"><b class="grow">${k === 's22' ? 'Avsändare' : 'Förare'}</b><button class="small" data-act="sigclr" data-k="${k}">Rensa</button></div><canvas id="sig_${k}" width="600" height="200" class="sig"></canvas>`).join('')}
  <h2>Förhandsvisning</h2><div class="muted">Formulär enligt ADR-S 5.4.5 (UN/ECE, används i hela EU).</div><div id="dgprev" class="card" style="padding:6px;background:#fff"></div>
  ${(m => m.length ? `<div class="card bad"><b class="no">Uppgifter saknas</b>${m.map(([t, s]) => `<div>• ${esc(t)}</div>${src(s)}`).join('')}</div>` : '')(dgMiss(r, lang))}
  ${stepNav(['close', 'Sammanfattning'], null)}<button class="big" data-act="dgpdf" ${r.stop ? 'disabled' : ''}>Ladda ner PDF (${lang === 'en' ? 'English' : 'svenska'})</button>${PDFTXT}${src('ADR-S 5.4.1.1.1, 5.4.1.2.1, 5.4.2.2, 5.4.5')}`);
  dgPreview(); sigPad('sig_s22', 's22'); sigPad('sig_s21', 's21');
}

async function updateApp() {
  if (!navigator.onLine) { toast('Ingen internet. Försök igen senare.'); return; }
  toast('Uppdaterar…');
  // Hämta först alla filer från nätet och jämför med filer.json. Offline-kopian ändras bara om allt stämmer. Den tas aldrig bort här.
  const ab = new AbortController(), tm = setTimeout(() => ab.abort(), 60000);
  // ?u= gör att service worker inte svarar med sin sparade kopia (se sw.js).
  const get = async f => { const r = await fetch(f + '?u=' + Date.now(), { cache: 'reload', signal: ab.signal }); if (!r.ok) throw new Error(f); return r; };
  let wait = false;
  try {
    const { files } = await (await get('filer.json')).json();
    const rs = await Promise.all(Object.entries(files).map(async ([f, h]) => {
      const r = await get(f), buf = await r.arrayBuffer();
      const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(x => x.toString(16).padStart(2, '0')).join('');
      if (sha !== h) { wait = true; throw new Error(f); }
      return [f, new Response(buf, { headers: { 'content-type': r.headers.get('content-type') || '' } })];
    }));
    for (const k of await caches.keys()) {
      const c = await caches.open(k);
      for (const [f, r] of rs) { if (f !== 'sw.js') await c.put(f, r.clone()); if (f === 'index.html') await c.put('./', r.clone()); }
    }
  } catch (e) {
    clearTimeout(tm); ab.abort();
    toast(wait ? 'Uppdateringen är inte klar på webben. Försök igen om 10 minuter.' : 'Uppdateringen gick inte att hämta. Appen är kvar som den är. Försök igen senare.');
    return;
  }
  clearTimeout(tm);
  try { const r = await navigator.serviceWorker?.getRegistration?.(); if (r) await r.update(); } catch (e) {}
  location.replace(location.pathname + '?v=' + Date.now());
}
// ---------- Popup ----------
// Bakåtknappen i webbläsaren stänger rutan. En öppen ruta har en egen rad i webbläsarens historik. Android-appen har en egen bakåtknapp (fmBack).
let histBusy = false;
const histOn = () => !!(window.history && window.history.pushState && !window.FmAndroid);
function histSync() {
  if (!histOn() || histBusy) return;
  const open = !$('#sheet').hidden, g = !!(history.state && history.state.ruta);
  if (open && !g) history.pushState({ ruta: 1 }, ''); else if (!open && g) { histBusy = true; history.back(); }
}
window.addEventListener?.('popstate', () => {
  if (histBusy) histBusy = false; else if (!$('#sheet').hidden && !(history.state && history.state.ruta)) closeSheet();
  histSync();
});
function sheet(html, foot = `<button class="big" data-act="close">Stäng</button>`) {
  const ny = $('#sheet').hidden;
  $('#sheet-body').innerHTML = html + foot; $('#sheet').hidden = false;
  if (ny) $('.sheet-box').scrollTop = 0; // Ny ruta börjar överst. En öppen ruta som ritas om stannar kvar, annars hoppar godsdeklarationen.
  histSync();
}
function closeSheet() { $('#sheet').hidden = true; if (histOn()) setTimeout(histSync, 0); chkOld(); } // godsdeklarationen kan ha ändrat antal kollin
function tplSheet() {
  const list = store.get('tpl', []).sort((a, b) => a.name.localeCompare(b.name, 'sv'));
  sheet(`<h2>Mallar</h2>${lokal('Mallarna sparas', 'dem')}<div class="row"><input type="text" id="tplname" class="grow" placeholder="Namn på mall" value="${esc(S.tpl || '')}"><button data-act="tplsave">Spara</button></div>
  <h2>Sparade (A–Ö)</h2><div class="muted">Tryck på namnet: byt last. Tryck +: lägg till i lasten.</div>${list.map(t => `<div class="row"><button class="hit grow" data-act="tplload" data-n="${esc(t.name)}"><b>${esc(t.name)}</b><br><span class="muted">${t.items.length} artiklar</span></button><button class="small" data-act="tpladd" data-n="${esc(t.name)}" aria-label="Lägg till i lasten">+</button><button class="small" data-act="tpldel" data-n="${esc(t.name)}" aria-label="Ta bort mallen">✕</button></div>`).join('') || '<div class="muted">Inga mallar.</div>'}`);
}
function explainSheet() {
  const r = calc();
  sheet(`<h2>Din last förklarad</h2><div class="card"><b>Nivå: ${esc(r.name)}</b><div>${esc(r.reason)}</div>${src(r.src)}</div>`
    + r.items.map(i => `<div class="card"><b>${esc(i.name || nameOf(i.e))} (UN ${esc(i.e.un)})</b><div>${esc(variant(i.e))}. Transportkategori ${catOf(i.e) >= 0 ? catOf(i.e) : '–'}: ${fmt(i.qty)} × ${facOf(i.e)} = ${fmt(ptsOf(i))}. Etiketter: ${esc(labelsOf(i.e).map(l => `${l} (${labelMeaning(l)})`).join(', '))}</div>${src('ADR-S tabell A, SäkI 13 kap 2 mom 71')}</div>`).join('')
    + `<div class="card"><b>Så räknas värdet</b><div>Kategori 1 × 50${x20() ? ` (× 20 för UN ${X20.join(', ')} till och med ${X20_TO})` : ''}, kategori 2 × 3, kategori 3 × 1, kategori 4 × 0. Summan får vara högst 1000 för värdeberäknad mängd.</div>${src(`SäkI 13 kap 2 mom 71, ADR-S 1.1.3.6.4${x20() ? ', 1.6.1.61' : ''}`)}</div>`);
}

// ---------- Händelser ----------
// Antal st visas bara när mängden går jämnt upp.
function setPcs(i) { if (i.kgpc) { const n = clean(i.qty / i.kgpc); i.pcs = Number.isInteger(n) ? n : 0; } }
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
// Senast borttagna vara. after = lasten efter borttagningen: bockarna kommer bara tillbaka om lasten sedan inte har ändrats.
let UNDO = null;
const noUndo = () => { UNDO = null; document.querySelectorAll('.toast').forEach(x => x.remove()); };
function delItem(i) {
  const item = S.items[i]; if (!item) return;
  const chk = chkGet(); S.items.splice(i, 1); UNDO = { item, i, chk, key: sigSnap() };
  save(); render(); toast(`${item.name || (byId(item.id) ? nameOf(byId(item.id)) : 'Varan')} är borttagen.`, true);
}
const sigSnap = () => JSON.stringify([S.items, S.veh, S.mode, S.level, S.heavy]);
function undoDel() {
  const u = UNDO; noUndo(); if (!u) return;
  const same = sigSnap() === u.key;
  S.items.splice(Math.min(u.i, S.items.length), 0, u.item);
  if (same) store.set('chk', { ...u.chk, ...chkGet() });
  save(); render(); toast('Varan är tillbaka i lasten');
}
function toast(t, undo) { document.querySelectorAll('.toast').forEach(x => x.remove()); const d = document.createElement('div'); d.className = 'toast'; d.setAttribute?.('role', 'status'); d.textContent = t; if (undo) d.innerHTML = `<span>${esc(t)}</span><button data-act="undo">Ångra</button>`; document.body.appendChild(d); setTimeout(() => d.remove(), undo ? 8000 : 3500); }

document.addEventListener('click', ev => {
  const b = ev.target.closest('[data-act],[data-tab]');
  if (!b) { if (ev.target.id === 'sheet') closeSheet(); return; }
  if (b.dataset.tab) { closeSheet(); S.tab = +b.dataset.tab; save(); render(); window.scrollTo(0, 0); return; }
  const a = b.dataset.act, i = +b.dataset.i;
  const it = S.items[i];
  switch (a) {
    case 'q': S.q = b.dataset.q; render(); break;
    case 'msk': mskSheet(); break;
    case 'nod': { const n = NOD[+b.dataset.i]; sheet(`<h2>${n[0]} ${n[1]}</h2>` + n[2].map(([t, x, k]) => `<div class="para"><b>${esc(t)}</b>${esc(x)}${src(k)}</div>`).join('')); break; }
    case 'add': recent('a|' + b.dataset.id); addItem(b.dataset.id); break;
    case 'fav': { const k = b.dataset.k, l = keyList('fav'), on = l.includes(k); store.set('fav', on ? l.filter(x => x !== k) : [...l, k]); $('#addres').innerHTML = addResults(); toast(on ? 'Borttagen från favoriter' : 'Sparad som favorit'); break; }
    case 'addown': { const o = own()[i], m = adrFor(o); if (!m.rows.length) { toast('UN ' + o.un + ' finns inte i tabell A'); break; } recent(ownKey(o)); if (m.sure) addOwn(o, m.sure.id, m.cl); else pickSheet(i, o, m); break; }
    case 'pick': { const o = own()[i]; closeSheet(); addOwn(o, b.dataset.id); break; }
    case 'mode': S.mode = b.dataset.v; if (S.mode === 'CIV' && S.level === 'SPECIAL') S.level = 'VALUE'; save(); render(); break;
    case 'level': S.level = b.dataset.v; closeSheet(); save(); render(); break;
    case 'lvlnext': { const L = S.mode === 'MIL' ? ['SPECIAL', 'VALUE', 'FULL'] : ['VALUE', 'FULL']; S.level = L[(L.indexOf(calc().level) + 1) % L.length]; save(); render(); break; }
    case 'lvlsheet': sheet(`<h2>Välj nivå</h2><div class="muted">Appen byter aldrig nivå själv.</div>` + (S.mode === 'MIL' ? [['SPECIAL', 'Speciell tillämpning', 'Särskilda regler A/B/C. SäkI 13.'], ['VALUE', 'Värdeberäknad mängd', 'Högst 1000 poäng. Lättnader. SäkI 13 kap 1 mom 44.'], ['FULL', 'ADR fullt ut', 'Alla ADR-krav. Ingen poänggräns.']] : [['VALUE', '1.1.3.6 (undantag)', 'Högst 1000 poäng. Lättnader. ADR-S 1.1.3.6.'], ['FULL', 'ADR fullt ut', 'Alla ADR-krav. Ingen poänggräns.']]).map(([v, t, x]) => `<button class="big menu-it lv ${v === S.level ? 'on' : ''}" data-act="level" data-v="${v}"><b>${v === S.level ? '● ' : '○ '}${t}</b><small>${x}</small></button>`).join('')); break;
    case 'tgltank': if (isTank(S.veh)) { S.veh = 'truck'; save(); render(); } else sheet(`<h2>Välj tank</h2>${vehButtons(calc(), VEH.filter(x => isTank(x[0])))}${src('SäkI 13 sid 126, ADR-S 7.4.1')}`); break;
    case 'unit': it.st = b.dataset.v; save(); render(); break;
    case 'how': { const f = k => k === 'LQ' || k === 'EQ', v = b.dataset.v; if (v !== (it.how || '') && (f(v) || f(it.how))) { it.qty = 0; it.pcs = 0; } if (v) it.how = v; else delete it.how; save(); render(); break; }
    case 'dgt': { const k = b.dataset.k; if (it[k]) delete it[k]; else it[k] = 1; if (k === 'old') delete it.o96; if (k === 'o96') delete it.old; if (k === 'k42') delete it.k67; if (k === 'k67') delete it.k42; save(); dgSheet(); break; }
    case 'opt': { const o = optOf(byId(it.id)); if (o) it[o[0]] = b.dataset.v; save(); render(); break; }
    case 'env': it.env = !isEnv(it); save(); render(); break;
    case 'tglheavy': S.heavy = !S.heavy; save(); render(); break;
    case 'veh': S.veh = b.dataset.v; closeSheet(); save(); render(); break;
    case 'del': delItem(i); break;
    case 'undo': undoDel(); break;
    case 'qty': it.qty = clean(Math.max(0, it.qty + +b.dataset.d)); setPcs(it); save(); render(); break;
    case 'pcs': it.pcs = Math.max(0, (it.pcs || 0) + +b.dataset.d); it.qty = clean(it.pcs * it.kgpc); save(); render(); break;
    case 'clear': sheet(`<h2>Är du säker?</h2><p>${S.items.length === 1 ? 'Artikeln' : `Alla ${S.items.length} artiklar`} i lasten tas bort. Det går inte att ångra. Sparade mallar finns kvar.</p><div class="row"><button class="grow" data-act="close">Nej</button><button class="grow" data-act="clearyes">Ja</button></div>`, ''); break;
    case 'clearyes': S.items = []; S.tpl = null; closeSheet(); save(); render(); noUndo(); toast('Lasten är tömd'); break;
    case 'clearown': if (confirm('Ta bort egen lista från telefonen?')) { store.set('own', []); ['fav', 'sen'].forEach(k => store.set(k, keyHits(keyList(k)).map(x => x[0]))); render(); } break;
    case 'tpl': tplSheet(); break;
    case 'tplsave': { const n = $('#tplname').value.trim(); if (!n) break; const old = store.get('tpl', []), l = old.filter(t => t.name !== n); if (l.length < old.length && n !== S.tpl && !confirm(`Mallen "${n}" finns redan.\n\nVill du skriva över den?`)) break; l.push({ name: n, items: S.items }); store.set('tpl', l); S.tpl = n; closeSheet(); toast('Mall sparad'); render(); break; }
    case 'tpladd': { const t = store.get('tpl', []).find(t => t.name === b.dataset.n); if (t) { S.items = S.items.concat(JSON.parse(JSON.stringify(t.items))); save(); toast(`${t.name} lagd till lasten`); } closeSheet(); render(); break; }
    case 'tplload': { const t = store.get('tpl', []).find(t => t.name === b.dataset.n); if (t && S.items.length && !confirm(`Ladda mallen "${t.name}"?\n\nDin nuvarande last (${S.items.length} artiklar) tas bort.\n\nTryck + i stället för att lägga till mallen.`)) break; if (t) { S.items = JSON.parse(JSON.stringify(t.items)); S.tpl = t.name; store.set('chk', {}); noUndo(); save(); } closeSheet(); render(); break; }
    case 'tpldel': if (confirm('Ta bort mall?')) { store.set('tpl', store.get('tpl', []).filter(t => t.name !== b.dataset.n)); tplSheet(); } break;
    case 'explain': explainSheet(); break;
    case 'hist': histSheet(); break;
    case 'close': closeSheet(); break;
    case 'menu': menuSheet(); break;
    case 'go2': case 'go3': closeSheet(); S.tab = b.dataset.act === 'go2' ? 1 : 2; save(); render(); window.scrollTo(0, 0); break;
    case 'upd': if (confirm('Uppdatera till senaste versionen?\n\nKräver internet.\n\nMallar, last och egen lista finns kvar.')) updateApp(); break;
    case 'dg': dgSheet(); break;
    case 'dglang': dgSheet(b.dataset.v); break;
    case 'sigclr': { const a = store.get('dgsig', {}); delete a[b.dataset.k]; store.set('dgsig', a); sigPad('sig_' + b.dataset.k, b.dataset.k); dgPreview(); break; }
    case 'dghall': if (it.hall === '-') delete it.hall; else it.hall = '-'; save(); dgSheet(); break;
    case 'dgpdf': dgPdf(S.dgLang || 'sv'); break;
    case 'print': sumPdf(); break;
    case 'goto': { const g = b.dataset.g, d = [...document.querySelectorAll('details.req')].find(x => x.dataset.g === g); S.grp.add(g); if (d) { d.open = true; d.scrollIntoView({ block: 'start' }); } break; }
    case 'chkask': sheet('<h2>Är du säker?</h2><p>Alla bockar i alla checklistor tas bort. Lasten ändras inte.</p><div class="row"><button class="grow" data-act="chkno">Nej</button><button class="grow" data-act="chkclr">Ja</button></div>', ''); break;
    case 'chkno': closeSheet(); break;
    case 'chkclr': store.set('chk', {}); closeSheet(); render(); toast('Alla bockar är borttagna'); break;
    case 'wipe': if (confirm('Radera alla dina uppgifter i den här telefonen eller datorn?\n\nLast, mallar, egen lista, favoriter, senast använda varor, godsdeklaration, underskrift, bockar och val tas bort. Det går inte att ångra.\n\nAppen fungerar som förut, också utan internet.')) { store.wipe(); noUndo(); Object.assign(S, start(), { dgLang: undefined }); $('#sheet-body').innerHTML = ''; document.body.classList.remove('light'); render(); window.scrollTo(0, 0); toast('Alla uppgifter är raderade'); } break;
    case 'light': document.body.classList.toggle('light'); store.set('light', document.body.classList.contains('light')); break;
  }
});
// Kom ihåg vilka rullgardiner som är öppna när sidan ritas om.
document.addEventListener('toggle', ev => {
  const g = ev.target.dataset && ev.target.dataset.g; if (!g) return;
  S.grp[ev.target.open ? 'add' : 'delete'](g);
}, true);
document.addEventListener('change', ev => {
  const t = ev.target, a = t.dataset.act, i = +t.dataset.i;
  if (a === 'chk') { // ändra bara rubriken, så att sidan inte hoppar
    const c = chkGet(); if (t.checked) c[t.dataset.k] = Date.now(); else delete c[t.dataset.k]; store.set('chk', c);
    const r = calc(), d = t.closest('details'), st = chkState(r, d.dataset.g); $('#left').innerHTML = leftBox(r); d.classList.toggle('done', st.done); d.classList.toggle('todo', !st.done); d.querySelector('summary .muted').textContent = st.txt;
  }
  else if (a === 'setqty') { S.items[i].qty = Math.max(0, num(t.value)); setPcs(S.items[i]); save(); render(); }
  else if (a === 'setpcs') { const x = S.items[i]; x.pcs = Math.max(0, num(t.value)); x.qty = clean(x.pcs * x.kgpc); save(); render(); }
  else if (a === 'dgf') { const d = store.get('dg', {}); d[t.dataset.k] = t.value.trim(); store.set('dg', d); dgSheet(); }
  else if (a === 'dgpk') { S.items[i].pk = Math.max(0, num(t.value)); save(); dgSheet(); }
  else if (a === 'dgnm') { S.items[i].nm = { ...S.items[i].nm, [S.dgLang || 'sv']: t.value }; save(); dgSheet(); }
  else if (a === 'dgtc' || a === 'dgte') { S.items[i][a.slice(2)] = t.value.trim().replace(/\s*°?\s*C$/i, ''); save(); dgSheet(); }
  else if (a === 'dgcool') { S.items[i].cool = t.value; save(); dgSheet(); }
  else if (a === 'dgtech') { S.items[i].tech = t.value.trim(); save(); dgSheet(); }
  else if (a === 'dgfw') { S.items[i].fw = t.value.trim(); save(); dgSheet(); }
  else if (a === 'dgx') { const k = t.dataset.k, v = t.value.trim(); if (v) S.items[i][k] = v; else delete S.items[i][k]; save(); dgSheet(); }
  else if (a === 'dgfack') { S.items[i].fack = t.value.trim(); save(); dgSheet(); }
  else if (a === 'dgpkd') { S.items[i].pkd = t.value.trim(); save(); dgSheet(); }
  else if (t.id === 'csv' && t.files[0]) importCsv(t.files[0]);
});
document.addEventListener('input', ev => {
  if (ev.target.id === 'q') { S.q = ev.target.value; const pos = ev.target.selectionStart; render(); const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos); }
  if (ev.target.id === 'addq') { S.addQ = ev.target.value; $('#addres').innerHTML = addResults(); }
});

// ---------- Dator: tangentbord och mus ----------
// Sidan ritas om när ett fält ändras. Då försvinner fältet som Tabb skulle gå till. Hitta samma fält i den nya sidan.
const focKey = x => x.tagName + x.id + JSON.stringify({ ...x.dataset });
const focList = () => [...($('#sheet').hidden ? document : $('#sheet')).querySelectorAll('a[href],button,input,select,summary')].filter(x => !x.disabled && x.getClientRects().length);
let kbd = false; // sant när användaren går med Tabb
document.addEventListener('pointerdown', () => { kbd = false; }, true);
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && !$('#sheet').hidden) { ev.preventDefault(); document.activeElement?.blur(); closeSheet(); return; } // blur: det som är skrivet sparas först
  if (ev.key !== 'Tab') return;
  kbd = true;
  const a = document.activeElement; if (!a || !/^(number|text)$/.test(a.type || '')) return;
  const l = focList(), n = l[l.indexOf(a) + (ev.shiftKey ? -1 : 1)]; if (!n) return;
  const k = focKey(n), same = l.filter(x => focKey(x) === k).indexOf(n);
  a.blur(); // sparar fältet och ritar kanske om sidan
  if (a.isConnected) { a.focus(); return; }
  const m = focList().filter(x => focKey(x) === k)[same]; if (m) { ev.preventDefault(); m.focus(); if (m.select && m.type !== 'checkbox') m.select(); }
});
// Enter eller mellanslag på en knapp ritar om sidan: håll kvar fokus på samma knapp.
document.addEventListener('click', () => {
  const a = document.activeElement; if (!kbd || !a || a === document.body) return;
  const k = focKey(a);
  setTimeout(() => { if (!a.isConnected && document.activeElement === document.body) focList().find(x => focKey(x) === k)?.focus(); });
}, true);
// Mushjulet ändrar annars talet i ett fält som är valt.
document.addEventListener('wheel', () => { const a = document.activeElement; if (a && a.type === 'number') a.blur(); }, { passive: true });

// CSV med ; eller tabb. Text inom citattecken får innehålla ; och "" (Excel).
function csvRows(text) {
  const rows = []; let row = [], c = '', q = false;
  for (let k = 0; k < text.length; k++) {
    const ch = text[k];
    if (q) { if (ch === '"') { if (text[k + 1] === '"') { c += '"'; k++; } else q = false; } else c += ch; }
    else if (ch === '"' && !c.trim()) { q = true; c = ''; }
    else if (ch === ';' || ch === '\t') { row.push(c.trim()); c = ''; }
    else if (ch === '\n') { row.push(c.trim()); rows.push(row); row = []; c = ''; }
    else if (ch !== '\r') c += ch;
  }
  if (c || row.length) { row.push(c.trim()); rows.push(row); }
  return rows;
}
// Vikt i kg. Tillåtet: "1 200,5", "1.200,5", "0.5", "5 kg", "5 g". Allt annat ger null (okänd vikt).
function csvKg(s) {
  const m = String(s).toLowerCase().replace(/[\s\u00a0\u202f']/g, '').match(/^(\d[\d.,]*)(kg|g)?$/); if (!m) return null;
  let n = m[1];
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(n)) return null; // 1.500 kan vara 1,5 eller 1500
  if (n.includes(',') && n.includes('.')) n = n.lastIndexOf(',') > n.lastIndexOf('.') ? n.replace(/\./g, '').replace(',', '.') : n.replace(/,/g, '');
  else n = n.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(n)) return null;
  return clean(m[2] === 'g' ? Number(n) / 1000 : Number(n));
}
function parseCsv(text, bad = []) {
  const out = [];
  csvRows(text.replace(/^\uFEFF/, '')).forEach((c, n) => {
    if (!c.some(Boolean) || /^fbet$/i.test(c[0]) || /^sep=/i.test(c[0])) return;
    const say = t => bad.push(`Rad ${n + 1}${c[1] ? ' (' + c[1] + ')' : ''}: ${t}`);
    if (c.length < 4) { say('för få kolumner. Hoppas över.'); return; }
    const u = c[2].match(/^(?:UN)?\s*(\d{1,4})$/i), un = u && u[1].padStart(4, '0');
    if (!un || (DB && !DB.rows.some(e => e.un === un))) { say(`UN-nummer "${c[2]}" finns inte i tabell A. Hoppas över.`); return; }
    const kg = c[4] ? csvKg(c[4]) : 0;
    if (kg === null) say(/^\d{1,3}\.\d{3}$/.test(c[4].trim()) ? `vikten "${c[4]}" kan vara tusental eller decimal. Vikt saknas. Skriv mängden själv.` : `vikten "${c[4]}" går inte att läsa. Vikt saknas.`);
    else if (/^[1-9]\d{0,2},\d{3}$/.test(c[4].trim())) say(`vikten "${c[4]}" läses som ${fmt(kg)} kg. Kontrollera att det inte är tusental.`);
    out.push({ fbet: c[0], fben: c[1], un, cl: c[3], kg: kg || 0 });
  });
  return out;
}
// Svensk Excel sparar ofta CSV i Windows-1252.
function csvText(buf) { try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('windows-1252').decode(buf); } }
async function importCsv(file) {
  const bad = [], out = parseCsv(csvText(await file.arrayBuffer()), bad);
  if (out.length) { store.set('own', out); render(); }
  const noKg = out.filter(a => !a.kg).length;
  sheet(`<h2>Import</h2><div class="card"><b class="${out.length ? '' : 'no'}">${out.length ? `${out.length} artiklar importerade.` : 'Inget importerat. Din gamla lista finns kvar.'}</b>${noKg ? `<div>${noKg} artiklar saknar vikt. Du skriver mängden i Räkna.</div>` : ''}<div>Kontrollera vikterna mot kollit. För vätskor räknas talet som liter, inte kg.</div></div>`
    + (bad.length ? `<div class="card"><b class="no">${bad.length} rader att kontrollera</b>${bad.slice(0, 50).map(t => `<div>• ${esc(t)}</div>`).join('')}${bad.length > 50 ? `<div>… och ${bad.length - 50} till.</div>` : ''}</div>` : ''));
}

const TABN = ['Start', 'Räkna', 'Sammanfattning'];
const TABI = ['<path d="M3 11l9-8 9 8M5 9v12h5v-6h4v6h5V9"/>', '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 12h2M14 12h2M8 16h2M14 16h2"/>', '<rect x="2" y="7" width="13" height="10"/><path d="M15 10h4l3 3v4h-7z"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/>'];
function navBar() {
  const t = S.tab, hasLoad = S.items.length > 0, TABN = ['Start', 'Räkna', 'Samman&shy;fattning'];
  const back = t > 0 ? `<button data-tab="${t - 1}">‹ Bakåt<small>${TABN[t - 1]}</small></button>` : '<button disabled>‹ Bakåt<small>&nbsp;</small></button>';
  const next = t < 2 ? `<button data-tab="${t + 1}">Nästa ›<small>${TABN[t + 1]}</small></button>` : `<button data-act="dg" ${hasLoad ? '' : 'disabled'}>Nästa ›<small>Gods&shy;deklaration</small></button>`;
  return back + `<button class="menu" data-act="menu" aria-label="Meny"><svg viewBox="0 0 24 24">${TABI[t]}</svg><small>${TABN[t]}</small></button>` + next + sideNav();
}
// Dator: menyn till vänster. style.css visar den i stället för raden längst ned.
function sideNav() {
  return `<div class="side"><b>FM-ADR</b>${TABN.map((n, i) => `<button class="menu-it${i === S.tab ? ' on' : ''}" data-tab="${i}"${i === S.tab ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24">${TABI[i]}</svg>${n}</button>`).join('')}<button class="menu-it" data-act="dg"${S.items.length ? '' : ' disabled'}><svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM9 11h7M9 15h7"/></svg>Godsdeklaration</button></div>`;
}
function menuSheet() {
  sheet(`<h2>Gå till</h2>${TABN.map((n, i) => `<button class="big menu-it ${i === S.tab ? 'on' : ''}" data-tab="${i}"><svg viewBox="0 0 24 24">${TABI[i]}</svg> ${n}</button>`).join('')}<button class="big menu-it" data-act="dg" ${S.items.length ? '' : 'disabled'}>📄 Godsdeklaration</button>`);
}
function render() {
  $('#tabs').innerHTML = navBar();
  $('#view').innerHTML = (DB.app !== VERSION ? `<div class="card bad"><b class="no">Använd inte appen nu.</b> Appen (${esc(VERSION)}) och regeldata (${esc(DB.app || 'gammal')}) har olika version. Vänta 10 minuter och tryck på Uppdatera.<button class="big" data-act="upd">Uppdatera appen</button></div>` : '') + [viewSearch, viewRakna, viewSummary][S.tab]();
}

// Appen öppnas igen efter en stund: gamla bockar ska inte visa grönt.
// Också när sidan är öppen: rita om när en bock som syns har blivit för gammal.
function chkOld() { const c = chkGet(); if (DB && S.tab === 2 && $('#sheet').hidden && [...document.querySelectorAll('.chklist input:checked')].some(x => !c[x.dataset.k])) render(); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) chkOld(); });
window.setInterval?.(chkOld, 30000);
// Raderat i en annan flik: ladda om, så att den här fliken inte sparar de gamla uppgifterna igen.
window.addEventListener?.('storage', e => { if (e.key?.startsWith('fmadr.') && e.newValue === null) location.reload(); });

(async function init() {
  if (store.get('light', false)) document.body.classList.add('light');
  const [a, i] = await Promise.all([fetch('data/adr.json').then(r => r.json()), fetch('data/info.json').then(r => r.json())]);
  AMKAT = parseCsv(await fetch('data/amkat.csv').then(r => r.ok ? r.text() : '').catch(() => ''));
  DB = a; DB.byId = new Map(a.rows.map(r => [r.id, r])); INFO = i;
  DB.en = await fetch('data/en_names.json').then(r => r.ok ? r.json() : null).catch(() => null);
  if (histOn()) history.scrollRestoration = 'manual'; // annars hoppar sidan när rutan stängs
  render();
  histSync(); // sidan laddades om med en öppen ruta
  loadApk();
  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !window._rl) { window._rl = 1; location.reload(); } });
  }
})();
