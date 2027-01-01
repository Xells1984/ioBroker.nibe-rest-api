# ioBroker.nibe-rest-api

**[English version](../../README.md)**

Liest und schreibt Datenpunkte von NIBE-Wärmepumpen der S-Serie über deren lokale REST API. Eine Cloud ist nicht nötig.

Dies ist ein Fork von [maxik690/ioBroker.nibe-rest-api](https://github.com/maxik690/ioBroker.nibe-rest-api) mit Korrekturen beim Schreiben, bei der Fehlerbehandlung und bei der Sicherheit. Das npm-Paket `iobroker.nibe-rest-api` enthält das Original, nicht diesen Fork.

## Voraussetzungen

- NIBE S-Serie ab Firmware 4.6.4. Das Original wurde mit einer S1155 entwickelt.
- Node.js 20, js-controller 6.0.11 und Admin 7.6.20, jeweils oder neuer

## Installation

1. Aktiviere an der Wärmepumpe die lokale REST API (meist Menü 7.5.15) und notiere Adresse, Benutzername und Passwort. Wähle „nur lesen“, wenn du nichts schreiben möchtest.
2. Lege ein ioBroker-Backup an.
3. Aktiviere im ioBroker-Admin den Expertenmodus und installiere den Adapter über die eigene URL: `https://github.com/Xells1984/ioBroker.nibe-rest-api`
4. Lege eine Instanz an, trage die Verbindungsdaten ein und speichere.
5. Öffne die Einstellungen erneut, klicke auf „Punkte suchen“, wähle die benötigten Punkte aus und speichere.
6. Empfohlen: Übernimm den Zertifikats-Fingerabdruck aus dem Log in die Einstellungen.

## Einstellungen

- **Benutzername und Passwort:** Zugangsdaten der lokalen REST API. Gib das Passwort nach einem Update von 0.0.3 neu ein.
- **Basic-Auth-Hash:** Alternative zu Benutzername und Passwort. Normalerweise nicht nötig.
- **Intervall der Komplettabfrage:** Abstand, in dem alle Punkte gelesen werden (Standard: 1800 Sekunden).
- **Eigene Abfrageintervalle:** Profile mit kürzerem Abstand (mindestens 5 Sekunden) für einzelne Punkte.
- **Schreibsperre:** Mindestabstand zwischen zwei Schreibvorgängen auf denselben Punkt (Standard: 120 Sekunden, `0` schaltet sie ab).
- **TLS-Zertifikatsfehler ignorieren:** Nötig, weil die Wärmepumpe ein selbst signiertes Zertifikat verwendet.
- **Zertifikats-Fingerabdruck:** Wenn gesetzt, werden Zugangsdaten nur an das Gerät mit genau diesem Zertifikat gesendet.
- **Benachrichtigungen abrufen:** Liest aktive Alarme und stellt sie als JSON bereit.

## Datenpunkte

- `devices.<Gerät>.aidMode` und `devices.<Gerät>.smartMode`
- `devices.<Gerät>.product.*`
- `devices.<Gerät>.points.readOnly.<Bezeichnung>`
- `devices.<Gerät>.points.writable.<Bezeichnung>`
- `devices.<Gerät>.notifications.activeCount` und `.json`

`<Gerät>` ist der Anzeigename oder die Seriennummer. Haben mehrere Punkte dieselbe Bezeichnung, wird die Punkt-ID angehängt.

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
