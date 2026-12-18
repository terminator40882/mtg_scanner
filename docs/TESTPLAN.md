# Testplan: MTG Scanner unter echten Bedingungen

Ziel: Die App so testen, wie sie benutzt wird: schlechtes Licht, glänzende Hüllen, unruhiger Tisch, wackelnde Hand, ungewöhnliche Kartenrahmen. Jeder Fehler aus einem Feldtest soll als automatischer Test wiederkommen. So bleibt er behoben.

## 1. Was gemessen wird

| Messgröße | Bedeutung | Ziel |
|---|---|---|
| **Liste exakt** | Export stimmt mit der ausgelegten Liste überein | ja |
| **Zu viel (+)** | Karte doppelt oder Fremdtext als Karte gezählt (z. B. Typzeile) | 0 |
| **Zu wenig (−)** | Karte fehlt oder gleiche Karten zusammengelegt | 0 |
| **Zeit bis gezählt** | Sekunden vom ersten Sichtkontakt bis grün/Ton | Ausbreiten < 3 s, Stapel < 2 s |
| **Geister-Labels** | Markierung an einer Stelle, an der keine Karte liegt | 0 |
| **Falsche Hinweise** | „Langsamer bewegen“, „Unscharf“ o. Ä. ohne Grund | selten |
| **Stabilität** | Hänger, Abstürze, Kamera schwarz, Neustart nötig | 0 |
| **Dauerbetrieb** | OCR-Rate und Temperatur nach 10 min | OCR ≥ 50 % des Startwerts |

Eine Abweichung wird mit **Name und Richtung** notiert („Island +1“), nicht nur als „falsch“.

## 2. Testebenen

| Ebene | Was | Wann | Wie |
|---|---|---|---|
| **A: Simulation** | Zähl-Logik mit simulierter Kamerafahrt (Drift, Sprünge, Verdecken, Verschieben, Lücken) | jeder Commit, CI | `npm test` (`tests/spread.test.js`, `stack.test.js`, `typeline.test.js` …) |
| **B: Synthetische Videos** | Ganze App mit Fake-Kamera, Videos aus Scryfall-Bildern | vor jedem Release | `python tests/e2e/make_videos.py tests/e2e/.cache` und `node tests/e2e/run.mjs <szenario> tests/e2e/.cache` |
| **C: Realvideo-Korpus** | Ganze App mit **echten Handyvideos** schwieriger Situationen | wenn ein Feldtest einen Fehler findet, und vor Releases | s. unten |
| **D: Feldtest** | Handy, echter Tisch, echte Karten, Protokollbogen | vor Releases, nach größeren Änderungen | Abschnitt 5 |

### Realvideo-Korpus (Ebene C)

Ein Fehler, den man am Handy sieht, wird so zum wiederholbaren Test:

1. Die Szene mit der normalen Kamera-App als Video aufnehmen (Hochformat, ruhig wie beim Scannen, 20–60 s).
2. Das Video umwandeln (720 × 1280, 5 Bilder/s, so wie die synthetischen Videos):

   ```bash
   ffmpeg -i szene.mp4 -vf "scale=720:1280,fps=5" -pix_fmt yuv420p tests/e2e/.cache/real-island.y4m
   ```

3. Die richtige Liste daneben legen, `tests/e2e/.cache/real-island.expected.json`:

   ```json
   { "Island": 3, "Lightning Bolt": 1 }
   ```

4. Den Test laufen lassen (Name beginnt mit `stack` → Stapel-Modus, sonst Ausbreiten; die Dauer liest `run.mjs` aus dem Video):

   ```bash
   node tests/e2e/run.mjs real-island tests/e2e/.cache
   ```

   Mit `TRACE=trace.log` werden alle Lesungen und Bewegungen mitgeschrieben. Daraus lässt sich der Zähler in Node nachspielen (Zeilen `SPREAD-T` und `SPREAD-D`).

Die Videos gehören nicht ins Repository (Größe, Urheberrecht der Kartenbilder). Sie liegen im Cache-Ordner oder auf einem eigenen Laufwerk.

## 3. Szenario-Katalog

Spalte „Ebene“: welche Ebene das Szenario heute automatisch abdeckt. „D“ heißt: bisher nur von Hand.

### K: Karten und Rahmen

| ID | Aufbau | Erwartung | Ebene |
|---|---|---|---|
| K1 | Alle fünf Standardländer, je 2× | Typzeile („Basic Land — Island“) zählt **nie** als weitere Karte | A, B (`lands`) |
| K2 | Full-Art-Standardländer (ZNR, UNF, Panorama), Typzeile durch Manasymbol geteilt | wie K1 | B (`lands`) |
| K3 | Snow-Covered-Länder, Wastes, Old-Frame-Standardländer | wie K1 | A |
| K4 | Länder, die wie ihr Untertyp heißen: Desert, Urza's Mine/Tower/Power-Plant, Dryad Arbor | je 1×, Typzeile nicht gezählt | A, B (`lands`) |
| K5 | Split (Fire // Ice), Adventure, Flip (Kamigawa), DFC/MDFC (Rückseite oben) | voller Name bzw. Vorderseite | A (Matcher), D |
| K6 | Sagas, Klassen (Bild hochkant), Battles (quer), Planeswalker | richtig gezählt | D |
| K7 | Showcase, Borderless, Extended Art, Retro-Rahmen | richtig gezählt | D |
| K8 | Old Border (Alpha–6th), weiße Ränder | richtig gezählt | D |
| K9 | Tokens, Emblems, Art-Series, Checklisten-Karten | **nicht** gezählt | A, B (`spread`, `stack`) |
| K10 | Un-Karten mit Lücken im Namen („_____ Goblin“) | richtig gezählt | A |
| K11 | Nicht-englische Karten (DE, JP) | nicht gezählt oder richtig gezählt, nie falsch | D |
| K12 | Proxys/Druckfehler, abgenutzte Karten mit weißen Kanten | richtig gezählt | D |
| K13 | Karten mit kurzen Namen (Opt, Ow, Gix) | kein Fremdtext („Flying“) als Karte | A |

### U: Umgebung

| ID | Aufbau | Erwartung | Ebene |
|---|---|---|---|
| U1 | Warmes Kunstlicht (Glühbirne), abends | gleiche Ergebnisse wie bei Tageslicht | D/C |
| U2 | Schwaches Licht, Taschenlampe der App an/aus | zählt (evtl. langsamer), keine Fehlzählung | D/C |
| U3 | Gegenlicht, Fenster spiegelt sich in Karten | Spiegelung = keine Lesung, nie falsche Karte | D/C |
| U4 | Harter Schatten des Handys auf den Karten | richtig gezählt | D/C |
| U5 | Foils, Etched Foils | gezählt, wenn Titel lesbar; sonst Hinweis, nie falsch | D/C |
| U6 | Glänzende Sleeves (Penny Sleeves, matte Sleeves) | wie U5 | D/C |
| U7 | Spielmatte mit Motiv **und Schrift** (Logo, Name) | Schrift der Matte wird nie als Karte gezählt | D/C |
| U8 | Holztisch mit Maserung | richtig gezählt | B (`spread`) |
| U9 | Einfarbiger Filz, glatter weißer Tisch | Hinweis „Hier fehlt Struktur“, sonst richtig | B (`spread-gap`, `spread-blank`) |
| U10 | Glastisch (Spiegelung der Decke, Hand von unten) | richtig gezählt | D/C |
| U11 | Unruhiger Tisch: Zeitung, Würfel, Lebenspunkte-Zettel, Handy | Fremdtext wird nie als Karte gezählt | D/C |

### S: Ausbreiten

| ID | Aufbau / Durchführung | Erwartung | Ebene |
|---|---|---|---|
| S1 | 60+ Karten in 6 Reihen, zwei Durchgänge | exakt | A (Stresstest), D |
| S2 | Playsets in Spalten (4× gleiche Karte übereinander) | 4×, Reihen nicht aufeinandergelegt | A |
| S3 | Reihen aus Standardländern (10× Island nebeneinander) | 10×, kein Typzeilen-Doppel | A, D |
| S4 | Aufgefächert: nur Titelstreifen sichtbar (senkrecht/waagrecht) | jede Karte 1× | A |
| S5 | Karten 90° gedreht, auf dem Kopf, gemischt | richtig gezählt | A, B (`spread`, `lands`) |
| S6 | Schräg gefilmt (30–45°), Perspektive | richtig gezählt | D/C |
| S7 | Höhe wechseln (nah ran, weit weg), Zoom | keine Doppelzählung | A (Maßstab), D |
| S8 | Schneller Schwenk, Bewegungsunschärfe | Hinweis „Langsamer“, keine Fehlzählung | D/C |
| S9 | **Nahaufnahme: immer nur eine Karte im Bild**, hin und zurück | jede Karte 1×, **kein Geister-Label** an leerer Stelle | A (Drift-Test), B (`spread-close`) |
| S10 | Langer Ausflug über leeren Tisch, zurück zu bekannten Karten | keine Doppelzählung | A, B (`spread-gap`) |
| S11 | Hand verdeckt kurz eine Karte (auch eine von zwei gleichen) | Zählung bleibt, keine Karte verschwindet | A |
| S12 | Karte während des Scans verschieben | zählt 1×, Markierung zieht mit | A |
| S13 | Karte während des Scans wegnehmen / hinzufügen | weg: Zählung bleibt, Label verschwindet; neu: wird gezählt | A, D |
| S14 | Handy um 90° drehen (Querformat) mitten im Scan | richtig gezählt | D |
| S15 | App in den Hintergrund und zurück, Bildschirm aus/an | Durchgang läuft weiter, keine Doppelzählung | D |

### T: Stapel

| ID | Aufbau / Durchführung | Erwartung | Ebene |
|---|---|---|---|
| T1 | Zwei gleiche Karten direkt hintereinander | 2× | A, B (`stack`) |
| T2 | Sehr schneller Wechsel (< 1 s pro Karte) | jede Karte 1× oder Hinweis, nie doppelt | A, D |
| T3 | Zwei Karten auf einmal gezogen | darunterliegende zählt, oberste fehlt (bekannt) | D |
| T4 | Karte nur halb weggezogen und zurückgelegt | nicht erneut gezählt | A, D |
| T5 | Rückseite einer Karte gezeigt | nicht gezählt | D |
| T6 | Karte auf dem Kopf, in Sleeve | gezählt | D |
| T7 | Finger verdeckt den Titel | erst zählen, wenn lesbar | D |
| T8 | Karte bleibt 30 s liegen, Hand wackelt | genau 1× | A |
| T9 | Token im Stapel | nicht gezählt | B (`stack`) |

### B: Bedienung und System

| ID | Durchführung | Erwartung | Ebene |
|---|---|---|---|
| B1 | Liste/Einstellungen mitten im Scan öffnen | nichts gezählt, solange offen | B (`spread`), A |
| B2 | > 30 s im Menü, dann zurück | Kamera startet neu, Durchgang läuft weiter | D |
| B3 | Offline starten (Flugmodus) nach erstem Laden | App läuft vollständig | D |
| B4 | Erstinstallation („Zum Startbildschirm“) | lädt einmal neu, dann isoliert | D |
| B5 | Schwaches Gerät, nur CPU-Backend | zählt richtig (langsamer) | B (headless = CPU) |
| B6 | 10 min Dauerbetrieb | keine Hänger, OCR-Rate passt sich an | D |
| B7 | Kamerawechsel in den Einstellungen | Auswahl bleibt gespeichert | D |
| B8 | Liste: Mehrfachauswahl, Tastatur, Touch | s. `list`-Test | B (`list`) |

## 4. Priorität

- **P1** (immer vor einem Release): K1, K2, K4, S3, S9, S11, S12, U5, U6, U7, T1, B1
- **P2**: K5–K9, U1–U4, U11, S1, S2, S6, S8, S10, T2, T4, B3, B6
- **P3**: der Rest

Ein P1-Fehler, der im Feldtest auftaucht, bekommt **vor** dem Fix ein Realvideo (Ebene C) oder einen Simulationstest (Ebene A), der ihn zeigt.

## 5. Protokollbogen (Feldtest)

| ID | Datum | Gerät / Backend | Licht / Untergrund | Erwartet | Erkannt | Abweichung | Geister-Labels | Trace / Video |
|---|---|---|---|---|---|---|---|---|
| K1 | | | | 2 Island, 2 Forest … | | | | |
| S9 | | | | | | | | |

Hinweise zum Feldtest:

- Backend und Status-Zeile (oben links) notieren, z. B. „WebGPU FP16 · OCR 4/s“.
- Debug-Modus (⚙) zeigt Typzeilen orange und alle Textzeilen blau. Bei einer Fehlzählung einen Screenshot machen.
- Jede Abweichung möglichst als Video aufnehmen (Ebene C), damit sie reproduzierbar ist.

## 6. Bekannte Grenzen

- Zwei völlig gleiche Kartengruppen weit auseinander auf leerer Fläche sind nicht unterscheidbar (s. README).
- Verdeckt eine Hand eine Karte, während daneben zum ersten Mal eine gleichnamige auftaucht, und bestätigen andere Karten die Kameraposition, gilt die neue Karte zunächst als verschoben. Sobald beide gleichzeitig zu sehen sind, zählen sie wieder getrennt.
- Auf langsamen Geräten (nur CPU) werden Karten, die nur kurz im Bild sind, seltener gelesen. Dann langsamer schwenken.
