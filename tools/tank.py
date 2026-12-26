"""Skriver tanktillstånd (tk), enhet (st), övervakning (ov) och tekniskt namn (tn) i data/adr.json från MCF:s Excel "Tabell A och B i del 3" (ADR-S 2027).
tk innehåller A = tankkod i kolumn 12 (tankbil och tankcontainer), U = UN-tankinstruktion i kolumn 10 (bara UN-tank),
I = förpackningsinstruktion för IBC i kolumn 8. TU17 och TU40 (kolumn 13) tillåter bara batterifordon och MEG-container: då inget A. Saknas A och U får ämnet inte transporteras i tank (ADR-S 7.4.1). (M) ensamt i kolumn 10 är bara MEG-container, BK är bulk.
st är enheten i ADR-S 1.1.3.6.3: L = liter (vätska), S = kg netto (fast ämne, kondenserad, kyld eller löst gas), A = kg (föremål utan förpackning),
G = kärlets vattenvolym i liter (komprimerad eller adsorberad gas, kemikalie under tryck). Saknas st får användaren välja kg eller liter.
ov är S-koden för övervakning (S14–S24, kolumn 19, ADR-S 8.5). sk är S2, S4, S8, S9 och S10 i samma kolumn. tn = 1: tekniskt namn krävs (särbestämmelse 274 eller 318, kolumn 6, ADR-S 3.1.2.8).
lq = högsta mängd per innerförpackning för begränsad mängd (kolumn 7a, ADR-S 3.4). eq = kod för reducerad mängd (kolumn 7b, ADR-S 3.5.1.2). Saknas fältet är det inte tillåtet.
v = V-koder (V nedan, kolumn 16, ADR-S 7.2.4). cv = CV-koder (CV nedan, kolumn 18, ADR-S 7.5.11). CV3, CV4, CV20, CV33 och CV38 är inte med: de tre första och CV33 följer av klassen, CV38 gäller bara bulk.
bk = 1: får köras i bulk (BK i kolumn 10 eller VC i kolumn 17, ADR-S 7.3). vt = fordon för tank i kolumn 14: FL, AT eller EX/III (ADR-S 7.4.2).
pi = regler för förpackning och IBC som föraren eller lastaren behöver (PI nedan, kolumn 8 och 9a, ADR-S 4.1.4). P410 är bara med för förpackningsgrupp II där säckar är tillåtna (fotnot c).
tu = TU-koder för ADR-tank (TU nedan, kolumn 13, ADR-S 4.3.5), bara när tk har A. TU9 och TU43 är undantag och är inte med. TU17 och TU40: se tk.
sp = särbestämmelser i kolumn 6 om tillstånd från myndighet, lastning och stabilisering, och 354 = giftigt vid inandning (SP nedan, ADR-S 3.3). x = bokstaven i särbestämmelse 640X (kolumn 6).
Kör: python3 tools/tank.py tabell.xlsx data/adr.json   (kräver openpyxl)"""
import json, re, sys
import openpyxl

norm = lambda s: re.sub(r'[\s–-]', '', str(s or '')).lower()

# Vätska eller fast ämne: förpackningsinstruktion i kolumn 8 (4.1.4), annars namnet.
P_L = set('P001 LP01 IBC01 IBC02 IBC03 P010 P300 P303 P400 P401 P402 P501 P502 P601 P602 P802 P804'.split())
P_S = set('P002 LP02 IBC04 IBC05 IBC06 IBC07 IBC08 P403 P404 P406 P409 P411 P503'.split())
P_A = set('P003 P004 P407 P408 P500 P600 P801 P803 P902 P903 P905 P912'.split())
UN_L = set('1051 1052 1600 1745 1746 2015 2215 2249 2304 2312 2426 2447 2448 2495 2576 2809 3176 3250 3256 3257'.split())
UN_S = set('1378 2071 3241 2588 2803 3243 3258 3507'.split())
UN_A = set('3165 3166 3171'.split())
UN_FRI = set('1614 3291 3315 3269 3316 3363 3527 3528 3529 3530'.split())  # både och, eller mängden i en maskin: användaren väljer


def enhet(r):
    un, c, cl, namn = str(r[0]).strip(), str(r[2]).strip(), str(r[3] or ''), str(r[1])
    if c == '1' or c == '7' or un in UN_FRI or (c == '6.2'):
        return ''
    if c == '2':
        return {'1': 'G', '8': 'G', '9': 'G', '2': 'S', '3': 'S', '4': 'S', '5': 'A', '6': 'A'}.get(cl[0], '')
    if un == '1381': return 'S' if 'TORR' in namn else ''
    p = set(re.findall(r'(?:LP|IBC|P)\d+', str(r[9] or '')))
    if un in UN_L: return 'L'
    if un in UN_S: return 'S'
    if un in UN_A or p & P_A: return 'A'
    flyt, fast = re.search(r'FLYTANDE|VÄTSKA', namn, re.I), re.search(r'\bFAST[A]?\b', namn, re.I)
    if un in ('3375', '3343', '3357') or p & {'P520', 'P099'}: return 'L' if flyt else 'S' if fast or 'PENTAERYTRIT' in namn else ''
    lq, so = bool(p & P_L), bool(p & P_S)
    return 'L' if lq and not so else 'S' if so and not lq else ''


def overv(r):
    m = re.search(r'\bS(1[4-9]|2[0-4])\b', str(r[21] or ''))
    return int(m.group(1)) if m else 0


def skoder(r):
    return [n for n in map(int, re.findall(r'\bS(\d+)\b', str(r[21] or ''))) if n in (2, 4, 8, 9, 10)]


def tekn(r):
    return 1 if re.search(r'\b(274|318)\b', str(r[6] or '')) else 0


V = (1, 2, 3, 5, 10, 11, 12, 13, 14, 15)
CV = (1, 2, 9, 10, 11, 12, 13, 14, 15, 21, 22, 23, 24, 25, 26, 27, 28, 29, 34, 35, 36, 37)
TU = (1, 2, 3, 4, 6, 7, 8, 11, 12, 13, 14, 15, 16, 18, 19, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 39, 41, 42)
PI = ('BB2', 'BB4', 'B7', 'B8', 'B15', 'PP81', 'PP37', 'PP38', 'P099', 'IBC99', 'P801')
SP = (16, 178, 239, 250, 266, 267, 272, 278, 288, 300, 311, 314, 354, 356, 364, 386, 645)


def sarb(r):
    return [n for n in map(int, re.findall(r'\b(\d{2,3})\b', str(r[6] or ''))) if n in SP]


def bokstav(r):
    m = re.search(r'\b640([A-Z])\b', str(r[6] or ''))
    return m.group(1) if m else ''


def koder(text, kod, vill):
    return [n for n in map(int, re.findall(r'\b' + kod + r'(\d+)', str(text or ''))) if n in vill]


def forp(r):
    k8, k9 = str(r[9] or ''), str(r[10] or '')
    out = [k for k in PI if re.search(r'\b' + k + r'\b', k8 + ' ' + k9)]
    if re.search(r'\bP410\b', k8) and str(r[4] or '').strip() == 'II' and not re.search(r'\bPP40\b', k9): out.append('P410')
    return out


def lqeq(r):
    lq = re.sub(r'\s+', ' ', re.sub(r'(\d)(?=[a-zA-Z])', r'\1 ', str(r[7] or ''))).strip().replace('ML', 'ml')
    eq = re.sub(r'\s+', ' ', str(r[8] or '')).strip()
    return '' if lq == '0' else lq, '' if eq == 'E0' else eq[0].upper() + eq[1:] if eq else ''


def main(xlsx, path):
    excel = {}
    for r in list(openpyxl.load_workbook(xlsx, read_only=True)['Tabell A'].iter_rows(values_only=True))[4:]:
        if r[0]:
            adr = re.match(r'(?:[LS]\d+(?:,\d+)?|[LS]G|[PCR](?:x|\d+))[A-Z]{2}', str(r[14] or '').strip()) and not re.search(r'TU(17|40)\b', str(r[15] or ''))
            un = re.match(r'T\d+\b', str(r[12] or '').strip())
            excel.setdefault(str(r[0]).strip(), []).append((r, (enhet(r), overv(r), tekn(r), tuple(skoder(r)), tuple(sarb(r)), bokstav(r), koder(r[18], 'V', V), koder(r[20], 'CV', CV), str(r[16] or '').strip(), *lqeq(r), 1 if re.search(r'\bBK', str(r[12] or '')) or re.search(r'\bVC', str(r[19] or '')) else 0, koder(r[15], 'TU', TU) if adr else [], forp(r)), ('A' if adr else '') + ('U' if un else '') + ('I' if 'IBC' in str(r[9] or '') else '')))
    doc = json.load(open(path, encoding='utf-8'))
    left = {un: list(v) for un, v in excel.items()}
    for e in doc['rows']:
        # Flera rader per UN-nummer: samma klassificeringskod, förpackningsgrupp, etikett och namn först.
        key = lambda r: (norm(r[3]) == norm(e['cl']), norm(r[4]) == norm(e['pg']), norm(r[5]) == norm(e['lab']), norm(r[1]) == norm(e['sv']))
        cand = left[e['un']]
        best = max(cand, key=lambda x: sum(w * k for w, k in zip((8, 8, 8, 4), key(x[0]))))
        if len({(str(s), t) for _, s, t in excel[e['un']]}) > 1:
            print('flera svar', e['un'], e['cl'], e['pg'], e['lab'], repr(e['sv'][:70]), '->', repr(str(best[0][1])[:70]), best[1:], key(best[0]))
        cand.remove(best)
        e.pop('tk', None)
        if best[2]:
            e['tk'] = best[2]
        for k, v in zip(('st', 'ov', 'tn', 'sk', 'sp', 'x', 'v', 'cv', 'vt', 'lq', 'eq', 'bk', 'tu', 'pi'), best[1]):
            e.pop(k, None)
            if v:
                e[k] = v
    assert not any(left.values()), 'Rader i Excel saknas i appen'
    doc['tank'] = True
    json.dump(doc, open(path, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(len(doc['rows']), 'rader,', sum(not set(e.get('tk', '')) & set('AU') for e in doc['rows']), 'utan tank')


main(*sys.argv[1:])
