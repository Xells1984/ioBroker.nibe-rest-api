![Logo](admin/nibe-rest-api-wide.png)

# ioBroker.nibe-rest-api

**[Deutsche Anleitung](docs/de/README.md)**

Read and write data points of NIBE S-series heat pumps via their local REST API. No cloud connection is required.

This is a fork of [maxik690/ioBroker.nibe-rest-api](https://github.com/maxik690/ioBroker.nibe-rest-api) with fixes for writing, error handling and security. The npm package `iobroker.nibe-rest-api` contains the original, not this fork.

## Requirements

- NIBE S-series with firmware 4.6.4 or newer. The original was developed with a S1155.
- Node.js 20, js-controller 6.0.11 and admin 7.6.20 or newer

## Installation

1. Enable the local REST API on the heat pump (usually menu 7.5.15) and note address, username and password. Select read-only if you do not need to write.
2. Create an ioBroker backup.
3. In ioBroker admin, enable the expert mode and install the adapter from a custom URL: `https://github.com/Xells1984/ioBroker.nibe-rest-api`
4. Create an instance, enter the connection settings and save.
5. Open the settings again, click "Refresh discovery", select the required points and save.
6. Recommended: copy the certificate fingerprint from the log to the settings.

## Configuration

- `Username` and `Password`: Used for HTTP Basic authentication. Enter the password again when updating from 0.0.3.
- `Basic auth hash`: Optional alternative to username/password. If set, it is sent directly after `Basic `. Stored encrypted since 0.1.0. If you update from an older version, enter it again.
- `Poll interval`: Interval of the complete poll in seconds (default 1800). Use custom poll intervals for single points that are needed more often.
- `Write lock interval`: Minimum time in seconds between two writes to the same point (default 120, `0` disables it).
- `Custom poll intervals`: Profiles with a shorter interval (at least 5 seconds) for single points.
- `Ignore TLS certificate errors`: Helpful for local/self-signed HTTPS certificates.
- `Certificate fingerprint`: Optional, recommended. Only the device with this SHA-256 fingerprint is accepted, and credentials are not sent to any other device. While certificate errors are ignored and no fingerprint is set, the adapter logs the current fingerprint after startup.
- `Fetch notifications`: Reads active alarms and exposes them as JSON.

## Object structure

The adapter creates one channel per detected device:

- `devices.<serial>.aidMode`
- `devices.<serial>.smartMode`
- `devices.<serial>.product.*`
- `devices.<serial>.points.readOnly.<title>`
- `devices.<serial>.points.writable.<title>`
- `devices.<serial>.notifications.activeCount`
- `devices.<serial>.notifications.json`

Writable values from the NIBE API are exposed as writable ioBroker states. Writing to those states sends the change back to the local REST API.

`<serial>` is replaced by the display name of the device, if one is configured. If several points have the same title, the point ID is appended.

## Writing values

- Numeric points only accept numbers within the limits reported by the heat pump. Empty values and booleans are rejected.
- Switches only accept `true`, `false`, `1` and `0`.
- If a write fails or is ignored by the heat pump, the state is set back to the last known real value and a message is logged.
- Keep the write lock interval. Frequent writes may wear out the memory of the heat pump.
- Set the local REST API of the heat pump to read-only if you do not need to write values.

## Credentials and updates

- The settings are stored in the ioBroker object database (`system.adapter.nibe-rest-api.<instance>`), not in the adapter files. They are kept when the adapter is updated and deleted together with the instance.
- Password and `Basic auth hash` are encrypted with the secret of the ioBroker installation. This secret is stored in the same database and is part of every backup, so keep backups safe.
- Never make port 8443 of the heat pump accessible from the internet.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| Login fails after an update from 0.0.3 | Enter the credentials again and save. |
| "Certificate fingerprint does not match" | The certificate has changed, e.g. after a firmware update. Check the address, then enter the new fingerprint from the log. |
| "out of range" when writing | The value is outside the limits reported by the heat pump. Nothing was written. |
| Value jumps back after writing | The heat pump did not apply it. Check if write access is enabled for the REST API. |

## Development

```bash
npm ci
npm run check
npm run lint
npm test
npm run build
```

## Acknowledgements

Many thanks to Maximilian Kramer ([maxik690](https://github.com/maxik690)), who developed the [original adapter](https://github.com/maxik690/ioBroker.nibe-rest-api) and published it as open source. This fork would not exist without his work.

From the original project:

Special thanks to Matthias Kleine from haus-automatisierung.com for inspiration and valuable input around ioBroker and other home automation topics and to OpenAI Codex for support during development.

## Changelog

<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->
### 0.1.2 (2027-01-01)

- Failing custom polls keep their interval and no longer block other points
- An older poll response no longer overwrites a value that was just written
- The write lock stays active if the result of a write is unknown
- Empty, unexpected and very long API responses are handled, failing notifications no longer affect the connection state
- Points keep their path if the heat pump changes a title, customized names are kept
- Devices with the same name use separate folders
- An invalid certificate fingerprint is reported instead of being ignored
- Stored credentials are only used together with the stored connection settings
- A warning is logged if a value cannot be written because the heat pump was not reached yet
- The complete poll interval is limited to 24 hours

### 0.1.1 (2027-01-01)

- Fixed: password and `Basic auth hash` are now stored encrypted. Before, the password was saved as plain text and then became unusable, because ioBroker tried to decrypt it
- Complete German translation of the settings page, new documentation (English and German)
- Settings page: improved layout on phones

### 0.1.0 (2027-01-01)

- Validate values before writing: limits, empty values, switches and device modes
- Failed writes no longer cause an unhandled rejection, the last real value is restored
- Detect writes that are confirmed but not applied by the heat pump
- A connection lost during a response no longer stops polling
- Points missing in a response are flagged instead of deleted
- Write lock: `0` disables it, parallel writes can no longer bypass it
- Security: optional certificate pinning
- Security: stored credentials are only sent to the configured address, and only via https
- Removed a config handler that used the still encrypted password until the restart
- Made the unit tests executable and extended them

### 0.0.3 (2026-03-21)

- (Maximilian Kramer) bump minor version

### 0.0.2 (2026-03-21)

- (Maximilian Kramer) initial release

## License

MIT License

Copyright (c) 2026 Maximilian Kramer <maxi_kramer@web.de>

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

## Trademark Notice

NIBE® and the NIBE logo are trademarks of NIBE AB.

This ioBroker adapter is an independent project and is not affiliated with,
sponsored by, or endorsed by NIBE AB.

The logo is used for identification purposes only.
