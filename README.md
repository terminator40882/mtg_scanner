# MTG Scanner

Progressive Web App, die mit der Handykamera **Magic-the-Gathering-Karten am Namen erkennt** und daraus eine Liste im **Moxfield-Plaintext-Format** baut (`2 Lightning Bolt`). Die Liste lässt sich mit einem Knopfdruck kopieren. Die Texterkennung läuft komplett auf dem Gerät, ohne Server und ohne API-Key. Nach dem ersten Laden funktioniert die App auch offline.

## Zwei Scan-Modi

| Modus | Für | So zählt die App |
|---|---|---|
| **Ausbreiten** | Karten liegen auf dem Tisch, du fährst mit der Kamera darüber | Jede Karte bekommt über die Kamerabewegung eine Position auf dem Tisch. Dieselbe Karte in vielen Bildern zählt einmal. Zwei gleiche Karten an verschiedenen Stellen zählen zweimal. Die Karten sollen dabei liegen bleiben: Tauchen schon gezählte Karten an einer anderen Stelle auf, hat sich die Kameraposition verschätzt. Die App richtet sich dann an ihnen neu aus, statt sie neu zu zählen. Grün markiert = gezählt, gelb = noch unsicher. |
| **Stapel** | Handy fest aufstellen, Stapel im Rahmen halten | Titel oben ausrichten. Nach Ton oder grünem Signal die oberste Karte vollständig zur Seite abziehen. Bei identischen Karten muss die Kamera das Abziehen über mehrere Bilder sehen. Bei unsicherem Titel die Karte ruhig halten. |

**Commander-Deck** (Einstellungen ⚙): Jede Karte zählt höchstens einmal, außer Standardländern und Karten wie „Relentless Rats“, von denen ein Deck beliebig viele (bzw. „Seven Dwarves“: bis zu sieben) enthalten darf. Für Commander-Decks einschalten: Dann kann keine Karte doppelt in der Liste landen, auch wenn die Kamera sich verschätzt. Lesungen derselben Karte an verschiedenen Stellen zählen dann zusammen. Für Sammlungen und andere Formate ausgeschaltet lassen.

Solange die **Liste** oder die Einstellungen (⚙) offen sind, wird nicht gescannt. Nach 30 Sekunden im Menü gibt die App die Kamera frei und startet sie beim Zurückkehren neu. Ein angefangener Ausbreiten-Durchgang läuft danach einfach weiter.

In der **Liste** kannst du Anzahlen mit −/+ ändern, Namen antippen und korrigieren (mit Vorschlägen), Karten von Hand hinzufügen und alles kopieren oder teilen.

### Mehrere Einträge auswählen

Ausgewählte Einträge lassen sich gemeinsam löschen, um 1 erhöhen oder verringern, kopieren oder teilen. Löschen lässt sich über „Rückgängig“ im Hinweis zurücknehmen. Solange etwas ausgewählt ist, kopiert „Kopieren“ nur die Auswahl. Beim Verlassen der Liste wird die Auswahl aufgehoben.

| | Handy | PC (Maus/Tastatur) |
|---|---|---|
| Auswahl starten | Eintrag lange drücken | Strg+Klick (Mac: ⌘+Klick) |
| Einzelnen hinzufügen/entfernen | antippen | Strg+Klick |
| Bereich auswählen | zweiten Eintrag lange drücken | Shift+Klick (ersetzt die Auswahl) |
| Bereich hinzufügen | zweiten Eintrag lange drücken | Strg+Shift+Klick |
| Nur diesen auswählen | – | Klick (bei laufender Auswahl) |
| Alles / nichts | Kästchen oben rechts | Strg+A / Esc |
| Mit Tastatur | – | ↑/↓, Pos1/Ende; mit Shift Bereich erweitern, mit Strg nur Fokus bewegen; Leertaste umschalten |
| Aktionen | Leiste oben | Entf löschen, +/− Anzahl, Strg+C kopieren, F2 umbenennen |

Ohne Auswahl öffnet Antippen eines Namens wie gewohnt die Korrektur. Am PC geht das bei laufender Auswahl per Doppelklick.

## Hardware-Beschleunigung

Die App nutzt, was der Browser hergibt, und wählt automatisch das schnellste Backend, das bei einem Selbsttest korrekt rechnet:

1. **WebNN (NPU)**: nur wenn Chrome es freigibt (`chrome://flags` → „WebNN“), noch experimentell
2. **WebGPU mit FP16**: Grafikchip mit halber Genauigkeit, gleiche Ergebnisse bei halber Modellgröße
3. **WebGPU FP32**
4. **CPU (WASM, SIMD, alle Kerne)**: Multithreading braucht Cross-Origin-Isolation. Da GitHub Pages keine Header setzen kann, übernimmt das der Service Worker (beim allerersten Besuch lädt die Seite deshalb einmal neu).

Zusätzlich gilt:
- OCR (GPU) und Bewegungs-Tracking (CPU) laufen parallel in eigenen Web Workern.
- Unscharfe Frames werden übersprungen.
- Bereits sicher erkannte Karten werden nicht erneut gelesen.
- Die Detektionsauflösung passt sich der gemessenen Geschwindigkeit an.

Welches Backend aktiv ist, steht im Status oben links und unter ⚙ → Hardware.

**Kamera:** Standard ist „camera2 2, facing back“ (so heißt sie in Chrome auf dem Oppo Find X9 Ultra), sonst die normale Rückkamera. Unter ⚙ → Kamera lässt sich jede andere wählen; diese Wahl wird gespeichert.

**Tipps für das Handy:** Akku → Leistungsmodus „Hohe Leistung“, Energiesparmodus aus, Chrome aktuell halten, App über „Zum Startbildschirm hinzufügen“ installieren.

## Technik

- **OCR**: [PaddleOCR PP-OCRv5](https://huggingface.co/PaddlePaddle) (Textzeilen-Detektion + englische Erkennung, Apache-2.0) über [ONNX Runtime Web](https://onnxruntime.ai/)
- **Tracking**: OpenCV.js (ORB-Features + RANSAC-Homographie)
- **Namensabgleich**: alle ~35.000 Kartennamen von [Scryfall](https://scryfall.com/docs/api/bulk-data), Fuzzy-Matching mit Trigramm-Index und gewichteter Levenshtein-Distanz (typische OCR-Verwechslungen wie `l/I/1` und `rn/m` kosten weniger)
- **Titelerkennung**: Nur Zeilen, die frei stehen (Kartenrand darüber, Bild darunter), kommen als Titel in Frage. Regeltext und Flavor-Text werden so nicht als Karte gezählt. Karten, die auf dem Kopf liegen, werden um 180° gedreht gelesen.
- **Typzeilen** („Creature — Goblin“) werden erkannt und nie als Kartenname gezählt. Das Vokabular (alle Untertypen) kommt aus den Scryfall-Daten. Wird eine Typzeile in Stücke geteilt („Basic Land“ | „— Island“, bei Full-Art-Ländern auch durch ein Manasymbol), prüft die App die Zeile davor. So zählt das „Island“ der Typzeile nicht als zweite Island.
- **Kartennamen im Kartentext**: Viele Namen stehen auch woanders auf Karten, etwa im Regeltext („Flash“, „Lifelink“), in Erinnerungstexten („Island“), in der Typzeile („Basic Land — Forest“, „Ninja“) oder als Flavor-Zuschreibung („—Jace Beleren“). Solche Namen (gut 1.200, aus den Scryfall-Daten bestimmt) zählen nur mit **Lage-Nachweis**: Darunter steht die Typzeile mit dem Kartenbild dazwischen, oder der Titel gehört zu einem Fächer, dessen unterste Karte den Nachweis hat. Ohne Nachweis bestätigen sie nur eine schon gezählte Karte. Zuschreibungen („—Urza“), Kosten-Zeilen („Flashback {R}“, „Equip 2“), Zeilen mit Satzende und Teile längerer Zeilen gelten nie als Titel. Zerteilt erkannte Titel („Flaring“ | „Pain“) werden zusammengesetzt. Der Name am Ende der eigenen Typzeile („Basic Land — **Forest**“, besonders bei Vollbild-Ländern) zählt nicht als weitere Karte, auch wenn nur dieses Stück im Bild ist. Gleiche Länder dicht an dicht, schräg versetzt oder aufgefächert zählen weiter einzeln.
- **Vanguard-, Ebenen- und Komplott-Karten** stehen nicht im Abgleich der Kamera (ihre Namen wie „Urza“ oder „Llanowar“ tauchen ständig in Flavor-Texten auf). Sie lassen sich in der Liste von Hand hinzufügen.
- **Tokens** werden nicht gezählt. Sie stehen nicht in der Namensliste, und ein Titel mit „Token …“-Typzeile darunter wird verworfen.
- **Doppelseitige Karten** werden mit dem Namen der Vorderseite exportiert, Split-Karten mit vollem Namen (`Fire // Ice`).
- Vite + vite-plugin-pwa (eigener Service Worker), Vanilla JS

```
src/
  main.js              App-Start, UI-Verdrahtung, Einstellungen
  scanner.js           Pipeline: Kamera → Vision- + OCR-Worker → Zähl-Logik
  camera.js            Kamera, Taschenlampe, Zoom, Wake Lock
  perf.js              adaptive Auflösung/Last
  sw.js                Service Worker (Offline + COOP/COEP)
  workers/ocr.worker.js  ONNX Runtime, Backend-Wahl, PP-OCR
  lib/                 testbare Logik (Matcher, OCR-Vor-/Nachverarbeitung,
                       Titelauswahl, Ausbreiten-/Stapel-Zähler, Liste,
                       Mehrfachauswahl)
  ui/                  Overlay, Liste (inkl. Mehrfachauswahl)
public/workers/vision.worker.js   OpenCV: Tracking, Schärfe, Kartenumrisse
scripts/               Build-Skripte (Kartennamen, Modelle, Vendor-Dateien)
tests/                 Vitest-Tests + E2E mit Fake-Kamera
```

## Entwicklung

```bash
npm ci
pip install onnx onnxruntime        # für die FP16-Modelle
npm run prepare-assets              # ORT/OpenCV kopieren, Kartennamen + OCR-Modelle laden
npm run dev                         # http://localhost:5173
npm test                            # Unit-Tests
npm run build && npm run preview    # Produktions-Build testen
```

Kamera-Zugriff braucht HTTPS oder `localhost`. Zum Testen auf dem Handy im selben WLAN eignet sich z. B. ein HTTPS-Tunnel oder direkt GitHub Pages.

### E2E-Test mit simulierter Kamera

```bash
pip install pillow numpy
python tests/e2e/make_videos.py tests/e2e/.cache   # erzeugt Testvideos aus Scryfall-Bildern
npm run build
node tests/e2e/run.mjs stack tests/e2e/.cache
node tests/e2e/run.mjs spread tests/e2e/.cache
node tests/e2e/run.mjs spread-gap tests/e2e/.cache   # zwei Gruppen, leerer Filz dazwischen
node tests/e2e/run.mjs spread-blank tests/e2e/.cache # dasselbe auf völlig glatter Fläche
node tests/e2e/run.mjs spread-text tests/e2e/.cache  # Kartennamen in Regeltext, Typzeile, Flavor
node tests/e2e/run.mjs spread-dense tests/e2e/.cache # Karten berühren sich, Zoom, gekippte Kamera
node tests/e2e/run.mjs stack-hard tests/e2e/.cache   # Stapel: Geraderücken, Pause beim Wegziehen
node tests/e2e/run.mjs lands tests/e2e/.cache        # Standardländer: Typzeile zählt nicht als Karte
node tests/e2e/run.mjs spread-close tests/e2e/.cache # Nahaufnahme, immer nur eine Karte im Bild
node tests/e2e/run.mjs list                        # Bedienung der Liste (ohne Video)
node tests/e2e/titles.mjs tests/e2e/.cache         # Titel-Benchmark: 79 Standbilder, echte OCR
```

Der **Titel-Benchmark** schickt Standbilder echter Drucke direkt an den OCR-Worker. Er meldet je Bild falsch erkannte Namen (Name liegt nicht im Bild oder wird öfter erkannt, als er daliegt) und verpasste Karten. Die Bilder entstehen mit `python tests/e2e/make_videos.py tests/e2e/.cache titles`. Die Simulationstests in `tests/spread.test.js` („Härtetests“) und `tests/stack.test.js` decken Drift, Tracking-Sprünge, Zoom, Perspektive, Lesefehler und die Stapel-Sonderfälle ab.

Der **Testplan** für schwierige Bedingungen (Licht, Sleeves, Spielmatten, Kartenrahmen, Bewegung) und wie man echte Handyvideos als Test einspielt, steht in [docs/TESTPLAN.md](docs/TESTPLAN.md).

Der Test läuft headless auf der CPU (`BACKEND=webgpu` erzwingt WebGPU, falls vorhanden). Mit `TRACE=trace.log` werden die Debug-Ausgaben (Lesungen, Bewegungsmaße) in eine Datei geschrieben.

## Deployment auf GitHub Pages

1. Im Repository einmalig: **Settings → Pages → Build and deployment → Source: „GitHub Actions“**. Nicht „Deploy from a branch“: Damit liefert GitHub den ungebauten Quellcode aus. Die Seite hat dann kein Design, funktioniert nicht und lässt sich nicht installieren. Die App zeigt in diesem Fall einen Hinweis.
2. Auf `main` pushen (bzw. einen Pull Request dorthin mergen). Der Workflow `.github/workflows/deploy.yml` lädt Kartendaten und OCR-Modelle, testet, baut und veröffentlicht. Andere Branches werden nur gebaut und getestet. Erlaubt das Environment `github-pages` nur bestimmte Branches (Settings → Environments), muss `main` darunter sein. Manuell starten: Actions → „Build & Deploy (GitHub Pages)“ → „Run workflow“.
3. Die App liegt dann unter `https://<benutzer>.github.io/mtg_scanner/`.

Der Workflow läuft zusätzlich jede Woche (auf dem Standard-Branch, also `main`), damit neue Karten-Sets in der Namensliste landen.

## Hinweise

- Die Erkennung hängt von Licht und Schärfe ab. Foils spiegeln stark, Licht von der Seite hilft.
- Im Ausbreiten-Modus am besten ruhig und langsam schwenken. Reißt das Tracking ab, ordnet die App das neue Stück anhand wiedererkannter Karten wieder ein. Kleine Abweichungen korrigiert sie laufend über bekannte Karten, bei Nahaufnahmen auch über eine einzelne, die es nur einmal gibt. Liegt eine bekannte Karte laut Kameraposition mitten im Bild, aber dort ist keine Schrift, hat sich die Position verschätzt oder die Karte wurde verschoben. Taucht daneben eine Karte gleichen Namens auf, ist es dieselbe: Sie zählt nicht neu, und die Markierung springt an die richtige Stelle. Bei gleichen Karten (Länder, Playsets) gilt das nur, wenn keine andere gleichnamige Karte näher liegt, und umgesetzt wird nur eine Karte, deren Name einmal vorkommt. Markierungen an Stellen, an denen sichtbar nichts liegt, blendet die App aus. Für eine große Neuausrichtung braucht sie mindestens drei eindeutige Karten im Bild (Name nur einmal vorhanden, keine Standardländer). Reihen aus gleichen Karten, etwa Playsets in Spalten oder Länder, werden so nicht versehentlich aufeinandergelegt. Verknüpft das Tracking zwei Bilder, die nicht zusammenpassen (z. B. um 180° verdreht), gilt das als Abriss statt als Bewegung. Nach schnellen Schwenks stimmt die gemerkte Lage der Auslage oft nicht mehr maßstabsgetreu (Perspektive, Abstand zum Tisch). Bekannte Karten erscheinen dann eine bis mehrere Kartenbreiten versetzt, und zwar an jeder Stelle des Bildes etwas anders. Liegen die Nachbarn im Bild ähnlich versetzt zu ihren bekannten Karten, ist es dieselbe Auslage: Die Karten zählen nicht neu. Das gilt nur für Namen, die einmal vorkommen.
- **Einfarbiger Untergrund** (Filz, Tischdecke, glatter Tisch): Zwischen den Karten findet die Kamera kaum Punkte zur Orientierung. Bei wenig Struktur wird das Tracking empfindlicher. Auf einer völlig leeren Fläche hält die App die letzte Position fest und zeigt „Hier fehlt Struktur“. Kommt die Kamera an dieselbe Stelle zurück, geht es nahtlos weiter. Erreicht sie eine neue Kartengruppe, ordnet die App sie über bekannte Karten ein. Passt die Gruppe nicht dazu, zählt sie die Gruppe für sich. Eine Karte mit einem schon bekannten Namen zählt dann zusätzlich, wenn ihre Nachbarn zeigen, dass sie woanders liegt („zwei verschiedene Karten liegen nicht am selben Platz“). Am zuverlässigsten ist eine Spielmatte oder ein gemusterter Untergrund. Grenzfall: Zwei völlig gleiche Gruppen weit auseinander auf leerer Fläche lassen sich nicht unterscheiden. Dann die Gruppen näher zusammenlegen oder nacheinander scannen („Neue Auslage“).
- **Allerweltsnamen** (Standardländer, Schlüsselwörter wie „Flash“, kurze Wörter wie „Leap“) zählen erst, wenn außer dem Titel auch die Typzeile im Bild ist, oder bei überlappend ausgelegten Spalten ein sicher erkannter Titel einer anderen Karte knapp darunter linksbündig folgt. Bei einer Nahaufnahme nur der Titelleiste werden sie nicht gezählt. Zwei gleiche Länder in einer Spalte mit anderen Karten dazwischen zählen beide.
- **Abgeschnittene Titel** zählen nicht als andere Karte: „al Fortitude“ (Anfang von „Fungal“ verdeckt) wird nicht zu „Fortitude“. Eine Lesung in deutlich kleinerer Schrift als die übrigen Titel im Bild zählt erst nach einer zweiten Lesung. Sagas und ähnliche Karten, bei denen der Text direkt unter dem Titel beginnt, werden erkannt.
- Nach einem Tracking-Sprung, der sich nicht klären lässt (z. B. beim Drehen des Handys), gehen Karten, die währenddessen an falscher Stelle eingetragen wurden, in den bekannten gleichen Namens auf, wenn das für die meisten davon gilt.
- Beim Drehen des Handys verzerrt das Tracking manchmal die ganze Abbildung: Die Karten wären auf dem Tisch plötzlich halb oder doppelt so groß wie bisher. Solche Bilder ordnet die App keiner Stelle zu und zählt aus ihnen nichts. Echtes Zoomen stört nicht, denn dabei wachsen auch die Titel im Bild.
- Im Stapel-Modus zählt eine Karte nicht doppelt, wenn sie nur geradegerückt wird, die Erkennung kurz eine andere Karte liest oder die eben weggezogene Karte noch im Bild ist. Verwackelte Bilder allein lösen keinen Kartenwechsel aus, ebenso wenig das Nachrutschen einer Karte, die schon beim Hinlegen gezählt wurde.
- Die Liste lässt sich immer von Hand korrigieren.
- Kartendaten von Scryfall. Magic: The Gathering ist eine Marke von Wizards of the Coast. Diese App steht in keiner Verbindung zu Wizards of the Coast, Scryfall oder Moxfield.


### Stapelmodus prüfen

Unter ⚙ ist „Stapel: Abziehen verfolgen (experimentell)“ standardmäßig aktiv.
Ausschalten stellt die bisherige Stapellogik und OCR wieder her. Beim Umschalten
beginnt die Erfassung der aktuellen Karte von vorn. Die Liste bleibt erhalten.
Für den Vergleich am besten vor dem ersten Scan umschalten.

Zwei stabile Lesungen reichen für klare Titel. Bei niedriger Sicherheit sind
drei nötig. Liegt eine passende Kartenkontur vor, versucht die OCR bei Bedarf
zusätzlich einen perspektivisch korrigierten Titelausschnitt. Der Bildvergleich
prüft nur den Wechsel des Motivs. Er bestimmt keinen Kartennamen. Ein schneller
Wechsel zwischen identischen Karten ohne sichtbare Bewegung kann fehlen.
Bei schwacher Textur, Reflexionen oder einer Bewegung des ganzen Stapels
kann die Zuordnung scheitern.

Mit laufendem Vite-Server auf Port 5173, lokalem OpenCV aus
`node scripts/copy-vendor.mjs`, Python Playwright und Chromium:

```sh
python tests/e2e/stack-motion.py 17
python tests/e2e/stack-motion.py 737
```

Der Test vergleicht den alten Zähler, den neuen mit Bewegungsdaten allein
und den neuen mit zusätzlichem Bildvergleich an denselben Bildern.
Die Titel sind vorgegeben. Zeitangaben beziehen sich auf die Aufnahmezeit
der bestätigenden Lesung bei 10 Bildern pro Sekunde. Die zwei schwierigen
Fälle simulieren einen zeitweise fehlenden Titel und niedrige OCR-Sicherheit.

Separater Zuschnittvergleich mit dem Originalvideo aus Release `videoupload`,
FFmpeg, Python OpenCV, NumPy und Tesseract mit englischem Wörterbuch:

```sh
python tests/e2e/strip-benchmark.py VID20261206205821.mp4 15
python tests/e2e/strip-benchmark.py VID20261206205821.mp4 70
```

Hier sind die Titellagen manuell markiert. Die beiden Ausschnitte aus derselben
Aufnahme prüfen weder die automatische Konturerkennung noch die Deckliste.
