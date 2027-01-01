# Older changes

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
