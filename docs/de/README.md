# ioBroker.nibe-rest-api

**[English version](../../README.md)**

Liest und schreibt Datenpunkte von NIBE-Wärmepumpen der S-Serie über deren lokale REST API. Eine Cloud ist nicht nötig.

Dies ist ein Fork von [maxik690/ioBroker.nibe-rest-api](https://github.com/maxik690/ioBroker.nibe-rest-api) mit Korrekturen beim Schreiben, bei der Fehlerbehandlung und bei der Sicherheit. Das npm-Paket `iobroker.nibe-rest-api` enthält das Original, nicht diesen Fork.

## Voraussetzungen

- NIBE S-Serie ab Firmware 4.6.4. Das Original wurde mit einer S1155 entwickelt. Das Auslesen ist außerdem mit einer S1255-6 bestätigt.
- Node.js 20, js-controller 6.0.11 und Admin 7.6.20, jeweils oder neuer

## Installation

1. Aktiviere an der Wärmepumpe die lokale REST API (meist Menü 7.5.15) und notiere Adresse, Benutzername und Passwort. Wähle „nur lesen“, wenn du nichts schreiben möchtest.
2. Lege ein ioBroker-Backup an.
3. Aktiviere im ioBroker-Admin den Expertenmodus und installiere den Adapter über die eigene URL: `https://github.com/Xells1984/ioBroker.nibe-rest-api`
4. Lege eine Instanz an, trage die Verbindungsdaten ein und speichere.
5. Öffne die Einstellungen erneut, klicke auf „Punkte suchen“, wähle die benötigten Punkte aus und speichere.
6. Empfohlen: Übernimm den Zertifikats-Fingerabdruck aus dem Log in die Einstellungen.

## Einstellungen

### Verbindung

- **Adresse und Port:** IP-Adresse der Wärmepumpe, Port normalerweise 8443. Gib ihr im Router am besten eine feste IP.
- **Benutzername und Passwort:** Zugangsdaten der lokalen REST API. Gib das Passwort nach einem Update von 0.0.3 oder 0.1.0 neu ein.
- **Basic-Auth-Hash:** Alternative zu Benutzername und Passwort (`Benutzername:Passwort` als Base64). Normalerweise nicht nötig.
- **Intervall der Komplettabfrage:** Abstand, in dem alle aktiven Punkte gelesen werden. Standard: 1800 Sekunden, möglich sind 10 Sekunden bis 24 Stunden.
- **Schreibsperre:** Mindestabstand zwischen zwei Schreibvorgängen auf denselben Punkt. Standard: 120 Sekunden, `0` schaltet sie ab.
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
- **Suche und Filter:** Schränken nur die Anzeige ein. „Alle auswählen“ und „Alle abwählen“ gelten für die gefilterten Punkte.
- **Aktiv:** Legt einen Datenpunkt an. **Achtung:** Abwählen löscht ihn samt Aufzeichnungseinstellungen.
- **Schreibbar:** Der Wert lässt sich aus ioBroker ändern, sofern die REST API das Schreiben erlaubt.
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

- `devices.<Gerät>.aidMode` und `devices.<Gerät>.smartMode`
- `devices.<Gerät>.product.*`
- `devices.<Gerät>.points.readOnly.<Bezeichnung>`
- `devices.<Gerät>.points.writable.<Bezeichnung>`
- `devices.<Gerät>.notifications.activeCount` und `.json`

`<Gerät>` ist der Anzeigename oder die Seriennummer. Haben mehrere Punkte dieselbe Bezeichnung, wird die Punkt-ID angehängt.

### Bedeutung der Datenpunkte

Eine eigene Liste aller REST-Datenpunkte von NIBE ist uns nicht bekannt. Die API liefert Bezeichnung, Einheit und Grenzwerte aber selbst mit, teils auch eine Beschreibung. Welche Punkte es gibt, hängt von Modell, Zubehör und Firmware ab.

Zu fast jedem Punkt gehört ein Modbus-Register. Es steht in der Beschreibung des Datenpunkts, z. B. `Modbus register: 1 (input)`. Damit findest du den Punkt in den Modbus-Unterlagen von NIBE:

- [Technische Information Modbus S-Serie (PDF, Englisch, Ausgabe TIF EN 2512 von 2025)](https://headless.nibe.eu/download/18.470e436e196f70c9e6dd06/1749631945847/Technical%20information%20Modbus%20S-Series.pdf) mit den wichtigsten Registern. Eine feste Übersichtsseite dafür gibt es bei NIBE offenbar nicht. Ist der Link veraltet, suche nach der Dokumentnummer `M12676EN`.
- Vollständige Liste deiner Anlage: USB-Stick an der Wärmepumpe einstecken, Menü 7.5.9 öffnen und „Alle Register exportieren“ wählen. Du erhältst eine CSV-Datei, die genau zu deiner Firmware passt.
- [NIBE-Handbücher](https://www.nibe.eu/de-de/support/handbuecher) für alle Modelle, ohne das Modbus-Dokument
- [Änderungen der Firmware (PDF, Englisch)](https://www.nibe.eu/webdav/files/myuplink_changelog/nibe-n.pdf)

**Achtung:** Punkt-ID und Modbus-Register sind verschiedene Nummern. Die Außentemperatur (BT1) hat z. B. die Punkt-ID 4, aber das Modbus-Register 1. Input- und Holding-Register werden getrennt gezählt. Modbus muss dafür nicht aktiviert sein.

### Aufzeichnungen zuletzt einrichten

Bis zur ersten gespeicherten Punktsuche heißt der Ordner wie die Seriennummer, danach wie das Gerät. Ändert sich der Ordner, werden die Datenpunkte neu angelegt. Führe deshalb zuerst die Punktsuche aus, wähle die Punkte und lege den Anzeigenamen fest. Richte erst danach Skripte und Aufzeichnungen ein.

### Verbindungsabbruch

Ist die Wärmepumpe nicht erreichbar, steht `info.connection` auf `false`, und der Adapter versucht es jede Minute erneut. Denselben Fehler schreibt er nur einmal ins Log. Lehnt die Wärmepumpe dagegen die Anmeldung ab, wartet er bis zur nächsten Komplettabfrage.

## Werte schreiben

- Zahlen müssen innerhalb der Grenzen liegen, die die Wärmepumpe meldet. Leere Werte werden abgelehnt.
- Schalter akzeptieren nur `true`, `false`, `1` und `0`.
- Schlägt das Schreiben fehl oder übernimmt die Wärmepumpe den Wert nicht, erscheint wieder der letzte echte Wert, und im Log steht eine Meldung.
- Behalte die Schreibsperre bei. Häufiges Schreiben kann den Speicher der Wärmepumpe abnutzen.

## Zugangsdaten und Updates

- Die Einstellungen liegen in der Objektdatenbank von ioBroker (`system.adapter.nibe-rest-api.<Instanz>`), nicht in den Dateien des Adapters. Sie bleiben bei Updates erhalten und werden erst mit der Instanz gelöscht.
- Passwort und Basic-Auth-Hash sind mit dem Schlüssel deiner ioBroker-Installation verschlüsselt. Dieser liegt in derselben Datenbank und in jedem Backup. Bewahre Backups daher sicher auf.
- Gib Port 8443 der Wärmepumpe nie ins Internet frei.

## Problemlösung

| Problem | Lösung |
| --- | --- |
| Anmeldung schlägt nach einem Update von 0.0.3 fehl | Zugangsdaten neu eingeben und speichern. |
| „Certificate fingerprint does not match“ | Das Zertifikat hat sich geändert, z. B. nach einem Firmware-Update. Prüfe die Adresse und übernimm dann den neuen Fingerabdruck aus dem Log. |
| „out of range“ beim Schreiben | Der Wert liegt außerhalb der gemeldeten Grenzen. Es wurde nichts geschrieben. |
| Wert springt nach dem Schreiben zurück | Die Wärmepumpe hat ihn nicht übernommen. Prüfe, ob die REST API schreiben darf. |

## Danke

Herzlichen Dank an Maximilian Kramer ([maxik690](https://github.com/maxik690)). Er hat den [ursprünglichen Adapter](https://github.com/maxik690/ioBroker.nibe-rest-api) entwickelt und als Open Source veröffentlicht. Ohne seine Arbeit gäbe es diesen Fork nicht.

## Einsatz von KI

Dieses Projekt wurde mit Unterstützung künstlicher Intelligenz entwickelt. Das Original entstand mit Hilfe von OpenAI Codex. Die Korrekturen, Tests, Übersetzungen, Anleitungen und das Symbol dieses Forks wurden größtenteils mit Claude (Anthropic) im Auftrag des Betreuers erstellt. Die Tests laufen automatisch, eine unabhängige Prüfung gab es nicht. Die Nutzung erfolgt auf eigenes Risiko.

## Marken und Haftung

Dies ist ein unabhängiges Community-Projekt. Es steht in keiner Verbindung zu NIBE AB oder deren verbundenen Unternehmen und wird von ihnen weder unterstützt noch geprüft. NIBE und andere Produktnamen sind Marken ihrer jeweiligen Inhaber und werden nur genannt, um die Kompatibilität zu beschreiben.

Das Schreiben von Werten ändert Einstellungen deiner Heizung. Falsche Werte können den Betrieb beeinträchtigen. Die Software wird ohne jede Gewährleistung bereitgestellt.

## Lizenz

[MIT](../../LICENSE). Die Lizenzen der enthaltenen Bibliotheken stehen in [THIRD_PARTY_LICENSES.md](../../admin/THIRD_PARTY_LICENSES.md).
