<img src="admin/nibe-rest-api.png" width="96" alt="">

# ioBroker.nibe-rest-api

**[Deutsche Anleitung](docs/de/README.md)**

Read and write data points of [NIBE](https://www.nibe.eu) S-series heat pumps via their local REST API. No cloud connection is required.

This is a fork of [maxik690/ioBroker.nibe-rest-api](https://github.com/maxik690/ioBroker.nibe-rest-api) with fixes for writing, error handling and security. The npm package `iobroker.nibe-rest-api` contains the original, not this fork.

## Requirements

- NIBE S-series with firmware 4.6.4 or newer. The original was developed with a S1155. Reading is also confirmed with a S1255-6.
- SMO S40: has the local REST API and should work, but has not been tested with this adapter yet.
- Not supported: SMO 20, SMO 40 (without "S") and the F-series, because they have no local REST API.
- Node.js 20, js-controller 6.0.11 and admin 7.6.20 or newer. Tested automatically with Node.js 22 and 24.

## Installation

1. Enable the local REST API on the heat pump (usually menu 7.5.15) and note address, username and password. Select read-only if you do not need to write.
2. Create an ioBroker backup.
3. In ioBroker admin, enable the expert mode and install the adapter from a custom URL: `https://github.com/Xells1984/ioBroker.nibe-rest-api`
4. Create an instance, enter the connection settings and save.
5. Open the settings again, click "Refresh discovery", select the required points and save.
6. Recommended: copy the certificate fingerprint from the log to the settings.

### Update

Create a backup and install the adapter again from the same custom URL. Updates are not offered automatically, because this fork is not part of the ioBroker repository. Settings, credentials and data points are kept. Afterwards, check that the instance shows the new version and `info.connection` is `true`.

## Configuration

### Connection

- **Address and port:** IP address of the heat pump, the port is usually 8443.
- **Username and password:** Credentials of the local REST API. Enter the password again when updating from 0.0.3 or 0.1.0.
- **Basic auth hash:** Alternative to username and password (`username:password` encoded as Base64). Usually not required.
- **Complete poll interval:** Interval in which all enabled points are read. Default 1800 seconds, 10 seconds to 24 hours are possible.
- **Write lock interval:** Minimum time between two writes to the same point. Default 120 seconds, `0` disables it.
- **State update mode:** *Only on value change* updates a data point only if its value changes. *Always update* renews the timestamp with every poll.
- **Ignore TLS certificate errors:** Required, because the heat pump uses a self-signed certificate.
- **Fetch notifications:** Reads active alarms and provides their number and details as data points.
- **Certificate fingerprint:** If set, credentials are only sent to the device with exactly this certificate. If it is empty, the current fingerprint is written to the log on startup.

### Custom poll intervals

Create profiles, e.g. "Fast" with 60 seconds (at least 5), and assign them to single points in the list of discovered points. These points are read in addition to the complete poll.

### Discovered points

- **Refresh discovery:** Reads all points of the heat pump. The instance has to be running.
- **Complete poll (per device):** Devices without this option are not queried at all.
- **Display / folder name:** Folder of the data points. **Attention:** If you change it, the old folder is deleted including its recording settings.
- **Select all / Deselect all:** Apply to the currently filtered points.
- **Enabled:** Creates a data point. **Attention:** Disabling deletes it including its recording settings.
- **Writable:** The value can be changed from ioBroker, if the REST API allows writing.
- **Interval profile:** Additional, more frequent query of this point.

### Setting the certificate fingerprint

1. Leave the field "Certificate fingerprint" empty, enable "Ignore TLS certificate errors" and save. The instance restarts.
2. Open the log in ioBroker admin and search for `fingerprint`. The log level of the instance has to be at least "info".
3. Copy the value at the end of the message `The TLS certificate is not verified. To pin it, enter this SHA-256 fingerprint ...` (32 pairs separated by colons).
4. Paste it into the field and save. "Ignore TLS certificate errors" can stay enabled.
5. Check that `info.connection` is `true`. The message is no longer logged.

You can also query the value directly (adapt the IP address):

```bash
openssl s_client -connect 192.168.0.100:8443 </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256
```

If the certificate changes, e.g. after a firmware update, the adapter no longer connects and includes the new fingerprint in the error message. Only accept it if you know the reason.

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

### Meaning of the data points

We are not aware of a dedicated list of all REST data points published by NIBE. However, the API itself provides title, unit and limits, and for some points also a description. The available points depend on model, accessories and firmware.

Almost every point belongs to a Modbus register. It is shown in the description of the data point, e.g. `Modbus register: 1 (input)`, and can be looked up in the Modbus documentation of NIBE:

- [Technical information Modbus S-series (PDF, edition TIF EN 2512 from 2025)](https://headless.nibe.eu/download/18.470e436e196f70c9e6dd06/1749631945847/Technical%20information%20Modbus%20S-Series.pdf) with the most important registers. NIBE does not seem to offer a permanent overview page for it. If the link is outdated, search for the document number `M12676EN`.
- Complete list of your system: insert a USB memory into the heat pump, open menu 7.5.9 and select "Export all registers". You get a CSV file that exactly matches your firmware.
- [NIBE manuals](https://www.nibe.eu/de-de/support/handbuecher) for all models (German page), without the Modbus document
- [Firmware changes (PDF)](https://www.nibe.eu/webdav/files/myuplink_changelog/nibe-n.pdf)

**Attention:** Point ID and Modbus register are different numbers. The outdoor temperature (BT1), for example, has the point ID 4, but the Modbus register 1. Input and holding registers are counted separately. Modbus does not have to be enabled for this.

### Values without a sensor

Points of sensors that are not connected have no value (`null`) and the quality code `0x82`. Values that are no longer updated keep their last value with the quality code `0x42`.

### Set up recordings last

Until the first discovery is saved, the folder is named after the serial number, afterwards after the device name. Data points are created again when the folder changes. So run the discovery, select the points and choose the display name before you set up scripts or recordings.

### Lost connection

If the heat pump cannot be reached, `info.connection` is `false` and the adapter retries every minute. The same error is only logged once. If the heat pump refuses the login, the adapter waits until the next complete poll.

## Writing values

- Numeric points only accept numbers within the limits reported by the heat pump. Empty values are rejected.
- Switches are usually numbers with the values `0` and `1`. They also accept `true` and `false`.
- Times are written as text, e.g. `01:30`. Some firmware versions may ignore them, the adapter then logs a warning.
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
| Login fails after an update from 0.0.3 or 0.1.0 | Enter the credentials again and save. |
| "Certificate fingerprint does not match" | The certificate has changed, e.g. after a firmware update. Check the address, then enter the new fingerprint from the log. |
| "out of range" when writing | The value is outside the limits reported by the heat pump. Nothing was written. |
| "HTTP 403" when writing | The local REST API is probably set to read-only. Check menu 7.5.15 on the heat pump. |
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

The original project thanks Matthias Kleine from haus-automatisierung.com for inspiration and valuable input around ioBroker and other home automation topics.

The Home Assistant projects [nibe-smo-mqtt-bridge](https://github.com/whatsinabyte/nibe-smo-mqtt-bridge), [ha-nibe-local-rest-api](https://github.com/haladam/ha-nibe-local-rest-api) and [HA-Nibe-Local-REST-API](https://github.com/AndiHOK91/HA-Nibe-Local-REST-API) documented peculiarities of the NIBE API that helped to correct this adapter. No code was copied from them.

## Use of AI

This project was developed with the support of artificial intelligence. The original was created with the help of OpenAI Codex. The fixes, tests, translations, documentation and the icon of this fork were largely created with Claude (Anthropic) on behalf of the maintainer. Tests are run automatically, but there has been no independent review. Use at your own risk.

## Changelog

<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->

### 0.1.9 (work in progress)

- Sensors that are not connected have no value instead of -3276.8
- Times and dates are shown (before they were empty), times can be written, e.g. `01:30`
- Switches that are reported as numbers from 0 to 1 accept `true` and `false`
- Corrected known errors in the data of the firmware: **PV power (point 29258) was 100 times too high**, maximum compressor frequency (259) 100 times too low, minimum stop temperature of the periodic hot water increase (3702) 5.5 instead of 55 °C
- Requests are sent one after the other, because simultaneous requests can interrupt the connection
- Aid mode and smart mode are also sent in the spelling that some firmware versions expect

### 0.1.8 (2027-01-01)

- An unexpected response without a device list is reported as an error instead of a successful connection
- A display name with a dot at the end no longer stops polling
- Settings page: spaces can be typed in the display name, a failed discovery is shown as an error
- A written value is kept if it only could not be read back, before the old value was shown
- Old alarms and data points that are no longer updated are flagged with a quality code
- Settings page: a device name changed by a firmware update no longer changes the folder, the complete poll interval can be cleared and typed again
- Removed unused functions, documentation about updates and the tested Node.js versions

### 0.1.7 (2027-01-01)

- Clear hint if the heat pump refuses a write because the local REST API is set to read-only (HTTP 403)
- Documentation: information about SMO S40 and SMO 40

### 0.1.6 (2027-01-01)

- A single failing point no longer reports the connection as lost
- Settings page: changes made while the discovery is running are kept
- Settings page: harmless browser messages no longer replace the page and unsaved settings
- Settings page: old `http://` addresses are converted to `https://`
- Updated libraries and development tools, removed outdated configuration entries

### 0.1.5 (2027-01-01)

- The Modbus register is shown in the description of each data point, the settings page links to the official NIBE list
- New description of the adapter, documentation about the meaning of the data points
- Settings page: typed IP addresses are no longer changed, complete URLs can be pasted into the address field
- Settings page: an empty or incomplete discovery no longer removes selected points, short intervals are corrected
- Settings page: error messages are not interpreted as HTML
- If the connection is lost, the adapter retries every minute, updates `info.connection` and logs the error only once
- A value that was just written is no longer overwritten by an older response of a custom poll
- The write lock is released if the heat pump refused the request
- Changes of the system clock no longer block polling and writing
- Total time limit for API requests, unexpected responses are rejected
- Writable numbers use the role `level`

### 0.1.4 (2027-01-01)

- New icon without the NIBE logo
- License texts of the bundled libraries are included in the package
- Information about trademarks, licenses and the use of AI
- Removed unused files and texts

### 0.1.3 (2027-01-01)

- Explanations for all options on the settings page (English and German) and extended documentation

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

## Trademarks and disclaimer

This is an independent community project. It is not affiliated with, sponsored by or endorsed by NIBE AB or its affiliates. NIBE and other product names are trademarks of their respective owners. They are only used to describe compatibility.

Writing values changes settings of your heating system. Wrong values can impair its operation. The software is provided without any warranty, see the license.

## License

The licenses of the bundled libraries are listed in [admin/THIRD_PARTY_LICENSES.md](admin/THIRD_PARTY_LICENSES.md).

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
