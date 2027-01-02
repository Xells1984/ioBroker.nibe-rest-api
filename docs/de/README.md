<img src="../../admin/nibe-rest-api.png" width="96" alt="">

# ioBroker.nibe-rest-api

**[English version](../../README.md)**

Liest und schreibt Datenpunkte von [NIBE](https://www.nibe.eu)-Wärmepumpen der S-Serie über deren lokale REST API. Eine Cloud ist nicht nötig.

Dies ist ein Fork von [maxik690/ioBroker.nibe-rest-api](https://github.com/maxik690/ioBroker.nibe-rest-api) mit Korrekturen beim Schreiben, bei der Fehlerbehandlung und bei der Sicherheit. Das npm-Paket `iobroker.nibe-rest-api` enthält das Original, nicht diesen Fork.

## Voraussetzungen

- NIBE S-Serie ab Firmware 4.6.4. Das Original wurde mit einer S1155 entwickelt. Lesen und Schreiben sind außerdem mit einer S1255-6 bestätigt.
- SMO S40: hat die lokale REST API und sollte funktionieren, wurde mit diesem Adapter aber noch nicht getestet.
- Nicht unterstützt: SMO 20, SMO 40 (ohne „S“) und die F-Serie, denn sie haben keine lokale REST API.
- Node.js 22, js-controller 6.0.11 und Admin 7.6.20, jeweils oder neuer. Automatisch getestet wird mit Node.js 22, 24 und 26.

## Installation

1. Aktiviere an der Wärmepumpe die lokale REST API (meist Menü 7.5.15) und notiere Adresse, Benutzername und Passwort. Wähle „nur lesen“, wenn du nichts schreiben möchtest.
2. Lege ein ioBroker-Backup an.
3. Aktiviere im ioBroker-Admin den Expertenmodus und installiere den Adapter über die eigene URL: `https://github.com/Xells1984/ioBroker.nibe-rest-api`
4. Lege eine Instanz an, trage die Verbindungsdaten ein und speichere.
5. Öffne die Einstellungen erneut, klicke auf „Punkte suchen“, wähle die benötigten Punkte aus und speichere.
6. Empfohlen: Übernimm den Zertifikats-Fingerabdruck aus dem Log in die Einstellungen.

### Aktualisieren

Lege ein Backup an und installiere den Adapter erneut über dieselbe eigene URL. Updates werden nicht automatisch angeboten, weil dieser Fork nicht im ioBroker-Repository steht. Einstellungen, Zugangsdaten und Datenpunkte bleiben erhalten. Prüfe danach, ob die Instanz die neue Version zeigt und `info.connection` auf `true` steht.

## Einstellungen

### Verbindung

- **Adresse und Port:** IP-Adresse der Wärmepumpe, Port normalerweise 8443. Gib ihr im Router am besten eine feste IP.
- **Benutzername und Passwort:** Zugangsdaten der lokalen REST API. Gib das Passwort nach einem Update von 0.0.3 oder 0.1.0 neu ein.
- **Basic-Auth-Hash:** Alternative zu Benutzername und Passwort (`Benutzername:Passwort` als Base64). Normalerweise nicht nötig.
- **Intervall der Komplettabfrage:** Abstand, in dem alle aktiven Punkte gelesen werden. Standard: 1800 Sekunden, möglich sind 10 Sekunden bis 24 Stunden.
- **Schreibsperre:** Mindestabstand zwischen zwei Schreibvorgängen auf denselben Punkt. Standard: 120 Sekunden, `0` schaltet sie ab.
- **Schreiben nur für freigegebene Punkte erlauben:** Schutz vor ungewollten Änderungen durch Skripte oder Visualisierungen. Ist die Option aktiv, lassen sich nur Punkte mit Haken bei *Schreibfreigabe* in der Punkteliste ändern. Notbetrieb und Smart Mode haben eine eigene Freigabe. Standard: aus.
- **Aktualisierung der Datenpunkte:**
  - *Nur bei Wertänderung* schreibt einen Datenpunkt nur, wenn sich der Wert ändert.
  - *Immer aktualisieren* setzt den Zeitstempel bei jeder Abfrage neu, z. B. für Aufzeichnungen in festen Abständen.
- **TLS-Zertifikatsfehler ignorieren:** Nötig, weil die Wärmepumpe ein selbst signiertes Zertifikat verwendet.
- **Benachrichtigungen abrufen:** Liest aktive Alarme und stellt Anzahl und Details als Datenpunkte bereit.
- **Zertifikats-Fingerabdruck:** Wenn gesetzt, werden Zugangsdaten nur an das Gerät mit genau diesem Zertifikat gesendet. Ist das Feld leer, steht der aktuelle Fingerabdruck nach dem Start im Log.

### Eigene Abfrageintervalle

Hier legst du Profile an, z. B. „Schnell“ mit 60 Sekunden (mindestens 5). In der Punkteliste weist du sie einzelnen Punkten zu. Diese werden dann zusätzlich zur Komplettabfrage gelesen. Halte die Zahl dieser Punkte klein, um die Wärmepumpe nicht unnötig zu belasten.

### Erkannte Punkte

- **Punkte suchen:** Liest alle Punkte der Wärmepumpe ein. Dafür muss die Instanz laufen.
- **Komplettabfrage (je Gerät):** Ohne Haken wird das Gerät gar nicht abgefragt.
- **Anzeige- / Ordnername:** Bestimmt den Ordner der Datenpunkte. **Achtung:** Bei einer Änderung wird der alte Ordner samt Aufzeichnungseinstellungen gelöscht.
- **Suche und Filter:** Schränken nur die Anzeige ein. Die Suche findet Wortteile, mehrere Wörter in beliebiger Reihenfolge, Punkt-IDs und Einheiten. „Alle auswählen“ und „Alle abwählen“ gelten für die gefilterten Punkte.
- **Aktiv:** Legt einen Datenpunkt an. **Achtung:** Abwählen löscht ihn samt Aufzeichnungseinstellungen.
- **Schreibbar:** Der Wert lässt sich aus ioBroker ändern, sofern die REST API das Schreiben erlaubt.
- **Schreibfreigabe:** Nur sichtbar, wenn „Schreiben nur für freigegebene Punkte erlauben“ aktiv ist. Nur Punkte mit diesem Haken lassen sich aus ioBroker ändern.
- **Intervallprofil:** Zusätzliche, häufigere Abfrage dieses Punkts.

### Zertifikats-Fingerabdruck übernehmen

1. Lass das Feld „Zertifikats-Fingerabdruck“ leer, aktiviere „TLS-Zertifikatsfehler ignorieren“ und speichere. Die Instanz startet neu.
2. Öffne im ioBroker-Admin den Bereich „Protokolle“ und suche nach `fingerprint`. Die Instanz muss mindestens die Protokollstufe „info“ haben.
3. Kopiere aus der Meldung `The TLS certificate is not verified. To pin it, enter this SHA-256 fingerprint ...` den Wert am Ende (32 Zahlenpaare mit Doppelpunkten).
4. Füge ihn in das Feld ein und speichere. „TLS-Zertifikatsfehler ignorieren“ kann aktiviert bleiben.
5. Prüfe, ob `info.connection` auf `true` steht. Die Meldung erscheint dann nicht mehr.

Zur Kontrolle kannst du den Wert auch direkt abfragen (IP anpassen):

```bash
openssl s_client -connect 192.168.0.100:8443 </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256
```

Ändert sich das Zertifikat, z. B. nach einem Firmware-Update, verbindet sich der Adapter nicht mehr und schreibt den neuen Fingerabdruck in die Fehlermeldung. Übernimm ihn nur, wenn du die Ursache kennst.

## Datenpunkte

Für jedes erkannte Gerät legt der Adapter einen eigenen Ordner an:

- `devices.<Gerät>.aidMode` und `devices.<Gerät>.smartMode`
- `devices.<Gerät>.product.*`
- `devices.<Gerät>.points.readOnly.<Bezeichnung>`
- `devices.<Gerät>.points.writable.<Bezeichnung>`
- `devices.<Gerät>.notifications.activeCount` und `.json`

`<Gerät>` ist der Anzeigename oder die Seriennummer. Haben mehrere Punkte dieselbe Bezeichnung, wird die Punkt-ID angehängt. Werte, die du in schreibbare Datenpunkte einträgst, sendet der Adapter an die lokale REST API.

### Bedeutung der Datenpunkte

Eine eigene Liste aller REST-Datenpunkte von NIBE ist uns nicht bekannt. Die API liefert Bezeichnung, Einheit und Grenzwerte aber selbst mit, teils auch eine Beschreibung. Welche Punkte es gibt, hängt von Modell, Zubehör und Firmware ab.

Zu fast jedem Punkt gehört ein Modbus-Register. Es steht in der Beschreibung des Datenpunkts, z. B. `Modbus register: 1 (input)`. Damit findest du den Punkt in den Modbus-Unterlagen von NIBE:

- [Technische Information Modbus S-Serie (PDF, Englisch, Ausgabe TIF EN 2512 von 2025)](https://headless.nibe.eu/download/18.470e436e196f70c9e6dd06/1749631945847/Technical%20information%20Modbus%20S-Series.pdf) mit den wichtigsten Registern. Eine feste Übersichtsseite dafür gibt es bei NIBE offenbar nicht. Ist der Link veraltet, suche nach der Dokumentnummer `M12676EN`.
- Vollständige Liste deiner Anlage: USB-Stick an der Wärmepumpe einstecken, Menü 7.5.9 öffnen und „Alle Register exportieren“ wählen. Du erhältst eine CSV-Datei, die genau zu deiner Firmware passt.
- [NIBE-Handbücher](https://www.nibe.eu/de-de/support/handbuecher) für alle Modelle, ohne das Modbus-Dokument
- [Änderungen der Firmware (PDF, Englisch)](https://www.nibe.eu/webdav/files/myuplink_changelog/nibe-n.pdf)

**Achtung:** Punkt-ID und Modbus-Register sind verschiedene Nummern. Die Außentemperatur (BT1) hat z. B. die Punkt-ID 4, aber das Modbus-Register 1. Input- und Holding-Register werden getrennt gezählt. Modbus muss dafür nicht aktiviert sein.

### Werte ohne Fühler

Punkte von Fühlern, die nicht angeschlossen sind, haben keinen Wert (`null`) und den Qualitätscode `0x82`. Nicht mehr aktualisierte Werte behalten den letzten Stand mit dem Qualitätscode `0x42`.

### Aufzeichnungen zuletzt einrichten

Bis zur ersten gespeicherten Punktsuche heißt der Ordner wie die Seriennummer, danach wie das Gerät. Ändert sich der Ordner, werden die Datenpunkte neu angelegt. Führe deshalb zuerst die Punktsuche aus, wähle die Punkte und lege den Anzeigenamen fest. Richte erst danach Skripte und Aufzeichnungen ein.

### Verbindungsabbruch

Ist die Wärmepumpe nicht erreichbar, steht `info.connection` auf `false`, und der Adapter versucht es nach einer Minute erneut, später in Abständen von bis zu 5 Minuten. Denselben Fehler schreibt er nur einmal ins Log. Lehnt die Wärmepumpe dagegen die Anmeldung ab, wartet er bis zur nächsten Komplettabfrage.

## Werte schreiben

- Zahlen müssen innerhalb der Grenzen liegen, die die Wärmepumpe meldet. Leere Werte werden abgelehnt.
- Schalter sind meist Zahlen mit den Werten `0` und `1`. Sie nehmen auch `true` und `false` an.
- Uhrzeiten schreibst du als Text, z. B. `01:30`. Manche Firmware übernimmt sie möglicherweise nicht, dann steht eine Warnung im Log.
- Schlägt das Schreiben fehl oder übernimmt die Wärmepumpe den Wert nicht, erscheint wieder der letzte echte Wert, und im Log steht eine Meldung.
- Empfohlen: Aktiviere „Schreiben nur für freigegebene Punkte erlauben“ und gib nur die Punkte frei, die du wirklich aus ioBroker ändern möchtest.
- Behalte die Schreibsperre bei. Häufiges Schreiben kann den Speicher der Wärmepumpe abnutzen.
- Stelle die REST API an der Wärmepumpe auf „nur lesen“, wenn du nichts schreiben möchtest.

## Zugangsdaten und Updates

- Die Einstellungen liegen in der Objektdatenbank von ioBroker (`system.adapter.nibe-rest-api.<Instanz>`), nicht in den Dateien des Adapters. Sie bleiben bei Updates erhalten und werden erst mit der Instanz gelöscht.
- Passwort und Basic-Auth-Hash sind mit dem Schlüssel deiner ioBroker-Installation verschlüsselt. Dieser liegt in derselben Datenbank und in jedem Backup. Bewahre Backups daher sicher auf.
- Gib Port 8443 der Wärmepumpe nie ins Internet frei.

## Problemlösung

| Problem | Lösung |
| --- | --- |
| Anmeldung schlägt nach einem Update von 0.0.3 oder 0.1.0 fehl | Zugangsdaten neu eingeben und speichern. |
| „Certificate fingerprint does not match“ | Das Zertifikat hat sich geändert, z. B. nach einem Firmware-Update. Prüfe die Adresse und übernimm dann den neuen Fingerabdruck aus dem Log. |
| „Connection timeout“, obwohl Adresse und Zugangsdaten stimmen | Die lokale REST API der Wärmepumpe kann vorübergehend blockiert sein. Halte die Instanz 5 Minuten an. Hilft das nicht, schalte die REST API in Menü 7.5.15 aus und wieder ein. |
| „writing is not released“ | Die Option „Schreiben nur für freigegebene Punkte erlauben“ ist aktiv. Setze beim Punkt den Haken in der Spalte „Schreibfreigabe“. |
| „out of range“ beim Schreiben | Der Wert liegt außerhalb der gemeldeten Grenzen. Es wurde nichts geschrieben. |
| „HTTP 403“ beim Schreiben | Die lokale REST API steht vermutlich auf „nur lesen“. Prüfe Menü 7.5.15 an der Wärmepumpe. |
| Wert springt nach dem Schreiben zurück | Die Wärmepumpe hat ihn nicht übernommen. Prüfe, ob die REST API schreiben darf. |

### Logs weitergeben

- Der Adapter zeigt in seinen Meldungen nur die letzten drei Stellen der Seriennummer. Meldungen von ioBroker selbst und der Objektbaum können die vollständige Nummer enthalten. Prüfe Logs und Screenshots, bevor du sie veröffentlichst.
- Verbindungsfehler zeigen, wie das Zertifikat geprüft wird: `fingerprint checked` (Fingerabdruck geprüft, empfohlen), `not verified` (kein Fingerabdruck eingetragen) oder `strict` (nur offiziell vertrauenswürdige Zertifikate).

## Entwicklung

```bash
npm ci
npm run check
npm run lint
npm test
npm run build
```

## Original und Danksagung

Herzlichen Dank an Maximilian Kramer ([maxik690](https://github.com/maxik690)). Er hat den [ursprünglichen Adapter](https://github.com/maxik690/ioBroker.nibe-rest-api) entwickelt und als Open Source veröffentlicht. Ohne seine Arbeit gäbe es diesen Fork nicht.

Das Originalprojekt dankt Matthias Kleine von haus-automatisierung.com für Inspiration und wertvolle Hinweise rund um ioBroker und andere Themen der Hausautomatisierung.

Die Home-Assistant-Projekte [nibe-smo-mqtt-bridge](https://github.com/whatsinabyte/nibe-smo-mqtt-bridge), [ha-nibe-local-rest-api](https://github.com/haladam/ha-nibe-local-rest-api) und [HA-Nibe-Local-REST-API](https://github.com/AndiHOK91/HA-Nibe-Local-REST-API) haben Eigenheiten der NIBE-Schnittstelle dokumentiert, die bei Korrekturen dieses Adapters geholfen haben. Code wurde daraus nicht übernommen.

## Einsatz von KI

Dieses Projekt wurde mit Unterstützung künstlicher Intelligenz entwickelt. Das Original entstand mit Hilfe von OpenAI Codex. Die Korrekturen, Tests, Übersetzungen, Anleitungen und das Symbol dieses Forks wurden größtenteils mit Claude (Anthropic) im Auftrag des Betreuers erstellt. Die Tests laufen automatisch, eine unabhängige Prüfung gab es nicht. Die Nutzung erfolgt auf eigenes Risiko.

## Änderungsverlauf

### 0.1.12 (02.01.2027)

- Die Suche in den Einstellungen findet wieder alle Punkte: NIBE verwendet in langen Wörtern unsichtbare Trennzeichen, deshalb wurde z. B. `Venti` nicht gefunden
- Die Suche findet auch mehrere Wörter in beliebiger Reihenfolge und ignoriert Akzente
- Klare Meldung, wenn kein Punkt zu Suche und Filtern passt
- Schreiben mit einer S1255-6 bestätigt

### 0.1.11 (01.01.2027)

- Neue Option: Schreiben nur für freigegebene Punkte erlauben
- Die Seriennummer der Wärmepumpe wird in Logmeldungen und in `info.lastError` gekürzt
- Fehlermeldungen zeigen, ob das Zertifikat über den Fingerabdruck geprüft wird, vorher stand dort missverständlich `tls=ignore`
- Werte, die der Adapter selbst ablehnt, z. B. wegen der Schreibsperre, lösen keine Anfrage an die Wärmepumpe mehr aus

### 0.1.10 (01.01.2027)

- Neustarts schonen die Wärmepumpe: Eine laufende Anfrage wird vor dem Stoppen beendet, die erste Anfrage kommt 3 Sekunden nach dem Start
- Bei Verbindungsabbruch wächst der Abstand zwischen den Versuchen auf bis zu 5 Minuten

### 0.1.9 (01.01.2027)

- Nicht angeschlossene Fühler haben keinen Wert mehr statt -3276,8
- Uhrzeiten und Daten werden angezeigt (vorher leer), Uhrzeiten lassen sich schreiben, z. B. `01:30`
- Schalter, die als Zahl von 0 bis 1 gemeldet werden, nehmen `true` und `false` an
- Bekannte Fehler in den Angaben der Firmware korrigiert: **PV-Leistung (Punkt 29258) war 100-fach zu hoch**, maximale Verdichterfrequenz (259) 100-fach zu niedrig, Mindestwert der Stopptemperatur für die periodische Brauchwassererhöhung (3702) 5,5 statt 55 °C
- Anfragen werden nacheinander gesendet, weil gleichzeitige Anfragen die Verbindung stören können
- Notbetrieb und Smart Mode werden auch in der Schreibweise gesendet, die manche Firmware erwartet
- Einstellungsseite in alle Sprachen von ioBroker übersetzt
- **Node.js 22 oder neuer ist erforderlich**

### 0.1.8 (01.01.2027)

- Eine unerwartete Antwort ohne Geräteliste wird als Fehler gemeldet und nicht mehr als erfolgreiche Verbindung
- Ein Anzeigename mit Punkt am Ende hält die Abfrage nicht mehr an
- Einstellungsseite: Leerzeichen im Anzeigenamen lassen sich eintippen, eine fehlgeschlagene Punktsuche wird als Fehler angezeigt
- Ein geschriebener Wert bleibt stehen, wenn nur das Zurücklesen scheitert, vorher erschien der alte Wert
- Alte Alarme und nicht mehr aktualisierte Datenpunkte werden mit einem Qualitätscode markiert
- Einstellungsseite: Ein durch ein Firmware-Update geänderter Gerätename ändert den Ordner nicht mehr, das Intervall der Komplettabfrage lässt sich löschen und neu eintippen
- Unbenutzte Funktionen entfernt, Anleitung um Aktualisierung und getestete Node.js-Versionen ergänzt

### 0.1.7 (01.01.2027)

- Klarer Hinweis, wenn die Wärmepumpe das Schreiben ablehnt, weil die lokale REST API auf „nur lesen“ steht (HTTP 403)
- Anleitung: Angaben zu SMO S40 und SMO 40 ergänzt

### 0.1.6 (01.01.2027)

- Ein einzelner fehlerhafter Punkt meldet die Verbindung nicht mehr als getrennt
- Einstellungsseite: Änderungen während einer laufenden Punktsuche bleiben erhalten
- Einstellungsseite: Harmlose Browsermeldungen ersetzen nicht mehr die Seite samt ungespeicherten Einstellungen
- Einstellungsseite: Alte `http://`-Adressen werden auf `https://` umgestellt
- Bibliotheken und Entwicklungswerkzeuge aktualisiert, überholte Konfiguration entfernt
- Deutsche Anleitung vervollständigt

### 0.1.5 (01.01.2027)

- Modbus-Register in der Beschreibung jedes Datenpunkts, Link zur offiziellen NIBE-Liste auf der Einstellungsseite
- Neue Adapterbeschreibung, Erklärung zur Bedeutung der Datenpunkte
- Einstellungsseite: Getippte IP-Adressen werden nicht mehr verändert, ganze URLs lassen sich einfügen
- Einstellungsseite: Eine leere oder unvollständige Punktsuche entfernt keine ausgewählten Punkte mehr, zu kurze Intervalle werden korrigiert
- Einstellungsseite: Fehlermeldungen werden nicht als HTML ausgeführt
- Bei Verbindungsabbruch versucht es der Adapter jede Minute erneut, aktualisiert `info.connection` und protokolliert den Fehler nur einmal
- Ein gerade geschriebener Wert wird nicht mehr von einer älteren Einzelabfrage überschrieben
- Die Schreibsperre wird aufgehoben, wenn die Wärmepumpe die Anfrage ablehnt
- Änderungen der Systemuhr blockieren Abfragen und Schreiben nicht mehr
- Gesamtzeitlimit für Anfragen, unerwartete Antworten werden abgelehnt
- Schreibbare Zahlen verwenden die Rolle `level`

### 0.1.4 (01.01.2027)

- Neues Symbol ohne NIBE-Logo
- Lizenztexte der enthaltenen Bibliotheken liegen dem Paket bei
- Hinweise zu Marken, Lizenzen und zum Einsatz von KI
- Unbenutzte Dateien und Texte entfernt

### 0.1.3 (01.01.2027)

- Erklärungen zu allen Optionen auf der Einstellungsseite (Deutsch und Englisch), ausführlichere Anleitung

### 0.1.2 (01.01.2027)

- Fehlgeschlagene Einzelabfragen halten ihr Intervall ein und blockieren andere Punkte nicht mehr
- Eine ältere Komplettabfrage überschreibt keinen gerade geschriebenen Wert mehr
- Die Schreibsperre bleibt aktiv, wenn das Ergebnis eines Schreibvorgangs unklar ist
- Leere, unerwartete und sehr lange Antworten werden verarbeitet, fehlende Benachrichtigungen beeinflussen den Verbindungsstatus nicht mehr
- Datenpunkte behalten ihren Pfad, wenn die Wärmepumpe eine Bezeichnung ändert, eigene Namen bleiben erhalten
- Geräte mit gleichem Namen verwenden getrennte Ordner
- Ein ungültiger Zertifikats-Fingerabdruck wird gemeldet statt ignoriert
- Gespeicherte Zugangsdaten werden nur zusammen mit den gespeicherten Verbindungseinstellungen verwendet
- Warnung, wenn ein Wert nicht geschrieben werden kann, weil die Wärmepumpe noch nicht erreicht wurde
- Das Intervall der Komplettabfrage ist auf 24 Stunden begrenzt

### 0.1.1 (01.01.2027)

- Passwort und Basic-Auth-Hash werden verschlüsselt gespeichert. Vorher wurde das Passwort im Klartext gespeichert und dadurch unbrauchbar, weil ioBroker es zu entschlüsseln versuchte
- Vollständige deutsche Übersetzung der Einstellungsseite, neue Anleitungen (Deutsch und Englisch)
- Einstellungsseite: bessere Darstellung auf dem Handy

### 0.1.0 (01.01.2027)

- Werte werden vor dem Schreiben geprüft: Grenzen, leere Werte, Schalter und Betriebsarten
- Fehlgeschlagene Schreibvorgänge verursachen keinen unbehandelten Fehler mehr, der letzte echte Wert wird wiederhergestellt
- Erkennung von Schreibvorgängen, die bestätigt, aber nicht übernommen wurden
- Ein Verbindungsabbruch während einer Antwort hält die Abfrage nicht mehr an
- In einer Antwort fehlende Punkte werden markiert statt gelöscht
- Schreibsperre: `0` schaltet sie ab, gleichzeitige Schreibvorgänge umgehen sie nicht mehr
- Sicherheit: optionale Prüfung des Zertifikats per Fingerabdruck
- Sicherheit: Gespeicherte Zugangsdaten gehen nur an die eingetragene Adresse und nur über https
- Verarbeitung von Einstellungsänderungen entfernt, die bis zum Neustart das noch verschlüsselte Passwort verwendete
- Automatische Tests lauffähig gemacht und erweitert

### 0.0.3 (21.03.2026)

- (Maximilian Kramer) kleinere Versionserhöhung

### 0.0.2 (21.03.2026)

- (Maximilian Kramer) erste Veröffentlichung

## Marken und Haftung

Dies ist ein unabhängiges Community-Projekt. Es steht in keiner Verbindung zu NIBE AB oder deren verbundenen Unternehmen und wird von ihnen weder unterstützt noch geprüft. NIBE und andere Produktnamen sind Marken ihrer jeweiligen Inhaber und werden nur genannt, um die Kompatibilität zu beschreiben.

Das Schreiben von Werten ändert Einstellungen deiner Heizung. Falsche Werte können den Betrieb beeinträchtigen. Die Software wird ohne jede Gewährleistung bereitgestellt.

## Lizenz

Dieser Fork und das Original stehen unter der MIT-Lizenz. Kurz gesagt: Du darfst die Software frei nutzen, ändern und weitergeben, auch kommerziell. Urheberhinweis und Lizenztext müssen dabei erhalten bleiben, und es gibt keine Gewährleistung. Verbindlich ist allein der englische Originaltext:

MIT License

Copyright (c) 2026 Maximilian Kramer <maxi_kramer@web.de>  
Copyright (c) 2027 Xells1984 <https://github.com/Xells1984>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Lizenzen enthaltener Bibliotheken

Die Lizenzen der Bibliotheken, die in der Einstellungsseite enthalten sind, stehen in [THIRD_PARTY_LICENSES.md](../../admin/THIRD_PARTY_LICENSES.md).
