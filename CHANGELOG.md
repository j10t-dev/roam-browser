## [Unreleased]

### Fixed

- The browser works in sessions where This device is hidden. An agent needs Browser tools switched on at its session, a person permission to message it; neither needs a role on This device any more.
- The server itself refuses an agent a tool that is switched off. Before, only the agent's side checked.

## [0.1.0]

### Changed

- A copy of badlogic/pi-roam-browser at f040fe8 that connects to one browser, already running on Roam's own machine, instead of starting one for each session.
- The agents' tools arrive switched off.

### Removed

- Browsers on other machines, the Chromium installer, and file uploads and downloads.
