# FM-ADR webb (PWA)

- Webbversion av FM-ADR för iPhone och Android. Fungerar offline efter första besöket.
- Ingen AMKAT-data i webben. Egen lista importeras som CSV i telefonen (sparas lokalt).
- Data: `data/adr.json` och `data/info.json` skapas från Android-appens källor (privat repo FM-ADR-Open, tools/web_data.js).
- Testa lokalt: `cd web && python3 -m http.server` och öppna http://localhost:8000.
- Ny version: ändra `VERSION` i app.js och `CACHE` i sw.js.
