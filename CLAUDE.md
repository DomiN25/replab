# CLAUDE.md – RepLab (Schach-Repertoire bauen & lernen)

## Projekt in einem Satz
Web-App (PWA), mit der Dominik sein Schach-Eröffnungsrepertoire baut (pro eigener Stellung genau ein Zug), Lücken findet und es per FSRS-Wiederholung lernt. Vollständige Anforderungen: **`PFLICHTENHEFT.md`** (immer zuerst lesen, bei Widersprüchen gilt das Pflichtenheft).

## Arbeitsweise
- Meilenstein für Meilenstein (M0 → M8, siehe Pflichtenheft Kap. 7). Vor jedem Meilenstein kurz den Plan nennen, danach Status-Update: was fertig ist, was getestet wurde, was offen ist.
- **M0-Spikes zuerst** (Explorer CORS/Token, Stockfish-WASM, Brett). Ergebnis in `docs/spikes.md` festhalten.
- Kleine, nachvollziehbare Commits. Keine großen Umbauten ohne Rückfrage.
- Bei echten Unklarheiten fragen; bei Kleinigkeiten sinnvoll entscheiden und im Status-Update erwähnen.
- Ehrlich berichten: Wenn etwas nicht funktioniert oder ungetestet ist, klar sagen.

## Stack
TypeScript (strict) · Vite · React 18 · Zustand · Dexie (IndexedDB) · chessground + chessops · Stockfish WASM (Lite, Single-Thread, Web Worker) · ts-fsrs · D3 · Vitest · Playwright · vite-plugin-pwa. Lizenz der App: GPL-3 (wegen Stockfish/chessground/chessops).

## Befehle
- `npm run dev` – Entwicklungsserver (Port 5173, auch im WLAN erreichbar; kopiert vorher Stockfish nach `public/engine/`)
- `npm run build` – Typecheck + Produktions-Build inkl. Service Worker (`dist/`)
- `npm run preview` – Build lokal ansehen (PWA/Offline nur hier bzw. auf https)
- `npm test` – Vitest (Unit + Integration, `tests/`)
- `npm run e2e` – Playwright mit installiertem Edge (`e2e/`, startet eigenen Dev-Server auf 5180)
- `npm run lint` / `npm run typecheck` – beides `tsc --noEmit` (kein ESLint eingerichtet)
- `node scripts/build-openings.mjs [ordner]` – Eröffnungsnamen neu bauen (`src/data/openings.json`)
- `node scripts/make-icons.mjs` – PWA-Icons neu erzeugen
- `node scripts/mobile-audit.mjs [url]` – Handy-Simulation (Pixel 7, Edge, hell + dunkel): klickt alle Ansichten durch, Screenshots nach `test-results/mobile-audit/` (Dev-Server muss laufen; nur Emulation, kein echtes Gerät)
- `npx vite-node scripts/real-device.ts [--big 1500]` – echtes Android-Handy (adb + Chrome, WLAN-Debugging): echte Touch-Gesten, Seitenwechsel im Gerät gemessen, Bildrate beim Scrollen/Wischen, Kleben der Leiste, Screenshots → `test-results/real-device/`. Mit `--tour` stattdessen den Rundgang komplett per Touch durchlaufen (Bild je Schritt). Testet auf eigenem Ursprung `http://localhost:4173` (adb reverse auf den Mess-Build), nie auf den echten App-Daten; Einrichtung im Dateikopf
- `npm run audit` (`-- --quick`) – Agenten-Audit: klickt Abläufe auf Desktop/Handy × hell/dunkel durch, Bericht `test-results/agent-audit/report.md` (Konsolenfehler, lange Tasks, Layout-Funde, Zustand je Schritt) + Screenshots. Dev-Server muss laufen. Debug-Brücke `window.__replab` (nur Dev): `snapshot()`, `layoutIssues()`, `errors()`, `seedPgn()`
- `npm run longrun -- --days 45 --train 0.6 --big 1500` – Langzeit-Simulation: bedient die echte App über simulierte Tage (Zeitreise), trainiert mit Fehlern, übt Linien, baut über die Lückentour; Bericht `test-results/agent-longrun/report.md`. Dauer ca. 1 min pro Trainingstag. Dev-Server muss laufen
- `npm run perf -- [url] --cpu 4 --big 1500 [--profile]` – Seitenwechsel messen (Handy, CPU gedrosselt): Zeit bis aktiv, blockierende Tasks, mit --profile teuerste Funktionen. Gegen den Mess-Build: `VITE_AGENT=1 npx vite build --outDir dist-agent --minify false` + `npx vite preview --outDir dist-agent --port 4173`
- `npm run sim [Karten] [Trainingsquote]` – Lastsimulation FSRS: Abfragen pro Tag je Strategie
- Lichess-Token für die Entwicklung: `.env.local` mit `LICHESS_TOKEN=lip_…` (nie committen; im Build immer leer)

## Stand & Status
- Kurzstand, Entscheidungen, Ungetestetes: `STATUS.md` (zuerst lesen; lokal, nicht im öffentlichen Repo).

## Architektur-Regeln
- `src/core/` enthält reine, UI-freie Logik (posKey, Graph, Lücken, Erreichwahrscheinlichkeit, Strukturen, SRS-Mapping, PGN). Alles dort hat Unit-Tests.
- **Stellungen werden über `posKey` identifiziert** (FEN ohne Zugzähler, en passant nur wenn legal). Nie über Zugfolgen – Zugumstellungen müssen zusammenfallen.
- Pro Repertoire und Stellung **höchstens ein** eigener Zug.
- Schwere Arbeit (Stockfish, Lückenberechnung) läuft in Web Workern; die UI bleibt flüssig.
- Daten local-first in IndexedDB; jeder Datensatz hat `updatedAt` (für späteren Sync).
- **Rundgang (Tutorial):** Inhalte nur in `src/ui/tutorial/chapters.ts`; Ziel-Elemente über `data-tour`-Marker, nie über CSS-Klassen. Wer Bedienelemente umbaut/umbenennt, prüft Marker und Kapitel (`e2e/tutorial.spec.ts` läuft jeden Schritt durch, Desktop + Handy). Der Rundgang läuft im Übungsmodus (eigene DB `replab-tutorial`, gesicherter localStorage, Sync aus) – er darf echte Daten nie berühren.

## Lichess-Explorer-Regeln (wichtig)
- Endpunkte: `https://explorer.lichess.org/lichess` und `/masters`. Standard: `speeds=rapid,classical`, `ratings=1800,2000`.
- **Immer nur eine Anfrage gleichzeitig** (Warteschlange). Bei HTTP 429 mindestens 60 s warten. Antworten 30 Tage cachen.
- Optionaler persönlicher Token aus den Einstellungen als `Authorization: Bearer <token>`. Token nie loggen, nie in Sync/Export aufnehmen.

## UI-Regeln
- Alle Texte Deutsch, Figuren in deutscher Notation (S, L, T, D, K). Intern UCI/SAN englisch.
- Look: Stil „Ozean“ (hell + dunkel, Auto/Hell/Dunkel pro Gerät; Vorbild Hub „Clean · Ozean“). Blau = Bedienung, Mint/Grün = eigener Zug, Bernstein = Gegnerzug, Rot = Lücke. Sora (Überschriften/Zahlen) + IBM Plex Sans. Farben nur als CSS-Variablen in `src/styles/app.css`; Brett-Themes über `data-board` (`src/ui/theme.ts`). Icons als SVG (`src/ui/Icon.tsx`), keine Unicode-/Emoji-Symbole für Bedienelemente.
- Mobile first beim Training (große Touch-Ziele, Bottom-Sheet), Desktop-Layout mit drei Spalten beim Bauen.
- `prefers-reduced-motion` beachten, sichtbarer Fokus.

## Nicht tun
- Kein Fehlerradar-Modell einbinden (bewusst ausgeschlossen).
- Keine automatische „Linie fertig“-Logik – Linien enden nur per Ende-Marker.
- Erreichwahrscheinlichkeit und Fallen nur dezent anzeigen, nicht in den Mittelpunkt stellen.
- Keine Daten ohne Rückfrage löschen oder überschreiben (z. B. beim Ändern eines Repertoirezugs Lernhistorie nur nach Bestätigung verwerfen).
