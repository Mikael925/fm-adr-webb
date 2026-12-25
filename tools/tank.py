"""Skriver tanktillstånd (tk) i data/adr.json från MCF:s Excel "Tabell A och B i del 3" (ADR-S 2027).
tk innehåller A = tankkod i kolumn 12 (tankbil och tankcontainer), U = UN-tankinstruktion i kolumn 10 (bara UN-tank),
I = förpackningsinstruktion för IBC i kolumn 8. Saknas A och U får ämnet inte transporteras i tank (ADR-S 7.4.1). (M) ensamt i kolumn 10 är bara MEG-container, BK är bulk.
Kör: python3 tools/tank.py tabell.xlsx data/adr.json   (kräver openpyxl)"""
import json, re, sys
import openpyxl

norm = lambda s: re.sub(r'[\s–-]', '', str(s or '')).lower()


def main(xlsx, path):
    excel = {}
    for r in list(openpyxl.load_workbook(xlsx, read_only=True)['Tabell A'].iter_rows(values_only=True))[4:]:
        if r[0]:
            adr = re.match(r'(?:[LS]\d+(?:,\d+)?|[LS]G|[PCR](?:x|\d+))[A-Z]{2}', str(r[14] or '').strip())
            un = re.match(r'T\d+\b', str(r[12] or '').strip())
            excel.setdefault(str(r[0]).strip(), []).append((r, ('A' if adr else '') + ('U' if un else '') + ('I' if 'IBC' in str(r[9] or '') else '')))
    doc = json.load(open(path, encoding='utf-8'))
    left = {un: list(v) for un, v in excel.items()}
    for e in doc['rows']:
        # Flera rader per UN-nummer: samma klassificeringskod, förpackningsgrupp, etikett och namn först.
        key = lambda r: (norm(r[3]) == norm(e['cl']), norm(r[4]) == norm(e['pg']), norm(r[5]) == norm(e['lab']), norm(r[1]) == norm(e['sv']))
        cand = left[e['un']]
        best = max(cand, key=lambda x: sum(w * k for w, k in zip((8, 8, 8, 4), key(x[0]))))
        if len({t for _, t in excel[e['un']]}) > 1:
            print('flera svar', e['un'], e['cl'], e['pg'], e['lab'], repr(e['sv'][:70]), '->', repr(str(best[0][1])[:70]), best[1] or 'nej', key(best[0]))
        cand.remove(best)
        e.pop('tk', None)
        if best[1]:
            e['tk'] = best[1]
    assert not any(left.values()), 'Rader i Excel saknas i appen'
    doc['tank'] = True
    json.dump(doc, open(path, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(len(doc['rows']), 'rader,', sum(not set(e.get('tk', '')) & set('AU') for e in doc['rows']), 'utan tank')


main(*sys.argv[1:])
