# FM-ADR webb (PWA)

- Webbversion av FM-ADR för iPhone och Android. Fungerar offline efter första besöket.
- AMKAT (FMV, bara text, inga bilder) finns inbyggd: `data/amkat.csv`. Egen lista kan också importeras som CSV i telefonen (sparas lokalt).
- Data: `data/adr.json` och `data/info.json` skapas från Android-appens källor (privat repo FM-ADR-Open, tools/web_data.js).
- Testa lokalt: `cd web && python3 -m http.server` och öppna http://localhost:8000.
- Testa reglerna: `node --test` (körs också på GitHub vid varje ändring).
- Ny version: ändra `VERSION` i app.js och `CACHE` i sw.js.
- Efter varje ändring: `node tools/filer.mjs`. Skriver `filer.json` (kontrollsummor), så att gamla och nya filer inte blandas.
- Android-APK: ligger i `apk/` (bara senaste versionen). `apk/apk.json` styr länken på startsidan. Uppdatera med `tools/publicera_apk.sh` i Android-repot.
